const crypto = require("crypto");
const { getDb } = require("../data/database");
const jwtLib = require("../auth/jwt");
const tables = require("../models/tables");
const sessions = require("../models/tableSessions");
const bookings = require("../models/bookings");
const orders = require("../models/orders");
const bookingRequests = require("../models/bookingRequests");
const dayGate = require("./dayGate");
const { settleOnlineOrder } = require("./mockPaymentGateway");
const { ConflictError, NotFoundError } = require("../utils/errors");

const CODE_TTL_MS = 5 * 60 * 1000;
const STALE_CHECKOUT_MS = 2 * 60 * 1000;

function hashBookingCode(code, tableId) {
    return crypto.createHmac("sha256", jwtLib.getSecret())
        .update(`${tableId}:${code}`).digest("hex");
}

async function issueBookingCode(tableId) {
    const table = await tables.getTableById(tableId);
    if (!table) throw new NotFoundError("Table not found");
    if (table.state !== tables.STATES.AVAILABLE) throw new ConflictError("Table is not available");
    const code = String(crypto.randomInt(100000, 1000000));
    const expiresAt = new Date(Date.now() + CODE_TTL_MS);
    const result = await tables.issueBookingCode(tableId, hashBookingCode(code, tableId), expiresAt);
    if (result.matchedCount !== 1) throw new ConflictError("Table is no longer available");
    return { tableNumber: table.tableNumber, code, expiresAt };
}

async function finishSession(session, reason) {
    if (await orders.countPendingForSession(session._id)) {
        throw new ConflictError("Settle pending payments before ending this visit");
    }
    if (session.status === "active") {
        const result = reason === "expired" ?
            await sessions.expire(session._id, session.cartVersion) :
            await sessions.end(session._id, session.cartVersion);
        if (!result || result.matchedCount === 0) {
            throw new ConflictError("Session changed or checkout is in progress");
        }
    } else if (session.status !== "ended" && session.status !== "expired") {
        throw new ConflictError("Session is closed");
    } else if (!session.cleanupPending) {
        return;
    }
    await Promise.all([
        bookings.closeBySessionId(session._id, session.status === "expired" || reason === "expired" ? "EXPIRED" : "ENDED"),
        orders.anonymizeSession(session._id)
    ]);
    const active = await sessions.countActiveForTable(session.tableId, session._id);
    if (active === 0) await tables.startCleaning(session.tableId);
    await sessions.completeCleanup(session._id);
}

async function reconcileExpiredSessions() {
    if (!(await dayGate.tryBeginOperation())) return;
    try {
        await reconcileExpiredSessionsWithinGate();
    } finally {
        await dayGate.endOperation();
    }
}

async function reconcileExpiredSessionsWithinGate() {
    await bookingRequests.expireOld();
    const staleClaims = await bookingRequests.findStaleClaims();
    for (const request of staleClaims) {
        if (request.status === "CLAIMING") await bookingRequests.expireClaim(request._id);
        const session = await sessions.findByBookingRequestId(request._id);
        if (session) {
            if (session.status === "active") await sessions.end(session._id);
            await bookings.closeBySessionId(session._id, "EXPIRED");
            await sessions.completeCleanup(session._id);
        }
        await tables.releaseUnclaimedRequest(request._id);
        await bookingRequests.completeCleanup(request._id);
    }
    const pendingCleanup = await sessions.findPendingCleanup();
    for (const session of pendingCleanup) {
        try {
            await finishSession(session, session.status);
        } catch (error) {
            if (!(error instanceof ConflictError)) throw error;
        }
    }
    const stale = await sessions.findStaleCheckouts(new Date(Date.now() - STALE_CHECKOUT_MS));
    for (const session of stale) {
        const order = session.checkoutId && await orders.findByCheckoutId(session.checkoutId);
        if (!order) {
            await sessions.releaseStaleCheckout(session._id, session.checkoutId);
            continue;
        }
        try {
            if (order.payment?.mode === "ONLINE" && order.payment.status === "PENDING") {
                await settleOnlineOrder(order);
            }
            await sessions.completeCheckout(session._id, session.checkoutId);
        } catch (error) {
            // A provider outage must leave the cart and order intact for retry.
            console.error("[payments] retry failed:", error.message);
        }
    }
    const expired = await sessions.findExpired();
    for (const session of expired) {
        const current = session.checkoutLock ? await sessions.findById(String(session._id)) : session;
        if (current?.checkoutLock) continue;
        try {
            if (current) await finishSession(current, "expired");
        } catch (error) {
            if (!(error instanceof ConflictError)) throw error;
        }
    }
    // Legacy TTL may already have removed an old session. Leave the table in
    // CLEANING so staff can inspect it, but never silently re-open it.
    const occupied = await getDb().collection("tables").find({ state: tables.STATES.OCCUPIED }).toArray();
    for (const table of occupied) {
        if (table.occupiedAt && Date.now() - new Date(table.occupiedAt).getTime() < 60000) continue;
        if (table.bookingRequestId) {
            const request = await bookingRequests.findById(String(table.bookingRequestId));
            if (request?.status === "CLAIMING" || request?.cleanupPending) continue;
        }
        const active = await sessions.countActiveForTable(table._id);
        if (active === 0 && !(await orders.countPendingForTable(table.tableNumber))) {
            await tables.startCleaning(table._id);
        }
    }
}

async function markTableReady(id) {
    const table = await tables.getTableById(id);
    if (!table) throw new NotFoundError("Table not found");
    if (table.state !== tables.STATES.CLEANING) throw new ConflictError("Table is not being cleaned");
    if (await sessions.countActiveForTable(table._id)) {
        throw new ConflictError("An active session still belongs to this table");
    }
    if (await orders.countPendingForTable(table.tableNumber)) {
        throw new ConflictError("Settle pending payments before releasing this table");
    }
    const previous = await tables.markReady(id);
    if (!previous) throw new ConflictError("Table is no longer being cleaned");
    // A missed history write must not leave a physically clean table blocked.
    if (previous.occupiedAt && previous.cleaningStartedAt) {
        await getDb().collection("tableTurnovers").updateOne(
            { tableId: previous._id, occupiedAt: previous.occupiedAt },
            { $setOnInsert: {
                tableId: previous._id,
                tableNumber: previous.tableNumber,
                occupiedAt: previous.occupiedAt,
                cleaningStartedAt: previous.cleaningStartedAt,
                readyAt: new Date(),
                diningMinutes: Math.max(1, Math.round((previous.cleaningStartedAt - previous.occupiedAt) / 60000)),
                cleaningMinutes: Math.max(1, Math.round((Date.now() - previous.cleaningStartedAt) / 60000))
            } }, { upsert: true }
        );
    }
    return { tableNumber: previous.tableNumber, state: tables.STATES.AVAILABLE };
}

function median(values, fallback) {
    if (!values.length) return fallback;
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return Math.round(sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2);
}

async function getTurnoverDashboard() {
    await reconcileExpiredSessions();
    const now = new Date();
    const [allTables, activeSessions, history] = await Promise.all([
        tables.getAllTables(),
        getDb().collection("tableSessions").find({ status: "active", expiresAt: { $gt: now } }).toArray(),
        getDb().collection("tableTurnovers").find({ readyAt: { $gte: new Date(Date.now() - 90 * 86400000) } })
            .sort({ readyAt: -1 }).limit(1000).toArray()
    ]);
    const latestOrders = await orders.findLatestBySessionIds(activeSessions.map((s) => s._id));
    const sessionByTable = new Map(activeSessions.map((s) => [String(s.tableId), s]));
    const orderBySession = new Map();
    for (const order of latestOrders) {
        const id = String(order.tableSessionId);
        if (!orderBySession.has(id)) orderBySession.set(id, order);
    }
    const bounded = (value, min, max) => Math.max(min, Math.min(max, value));
    const globalDining = median(history.map((h) => bounded(h.diningMinutes, 15, 240)), 75);
    const globalCleaning = median(history.map((h) => bounded(h.cleaningMinutes, 2, 30)), 8);
    const responseTables = allTables.map((table) => {
        const samples = history.filter((h) => String(h.tableId) === String(table._id));
        const basis = samples.length >= 3 ? "table history" : history.length >= 5 ? "restaurant history" : "defaults";
        const diningMinutes = basis === "table history" ?
            median(samples.map((h) => bounded(h.diningMinutes, 15, 240)), 75) :
            basis === "restaurant history" ? globalDining : 75;
        const cleaningMinutes = basis === "table history" ?
            median(samples.map((h) => bounded(h.cleaningMinutes, 2, 30)), 8) :
            basis === "restaurant history" ? globalCleaning : 8;
        const session = sessionByTable.get(String(table._id));
        const lastOrder = session && orderBySession.get(String(session._id));
        let estimate = now.getTime();
        if (table.state === tables.STATES.CLEANING) {
            estimate = new Date(table.cleaningStartedAt || now).getTime() + cleaningMinutes * 60000;
        } else if (table.state === tables.STATES.OCCUPIED) {
            const occupiedAt = new Date(table.occupiedAt || session?.createdAt || now).getTime();
            estimate = occupiedAt + diningMinutes * 60000;
            if (lastOrder) {
                const remaining = { PLACED: 45, ACCEPTED: 35, PREPARING: 30, READY: 25, SERVED: 20 }[lastOrder.status] || 30;
                const stageTime = {
                    PLACED: lastOrder.orderedAt,
                    ACCEPTED: lastOrder.acceptedAt,
                    PREPARING: lastOrder.preparingAt,
                    READY: lastOrder.readyAt,
                    SERVED: lastOrder.servedAt
                }[lastOrder.status] || lastOrder.orderedAt;
                estimate = Math.max(estimate, new Date(stageTime).getTime() + remaining * 60000);
            }
            estimate += cleaningMinutes * 60000;
        }
        const overdueMinutes = table.state === tables.STATES.AVAILABLE ? 0 :
            Math.max(0, Math.floor((now.getTime() - estimate) / 60000));
        return {
            id: String(table._id), tableNumber: table.tableNumber, capacity: table.capacity,
            state: table.state, occupiedAt: table.occupiedAt || null,
            cleaningStartedAt: table.cleaningStartedAt || null,
            estimatedReadyAt: table.state === tables.STATES.AVAILABLE ? now : new Date(estimate),
            minutesUntilReady: Math.max(0, Math.ceil((estimate - now.getTime()) / 60000)),
            overdueMinutes, alert: overdueMinutes >= 10 ? "OVERDUE" : null,
            latestOrderStatus: lastOrder?.status || null,
            prediction: { diningMinutes, cleaningMinutes, sampleCount: samples.length,
                basis }
        };
    });
    return {
        generatedAt: now,
        summary: {
            available: responseTables.filter((t) => t.state === tables.STATES.AVAILABLE).length,
            occupied: responseTables.filter((t) => t.state === tables.STATES.OCCUPIED).length,
            cleaning: responseTables.filter((t) => t.state === tables.STATES.CLEANING).length,
            overdue: responseTables.filter((t) => t.alert).length
        },
        tables: responseTables
    };
}

module.exports = {
    hashBookingCode, issueBookingCode, finishSession, reconcileExpiredSessions,
    markTableReady, getTurnoverDashboard
};
