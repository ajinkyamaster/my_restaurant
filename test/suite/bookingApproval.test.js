const test = require("node:test");
const assert = require("node:assert/strict");
const { fixture, expectStatus } = require("./support");

test("code-free staff approval: security, retries, expiry and day close", async (t) => {
    const app = await fixture();
    t.after(() => app.close());
    const manager = await app.client().init();
    const admin = await app.client().init();
    const guest = await app.client().init();
    const rival = await app.client().init();
    expectStatus(await manager.login("manager"), 200);
    expectStatus(await admin.login("admin"), 200);

    await t.test("approval is bound to the requesting browser; concurrent completion creates one session", async () => {
        const request = expectStatus(await guest.request("POST", "/api/booking-requests",
            { name: "Alice", tableNumber: 1 }), 201);
        assert.equal(expectStatus(await guest.request("GET", "/api/session"), 200).active, false);
        expectStatus(await rival.request("POST", "/api/booking-requests/complete", {}), 401);
        expectStatus(await manager.request("POST",
            "/api/manager/booking-requests/" + request.requestId + "/approve", {}), 200);
        const attempts = await Promise.allSettled(Array.from({ length: 8 }, () =>
            guest.request("POST", "/api/booking-requests/complete", {})));
        assert.ok(attempts.every((result) => result.status === "fulfilled"));
        assert.ok(attempts.every((result) => [200, 409].includes(result.value.status)));
        assert.ok(attempts.some((result) => result.value.status === 200));
        assert.equal(await app.db.collection("tableSessions").countDocuments({ tableNumber: 1 }), 1);
        assert.equal(await app.db.collection("bookings").countDocuments({ tableNumber: 1 }), 1);
        assert.equal(expectStatus(await guest.request("GET", "/api/session"), 200).active, true);
        assert.equal(expectStatus(await rival.request("GET", "/api/session"), 200).active, false);
        expectStatus(await guest.request("POST", "/api/endSession", {}), 200);
        expectStatus(await manager.request("POST",
            "/api/manager/tables/" + app.tableIds[0] + "/ready", {}), 200);
        assert.equal(expectStatus(await guest.request("GET", "/api/booking-requests/current"), 200).status, "NONE");
    });

    await t.test("pending requests can be rejected, cancelled or expire", async () => {
        const rejected = expectStatus(await rival.request("POST", "/api/booking-requests",
            { name: "Bob", tableNumber: 2 }), 201);
        expectStatus(await manager.request("POST",
            "/api/manager/booking-requests/" + rejected.requestId + "/reject", {}), 200);
        assert.equal(expectStatus(await rival.request("GET", "/api/booking-requests/current"), 200).status, "REJECTED");
        expectStatus(await rival.request("POST", "/api/booking-requests/cancel", {}), 200);
        const expired = expectStatus(await rival.request("POST", "/api/booking-requests",
            { name: "Bob", tableNumber: 2 }), 201);
        await app.db.collection("bookingRequests").updateOne(
            { tokenHash: { $exists: true }, _id: require("mongodb").ObjectId.createFromHexString(expired.requestId) },
            { $set: { expiresAt: new Date(Date.now() - 1000) } });
        expectStatus(await manager.request("POST",
            "/api/manager/booking-requests/" + expired.requestId + "/approve", {}), 409);
        assert.equal(expectStatus(await rival.request("GET", "/api/booking-requests/current"), 200).status, "EXPIRED");
        assert.equal((await app.db.collection("tables").findOne({ tableNumber: 2 })).state, "AVAILABLE");
    });

    await t.test("only one request for a table can be approved", async () => {
        const firstGuest = await app.client().init();
        const secondGuest = await app.client().init();
        const first = expectStatus(await firstGuest.request("POST", "/api/booking-requests",
            { name: "First", tableNumber: 3 }), 201);
        const second = expectStatus(await secondGuest.request("POST", "/api/booking-requests",
            { name: "Second", tableNumber: 3 }), 201);
        expectStatus(await manager.request("POST",
            "/api/manager/booking-requests/" + first.requestId + "/approve", {}), 200);
        expectStatus(await manager.request("POST",
            "/api/manager/booking-requests/" + second.requestId + "/approve", {}), 409);
        expectStatus(await secondGuest.request("POST", "/api/booking-requests/complete", {}), 409);
        expectStatus(await firstGuest.request("POST", "/api/booking-requests/cancel", {}), 200);
        expectStatus(await secondGuest.request("POST", "/api/booking-requests/cancel", {}), 200);
    });

    await t.test("a failed final write retries using the same table, session and booking", async () => {
        const request = expectStatus(await rival.request("POST", "/api/booking-requests",
            { name: "Bob", tableNumber: 2 }), 201);
        expectStatus(await manager.request("POST",
            "/api/manager/booking-requests/" + request.requestId + "/approve", {}), 200);
        const bookings = require("../../models/bookings");
        const original = bookings.ensureBookingForRequest;
        bookings.ensureBookingForRequest = async () => { throw new Error("injected booking write failure"); };
        try {
            expectStatus(await rival.request("POST", "/api/booking-requests/complete", {}), 500);
        } finally {
            bookings.ensureBookingForRequest = original;
        }
        assert.equal((await app.db.collection("tables").findOne({ tableNumber: 2 })).state, "OCCUPIED");
        assert.equal(expectStatus(await rival.request("GET", "/api/booking-requests/current"), 200).status, "CLAIMING");
        expectStatus(await rival.request("POST", "/api/booking-requests/complete", {}), 200);
        assert.equal(await app.db.collection("tableSessions").countDocuments({ tableNumber: 2 }), 1);
        assert.equal(await app.db.collection("bookings").countDocuments({ tableNumber: 2 }), 1);
        expectStatus(await rival.request("POST", "/api/endSession", {}), 200);
        expectStatus(await manager.request("POST",
            "/api/manager/tables/" + app.tableIds[1] + "/ready", {}), 200);
    });

    await t.test("an abandoned claim releases the table; day close invalidates pending approval", async () => {
        const waiter = await app.client().init();
        const request = expectStatus(await waiter.request("POST", "/api/booking-requests",
            { name: "Abandoned", tableNumber: 3 }), 201);
        expectStatus(await manager.request("POST",
            "/api/manager/booking-requests/" + request.requestId + "/approve", {}), 200);
        const bookings = require("../../models/bookings");
        const original = bookings.ensureBookingForRequest;
        bookings.ensureBookingForRequest = async () => { throw new Error("injected failure"); };
        try {
            expectStatus(await waiter.request("POST", "/api/booking-requests/complete", {}), 500);
        } finally {
            bookings.ensureBookingForRequest = original;
        }
        await app.db.collection("bookingRequests").updateOne(
            { _id: require("mongodb").ObjectId.createFromHexString(request.requestId) },
            { $set: { expiresAt: new Date(Date.now() - 1000) } });
        await require("../../services/tableLifecycle").reconcileExpiredSessions();
        assert.equal((await app.db.collection("tables").findOne({ tableNumber: 3 })).state, "AVAILABLE");
        assert.equal(expectStatus(await waiter.request("GET", "/api/booking-requests/current"), 200).status, "EXPIRED");

        const pending = expectStatus(await waiter.request("POST", "/api/booking-requests",
            { name: "Late guest", tableNumber: 4 }), 201);
        expectStatus(await manager.request("POST",
            "/api/manager/booking-requests/" + pending.requestId + "/approve", {}), 200);
        expectStatus(await admin.request("POST", "/api/admin/reset", {}), 200);
        assert.equal(expectStatus(await waiter.request("GET", "/api/booking-requests/current"), 200).status, "EXPIRED");
        expectStatus(await waiter.request("POST", "/api/booking-requests/complete", {}), 409);
    });
});
