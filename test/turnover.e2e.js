#!/usr/bin/env node
process.env.NODE_ENV = "test";
process.env.JWT_SECRET = "turnover-test-only-secret".padEnd(48, "0");
process.env.FRONTEND_URL = "http://localhost:3000";
process.env.DB_NAME = "restaurant_turnover_test";

const assert = require("node:assert/strict");
const bcrypt = require("bcryptjs");
const { MongoMemoryServer } = require("mongodb-memory-server");

class Client {
    constructor(base) { this.base = base; this.cookies = new Map(); this.csrfToken = null; }
    async request(method, path, body) {
        const headers = {};
        if (this.cookies.size) headers.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
        if (method !== "GET") {
            headers["X-CSRF-Token"] = this.csrfToken;
            headers["Content-Type"] = "application/json";
        }
        const res = await fetch(this.base + path, {
            method, headers, body: body === undefined ? undefined : JSON.stringify(body)
        });
        for (const raw of res.headers.getSetCookie()) {
            const [name, value] = raw.split(";")[0].split("=");
            if (value) this.cookies.set(name, value);
            else this.cookies.delete(name);
        }
        return { status: res.status, body: await res.json() };
    }
    async init() { this.csrfToken = (await this.request("GET", "/api/csrf")).body.csrfToken; }
}

async function main() {
    const mongo = await MongoMemoryServer.create();
    process.env.MONGO_URI = mongo.getUri();
    const dbModule = require("../data/database");
    await dbModule.connectToDb();
    const db = dbModule.getDb();
    const sessions = require("../models/tableSessions");
    const ordersModel = require("../models/orders");
    const bookingsModel = require("../models/bookings");
    const dayGate = require("../services/dayGate");
    const serviceDay = require("../services/serviceDay");
    const adminHash = await bcrypt.hash("AdminPass123", 10);
    const managerHash = await bcrypt.hash("ManagerPass123", 10);
    await db.collection("admins").insertOne({ username: "admin", password: adminHash, tokenVersion: 0 });
    await db.collection("managers").insertOne({ username: "manager", password: managerHash, tokenVersion: 0 });
    const inserted = await db.collection("tables").insertMany([1, 2].map((tableNumber) => ({
        tableNumber, capacity: 4, state: "AVAILABLE", isVacant: true
    })));
    const table1 = String(inserted.insertedIds[0]);
    const table2 = String(inserted.insertedIds[1]);
    const item = String((await db.collection("menu").insertOne({ name: "Meal", price: 100 })).insertedId);
    const server = require("../app").listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const admin = new Client(base); await admin.init();
    const manager = new Client(base); await manager.init();
    const alice = new Client(base); await alice.init();
    const bob = new Client(base); await bob.init();

    try {
        assert.equal((await admin.request("POST", "/api/admin/login", { username: "admin", password: "AdminPass123" })).status, 200);
        assert.equal((await manager.request("POST", "/api/manager/login", { username: "manager", password: "ManagerPass123" })).status, 200);

        assert.equal((await alice.request("POST", "/api/bookTable", { name: "Alice", tableNumber: 1 })).status, 400);
        assert.equal((await alice.request("POST", "/api/bookTable", { name: "Alice", tableNumber: 1, bookingCode: "000000" })).status, 409);
        const expiredCode = (await manager.request("POST", `/api/manager/tables/${table1}/booking-code`)).body.code;
        assert.equal((await alice.request("GET", "/api/tables")).body[0].bookingCodeHash, undefined);
        await db.collection("tables").updateOne({ _id: inserted.insertedIds[0] },
            { $set: { bookingCodeExpiresAt: new Date(Date.now() - 1000) } });
        assert.equal((await alice.request("POST", "/api/bookTable", { name: "Alice", tableNumber: 1, bookingCode: expiredCode })).status, 409);
        const code1 = (await manager.request("POST", `/api/manager/tables/${table1}/booking-code`)).body.code;
        assert.match(code1, /^\d{6}$/);
        assert.equal((await alice.request("POST", "/api/bookTable", { name: "Alice", tableNumber: 1, bookingCode: code1 })).status, 200);
        assert.equal((await bob.request("POST", "/api/bookTable", { name: "Bob", tableNumber: 1, bookingCode: code1 })).status, 409);
        assert.equal((await admin.request("POST", "/api/admin/tables/update", {
            id: table1, tableNumber: 1, capacity: 4, isVacant: true
        })).status, 409);
        assert.equal((await admin.request("POST", "/api/admin/tables/delete", { id: table1 })).status, 409);
        const occupied = await manager.request("GET", "/api/manager/turnover");
        assert.equal(occupied.body.tables.find((t) => t.tableNumber === 1).state, "OCCUPIED");
        assert.equal(occupied.body.tables.find((t) => t.tableNumber === 1).prediction.basis, "defaults");

        assert.equal((await alice.request("POST", "/api/cart/add", { menuItemId: item, quantity: 1 })).status, 200);
        const originalComplete = sessions.completeCheckout;
        let failOnce = true;
        sessions.completeCheckout = async (...args) => {
            if (failOnce) { failOnce = false; throw new Error("injected post-insert failure"); }
            return originalComplete(...args);
        };
        assert.equal((await alice.request("POST", "/api/checkout")).status, 500);
        sessions.completeCheckout = originalComplete;
        assert.equal((await alice.request("POST", "/api/checkout")).status, 200);
        assert.equal(await db.collection("orders").countDocuments({ tableNumber: 1 }), 1);
        const dashboard = await admin.request("GET", "/api/admin/dashboard");
        assert.equal(dashboard.body.stats.totalRevenue, 0);
        assert.equal(dashboard.body.stats.pendingCash, 100);
        assert.equal(dashboard.body.stats.simulatedSales, 0);

        const order = (await manager.request("GET", "/api/manager/orders")).body.orders[0];
        assert.equal((await alice.request("POST", `/api/manager/orders/${order._id}/confirm-cash`)).status, 401);
        assert.equal((await alice.request("POST", "/api/endSession")).status, 409);
        assert.equal((await manager.request("POST", `/api/manager/orders/${order._id}/confirm-cash`)).status, 200);
        assert.equal((await manager.request("POST", `/api/manager/orders/${order._id}/confirm-cash`)).status, 409);
        assert.equal((await db.collection("orders").findOne({ checkoutId: order.checkoutId })).payment.capturedBy.username, "manager");
        assert.equal((await admin.request("GET", "/api/admin/dashboard")).body.stats.totalRevenue, 100);
        assert.equal((await manager.request("POST", `/api/manager/orders/${order._id}/status`, { status: "READY" })).status, 409);
        assert.equal((await manager.request("POST", "/api/manager/acceptOrder", { orderId: order._id })).status, 200);
        for (const status of ["PREPARING", "READY", "SERVED"]) {
            assert.equal((await manager.request("POST", `/api/manager/orders/${order._id}/status`, { status })).status, 200);
        }
        assert.equal((await manager.request("GET", "/api/manager/turnover")).body.tables[0].latestOrderStatus, "SERVED");
        const originalOccupiedAt = (await db.collection("tables").findOne({ _id: inserted.insertedIds[0] })).occupiedAt;
        await db.collection("tables").updateOne({ _id: inserted.insertedIds[0] },
            { $set: { occupiedAt: new Date(Date.now() - 2 * 3600000) } });
        const servedForecast = (await manager.request("GET", "/api/manager/turnover")).body.tables[0];
        assert.ok(servedForecast.minutesUntilReady >= 20 && servedForecast.minutesUntilReady <= 30);
        await db.collection("tables").updateOne({ _id: inserted.insertedIds[0] },
            { $set: { occupiedAt: originalOccupiedAt } });

        const code2 = (await manager.request("POST", `/api/manager/tables/${table2}/booking-code`)).body.code;
        assert.equal((await bob.request("POST", "/api/bookTable", { name: "Bob", tableNumber: 2, bookingCode: code2 })).status, 200);
        assert.equal((await bob.request("POST", "/api/cart/add", { menuItemId: item, quantity: 1 })).status, 200);
        const originalCreate = ordersModel.createOrder;
        let unblock;
        let entered;
        const enteredPromise = new Promise((resolve) => { entered = resolve; });
        const blockPromise = new Promise((resolve) => { unblock = resolve; });
        ordersModel.createOrder = async (...args) => { entered(); await blockPromise; return originalCreate(...args); };
        const pending = bob.request("POST", "/api/checkout");
        await enteredPromise;
        assert.equal((await bob.request("POST", "/api/cart/update", { menuItemId: item, quantity: 2 })).status, 409);
        assert.equal((await bob.request("POST", "/api/endSession")).status, 409);
        unblock();
        assert.equal((await pending).status, 200);
        ordersModel.createOrder = originalCreate;
        assert.equal((await bob.request("POST", "/api/endSession")).status, 409);
        assert.equal((await bob.request("POST", "/api/cart/add", { menuItemId: item, quantity: 1 })).status, 200);
        await db.collection("tableSessions").updateOne({ tableNumber: 2, status: "active" },
            { $set: { checkoutLock: true, checkoutId: "stale-checkout-id",
                checkoutStartedAt: new Date(Date.now() - 3 * 60000) } });
        assert.equal((await bob.request("POST", "/api/checkout")).status, 200);
        assert.equal(await db.collection("orders").countDocuments({ checkoutId: "stale-checkout-id" }), 1);
        assert.equal((await admin.request("POST", "/api/admin/reset")).status, 409);
        assert.equal((await db.collection("serviceControl").findOne({ _id: "service-day" })).state, "OPEN");
        const bobOrders = await db.collection("orders").find({ tableNumber: 2 }).sort({ orderedAt: 1 }).toArray();
        assert.equal(bobOrders.length, 2);
        assert.equal((await manager.request("POST", `/api/manager/orders/${bobOrders[0]._id}/confirm-cash`)).status, 200);
        assert.equal((await manager.request("POST", `/api/manager/orders/${bobOrders[1]._id}/void-cash`,
            { reason: "Guest cancelled before collection" })).status, 200);
        assert.equal((await manager.request("POST", `/api/manager/orders/${bobOrders[1]._id}/confirm-cash`)).status, 409);
        assert.equal((await db.collection("orders").findOne({ _id: bobOrders[1]._id })).payment.voidReason,
            "Guest cancelled before collection");
        assert.equal((await admin.request("GET", "/api/admin/dashboard")).body.stats.totalRevenue, 200);

        const originalCloseBooking = bookingsModel.closeBySessionId;
        bookingsModel.closeBySessionId = async () => { throw new Error("injected cleanup failure"); };
        assert.equal((await alice.request("POST", "/api/endSession")).status, 500);
        const aliceSession = await db.collection("tableSessions").findOne({ tableNumber: 1, status: "ended" });
        assert.equal(aliceSession.cleanupPending, true);
        assert.equal((await db.collection("bookings").findOne({ tableSessionId: aliceSession._id })).status, "ACTIVE");
        bookingsModel.closeBySessionId = originalCloseBooking;
        assert.equal((await alice.request("POST", "/api/endSession")).status, 200);
        assert.equal((await db.collection("tableSessions").findOne({ _id: aliceSession._id })).cleanupPending, false);
        assert.equal((await db.collection("bookings").findOne({ tableSessionId: aliceSession._id })).status, "ENDED");
        assert.equal((await manager.request("GET", "/api/manager/turnover")).body.tables.find((t) => t.tableNumber === 1).state, "CLEANING");
        assert.equal((await manager.request("POST", `/api/manager/tables/${table1}/booking-code`)).status, 409);
        const legacyUnpaid = await db.collection("orders").insertOne({
            tableSessionId: aliceSession._id, tableNumber: 1, grandTotal: 10,
            customer: { name: "Guest" }, payment: { mode: "CASH", status: "PENDING" },
            orderedAt: new Date(), status: "PLACED"
        });
        assert.equal((await manager.request("POST", `/api/manager/tables/${table1}/ready`)).status, 409);
        assert.equal((await manager.request("POST", `/api/manager/orders/${legacyUnpaid.insertedId}/void-cash`,
            { reason: "Legacy payment cancelled" })).status, 200);
        assert.equal((await manager.request("POST", `/api/manager/tables/${table1}/ready`)).status, 200);
        assert.equal(await db.collection("tableTurnovers").countDocuments({ tableNumber: 1 }), 1);
        await db.collection("tableTurnovers").insertMany([60, 70, 80, 90].map((minutes, i) => ({
            tableId: inserted.insertedIds[0], tableNumber: 1,
            occupiedAt: new Date(Date.now() - (i + 1) * 86400000),
            cleaningStartedAt: new Date(Date.now() - (i + 1) * 86400000 + minutes * 60000),
            readyAt: new Date(), diningMinutes: minutes, cleaningMinutes: i + 5
        })));
        const learned = (await manager.request("GET", "/api/manager/turnover")).body.tables;
        assert.deepEqual(learned.find((t) => t.tableNumber === 1).prediction,
            { diningMinutes: 70, cleaningMinutes: 6, sampleCount: 5, basis: "table history" });
        assert.equal(learned.find((t) => t.tableNumber === 2).prediction.basis, "restaurant history");
        const secondCode = (await manager.request("POST", `/api/manager/tables/${table1}/booking-code`)).body.code;
        assert.equal((await alice.request("POST", "/api/bookTable", { name: "Alice again", tableNumber: 1, bookingCode: secondCode })).status, 200);
        const bookings = (await admin.request("GET", "/api/admin/bookings")).body.bookings.filter((b) => b.tableNumber === 1);
        assert.deepEqual(bookings.map((b) => b.status).sort(), ["Booking Active", "Booking Ended"]);

        const secondSession = await db.collection("tableSessions").findOne({ tableNumber: 1, status: "active" });
        await db.collection("tableSessions").updateOne({ _id: secondSession._id },
            { $set: { expiresAt: new Date(Date.now() - 1000) } });
        bookingsModel.closeBySessionId = async () => { throw new Error("injected expiry cleanup failure"); };
        assert.equal((await manager.request("GET", "/api/manager/turnover")).status, 500);
        assert.equal((await db.collection("tableSessions").findOne({ _id: secondSession._id })).cleanupPending, true);
        bookingsModel.closeBySessionId = originalCloseBooking;
        await alice.request("GET", "/api/tables");
        assert.equal((await db.collection("tableSessions").findOne({ _id: secondSession._id })).cleanupPending, false);
        assert.equal((await manager.request("GET", "/api/manager/turnover")).body.tables.find((t) => t.tableNumber === 1).state, "CLEANING");
        assert.equal((await admin.request("GET", "/api/admin/bookings")).body.bookings
            .find((b) => b.tableSessionId === String(secondSession._id)).status, "Booking Expired");
        assert.equal((await manager.request("POST", `/api/manager/tables/${table1}/ready`)).status, 200);

        const unusedCode = (await manager.request("POST", `/api/manager/tables/${table1}/booking-code`)).body.code;
        const originalArchive = bookingsModel.archiveAll;
        let resumeArchive;
        let archiveStarted;
        const archiveStartedPromise = new Promise((resolve) => { archiveStarted = resolve; });
        const resumeArchivePromise = new Promise((resolve) => { resumeArchive = resolve; });
        bookingsModel.archiveAll = async () => {
            archiveStarted();
            await resumeArchivePromise;
            return originalArchive();
        };
        const beforeArchive = await db.collection("orders").countDocuments({});
        await dayGate.beginOperation();
        const closing = admin.request("POST", "/api/admin/reset");
        for (let i = 0; i < 100; i++) {
            if ((await db.collection("serviceControl").findOne({ _id: "service-day" })).state === "CLOSING") break;
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
        assert.equal((await db.collection("serviceControl").findOne({ _id: "service-day" })).inFlight, 1);
        assert.equal(await db.collection("bookings").countDocuments({ archivedAt: { $exists: true } }), 0);
        await dayGate.endOperation();
        await archiveStartedPromise;
        assert.equal((await db.collection("serviceControl").findOne({ _id: "service-day" })).state, "CLOSING");
        assert.equal((await alice.request("POST", "/api/bookTable",
            { name: "Alice", tableNumber: 1, bookingCode: unusedCode })).status, 409);
        assert.equal((await manager.request("POST", `/api/manager/tables/${table1}/booking-code`)).status, 409);
        assert.equal((await manager.request("POST", "/api/manager/acceptOrder", { orderId: order._id })).status, 409);
        resumeArchive();
        assert.equal((await closing).status, 200);
        bookingsModel.archiveAll = originalArchive;
        assert.equal(await db.collection("orders").countDocuments({}), beforeArchive);
        assert.equal((await manager.request("GET", "/api/manager/orders")).body.orders.length, 0);
        const archive = await admin.request("GET", "/api/admin/archive");
        assert.equal(archive.body.orders.length, beforeArchive);
        assert.ok(archive.body.orders.every((o) => o.customer.name === "Guest"));
        assert.equal((await admin.request("GET", "/api/admin/archive?limit=1&offset=1")).body.orders.length, 1);
        assert.equal((await manager.request("GET", "/api/manager/turnover")).body.tables.find((t) => t.tableNumber === 2).state, "CLEANING");
        assert.equal((await alice.request("POST", "/api/bookTable",
            { name: "Alice", tableNumber: 1, bookingCode: unusedCode })).status, 409);
        assert.equal((await db.collection("serviceControl").findOne({ _id: "service-day" })).inFlight, 0);
        const originalArchiveOrders = ordersModel.archiveAll;
        ordersModel.archiveAll = async () => { throw new Error("injected archive failure"); };
        assert.equal((await admin.request("POST", "/api/admin/reset")).status, 500);
        assert.equal((await db.collection("serviceControl").findOne({ _id: "service-day" })).closePhase, "ARCHIVING");
        assert.equal((await manager.request("POST", `/api/manager/tables/${table1}/booking-code`)).status, 409);
        ordersModel.archiveAll = originalArchiveOrders;
        assert.equal(await serviceDay.recoverOffline(), "Finished interrupted day archive");
        assert.equal((await db.collection("serviceControl").findOne({ _id: "service-day" })).state, "OPEN");
        await dayGate.beginOperation(); // Simulate the counter left by a process crash.
        assert.equal(await serviceDay.recoverOffline(), "Cleared stale operation count");
        assert.equal((await db.collection("serviceControl").findOne({ _id: "service-day" })).inFlight, 0);
        const staleSession = await sessions.create({ tableId: inserted.insertedIds[0],
            tableNumber: 1, customerName: "Expired", ttlMs: 1000 });
        await db.collection("tableSessions").updateOne({ _id: staleSession._id }, { $set: {
            expiresAt: new Date(Date.now() - 1000), checkoutLock: true,
            checkoutId: "stale-expired-checkout", checkoutStartedAt: new Date(Date.now() - 180000)
        } });
        await db.collection("orders").insertOne({ tableSessionId: staleSession._id,
            checkoutId: "stale-expired-checkout", tableNumber: 1,
            payment: { mode: "CASH", status: "CAPTURED" }, customer: { name: "Expired" },
            orderedAt: new Date(), status: "PLACED" });
        await db.collection("tables").updateOne({ _id: inserted.insertedIds[0] }, { $set: {
            state: "OCCUPIED", isVacant: false, occupiedAt: new Date(Date.now() - 180000)
        } });
        await require("../services/tableLifecycle").reconcileExpiredSessions();
        assert.equal((await db.collection("tableSessions").findOne({ _id: staleSession._id })).status, "expired");
        assert.equal((await db.collection("tableSessions").findOne({ _id: staleSession._id })).cleanupPending, false);
        console.log("PASS: booking, checkout, cash settlement, retryable cleanup, turnover, archive and offline recovery");
    } finally {
        server.close();
        await dbModule.closeDb();
        await mongo.stop();
    }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
