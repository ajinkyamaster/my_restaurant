const crypto = require("node:crypto");
const requests = require("../../models/bookingRequests");
const tables = require("../../models/tables");
const sessions = require("../../models/tableSessions");
const bookings = require("../../models/bookings");
const lifecycle = require("../../services/tableLifecycle");
const { getTableSession } = require("../../services/tableSession");
const jwtLib = require("../../auth/jwt");
const validate = require("../../utils/validate");
const { ConflictError } = require("../../utils/errors");

const COOKIE = "br";
const COOKIE_TTL_MS = 15 * 60 * 1000;

function tokenHash(req) {
    const token = req.cookies?.[COOKIE];
    return typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token) ?
        jwtLib.hashToken(token) : null;
}

function publicStatus(request) {
    return { status: request.status, requestId: String(request._id),
        tableNumber: request.tableNumber, name: request.name,
        expiresAt: request.expiresAt };
}

async function currentRequest(req) {
    const hash = tokenHash(req);
    if (!hash) return null;
    await requests.expireOld();
    return requests.findByToken(hash);
}

async function getCurrent(req, res) {
    const request = await currentRequest(req);
    if (!request) return res.json({ status: "NONE" });
    if (request.status === "COMPLETED") {
        const session = request.tableSessionId && await sessions.findById(String(request.tableSessionId));
        if (session?.status === "active" && session.expiresAt > new Date()) {
            jwtLib.setTableCookie(res, jwtLib.signTableToken(session._id));
        } else {
            return res.json({ status: "NONE" });
        }
    }
    res.json(publicStatus(request));
}

async function submit(req, res) {
    const name = validate.str(req.body?.name, { field: "name", min: 1, max: 60 });
    const tableNumber = validate.int(req.body?.tableNumber,
        { field: "tableNumber", min: 1, max: 9999 });
    if (await getTableSession(req)) throw new ConflictError("End your current visit before requesting another table");
    await lifecycle.reconcileExpiredSessions();
    const table = await tables.getTableByNumber(tableNumber);
    if (!table || table.state !== tables.STATES.AVAILABLE || !table.isVacant) {
        throw new ConflictError("Table is not available");
    }
    const existing = await currentRequest(req);
    if (existing && ["PENDING", "APPROVED", "CLAIMING"].includes(existing.status)) {
        if (existing.name === name && existing.tableNumber === tableNumber) {
            return res.json(publicStatus(existing));
        }
        if (existing.status === "CLAIMING") throw new ConflictError("Booking is being completed");
        await requests.cancelByToken(existing.tokenHash);
    }
    if (existing?.status === "COMPLETED") {
        const session = existing.tableSessionId && await sessions.findById(String(existing.tableSessionId));
        if (session?.status === "active" && session.expiresAt > new Date()) {
            throw new ConflictError("A booking already belongs to this browser");
        }
    }
    const token = crypto.randomBytes(32).toString("base64url");
    const request = await requests.create(name, tableNumber, jwtLib.hashToken(token));
    res.cookie(COOKIE, token, jwtLib.baseCookieOptions(COOKIE_TTL_MS));
    res.status(201).json(publicStatus(request));
}

async function cancel(req, res) {
    const hash = tokenHash(req);
    if (hash) {
        const request = await requests.findByToken(hash);
        if (request?.status === "CLAIMING") throw new ConflictError("Booking is being completed");
        if (request?.status === "COMPLETED") throw new ConflictError("End your table visit instead");
        await requests.cancelByToken(hash);
    }
    res.clearCookie(COOKIE, jwtLib.baseCookieOptions());
    res.json({ status: "CANCELLED" });
}

async function complete(req, res) {
    let request = await currentRequest(req);
    if (!request) return res.status(401).json({ error: "No booking request on this browser" });
    if (request.status === "COMPLETED") {
        const session = await sessions.findById(String(request.tableSessionId));
        if (!session || session.status !== "active" || session.expiresAt <= new Date()) {
            throw new ConflictError("Booking session has ended");
        }
        jwtLib.setTableCookie(res, jwtLib.signTableToken(session._id));
        return res.json({ success: true, booking: {
            customerName: request.name, tableNumber: request.tableNumber } });
    }
    if (request.status === "APPROVED") {
        request = await requests.beginClaim(request._id) || await requests.findById(String(request._id));
    }
    if (request.status !== "CLAIMING" || request.expiresAt <= new Date()) {
        throw new ConflictError("Booking request is not approved or has expired");
    }
    let table = await tables.claimVacantForRequest(request.tableNumber, request._id);
    if (!table) {
        table = await tables.getTableByNumber(request.tableNumber);
        if (!table || String(table.bookingRequestId) !== String(request._id) ||
            table.state !== tables.STATES.OCCUPIED) {
            await requests.failClaim(request._id);
            throw new ConflictError("Table is no longer available");
        }
    }
    let session = await sessions.findByBookingRequestId(request._id);
    if (!session) {
        try {
            session = await sessions.create({ tableId: table._id, tableNumber: table.tableNumber,
                customerName: request.name, ttlMs: jwtLib.TABLE_TTL_MS,
                bookingRequestId: request._id });
        } catch (error) {
            if (error.code !== 11000) throw error;
            session = await sessions.findByBookingRequestId(request._id);
            if (!session) throw error;
        }
    }
    await bookings.ensureBookingForRequest(request._id, {
        customerName: request.name, tableNumber: request.tableNumber,
        tableSessionId: session._id, bookingTime: new Date()
    });
    const saved = await requests.complete(request._id, session._id);
    if (saved.matchedCount !== 1) {
        const current = await requests.findById(String(request._id));
        if (current?.status !== "COMPLETED") throw new ConflictError("Booking state changed");
    }
    jwtLib.setTableCookie(res, jwtLib.signTableToken(session._id));
    res.json({ success: true, booking: {
        customerName: request.name, tableNumber: request.tableNumber } });
}

module.exports = { getCurrent, submit, cancel, complete };
