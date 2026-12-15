const test = require("node:test");
const assert = require("node:assert/strict");
const { fixture, expectStatus } = require("./support");

test("dine-in booking: QR, manual fallback, atomic claims, recovery and day close", async (t) => {
    const app = await fixture();
    t.after(() => app.close());
    const manager = await app.client().init();
    const admin = await app.client().init();
    expectStatus(await manager.login("manager"), 200);
    expectStatus(await admin.login("admin"), 200);

    await t.test("manual table number is a fallback; QR token is not in public table data", async () => {
        const guest = await app.client().init();
        expectStatus(await guest.request("GET", "/api/tables"), 404);
        expectStatus(await guest.request("GET", "/api/qr-tables/1"), 400);
        expectStatus(await guest.request("POST", "/api/bookTable", { name: "Guest" }), 400);
        expectStatus(await guest.request("POST", "/api/booking-requests", { name: "Remote", tableNumber: 1 }), 404);
        assert.equal(expectStatus(await guest.request("GET", `/api/qr-tables/${app.qrTokens[0]}`), 200).tableNumber, 1);
        const adminTables = expectStatus(await admin.request("GET", "/api/admin/tables"), 200).tables;
        assert.equal(adminTables[0].qrToken, app.qrTokens[0]);
    });

    await t.test("manual fallback claims the assigned table without a staff code", async () => {
        const guest = await app.client().init();
        expectStatus(await guest.request("POST", "/api/bookTable", { name: "Manual guest", tableNumber: 4 }), 200);
        assert.equal(expectStatus(await guest.request("GET", "/api/session"), 200).tableNumber, 4);
        expectStatus(await guest.request("POST", `/api/qr-tables/${app.qrTokens[2]}/book`,
            { name: "Second table" }), 409);
        expectStatus(await guest.request("POST", "/api/endSession", {}), 200);
        expectStatus(await manager.request("POST", `/api/manager/tables/${app.tableIds[3]}/ready`, {}), 200);
    });

    await t.test("simultaneous scans create exactly one visit and expose no other customer's session", async () => {
        const guests = await Promise.all(Array.from({ length: 8 }, () => app.client().init()));
        const results = await Promise.allSettled(guests.map((guest, i) =>
            guest.request("POST", `/api/qr-tables/${app.qrTokens[0]}/book`, { name: `Guest ${i}` })));
        assert.ok(results.every((result) => result.status === "fulfilled"));
        assert.equal(results.filter((result) => result.value.status === 200).length, 1);
        assert.ok(results.every((result) => [200, 409].includes(result.value.status)));
        assert.equal(await app.db.collection("tableSessions").countDocuments({ tableNumber: 1, status: "active" }), 1);
        assert.equal(await app.db.collection("bookings").countDocuments({ tableNumber: 1 }), 1);
        const winner = guests[results.findIndex((result) => result.value.status === 200)];
        const loser = guests[results.findIndex((result) => result.value.status === 409)];
        assert.equal(expectStatus(await winner.request("GET", "/api/session"), 200).active, true);
        assert.equal(expectStatus(await loser.request("GET", "/api/session"), 200).active, false);
        assert.equal(expectStatus(await manager.request("GET", "/api/manager/turnover"), 200)
            .tables.find((table) => table.tableNumber === 1).state, "OCCUPIED");
        expectStatus(await winner.request("POST", "/api/endSession", {}), 200);
        assert.equal(expectStatus(await guestRead(app, app.qrTokens[0]), 200).state, "CLEANING");
        expectStatus(await manager.request("POST", `/api/manager/tables/${app.tableIds[0]}/ready`, {}), 200);
    });

    await t.test("a failed booking write releases the table for a new QR scan", async () => {
        const guest = await app.client().init();
        const bookings = require("../../models/bookings");
        const original = bookings.createBooking;
        bookings.createBooking = async () => { throw new Error("injected booking failure"); };
        try {
            expectStatus(await guest.request("POST", `/api/qr-tables/${app.qrTokens[1]}/book`,
                { name: "Retry guest" }), 500);
        } finally { bookings.createBooking = original; }
        assert.equal((await app.db.collection("tables").findOne({ tableNumber: 2 })).state, "AVAILABLE");
        assert.equal(expectStatus(await guest.request("GET", "/api/session"), 200).active, false);
        expectStatus(await guest.request("POST", `/api/qr-tables/${app.qrTokens[1]}/book`,
            { name: "Retry guest" }), 200);
        expectStatus(await guest.request("POST", "/api/endSession", {}), 200);
        expectStatus(await manager.request("POST", `/api/manager/tables/${app.tableIds[1]}/ready`, {}), 200);
    });

    await t.test("day close leaves no active QR visit and the link remains tied to its table", async () => {
        const guest = await app.client().init();
        expectStatus(await guest.request("POST", `/api/qr-tables/${app.qrTokens[2]}/book`,
            { name: "Late guest" }), 200);
        expectStatus(await admin.request("POST", "/api/admin/reset", {}), 200);
        assert.equal(expectStatus(await guest.request("GET", "/api/session"), 200).active, false);
        assert.equal(expectStatus(await guest.request("GET", `/api/qr-tables/${app.qrTokens[2]}`), 200).state, "CLEANING");
        expectStatus(await guest.request("POST", `/api/qr-tables/${app.qrTokens[2]}/book`,
            { name: "Next guest" }), 409);
    });
});

async function guestRead(app, token) {
    const reader = await app.client().init();
    return reader.request("GET", `/api/qr-tables/${token}`);
}
