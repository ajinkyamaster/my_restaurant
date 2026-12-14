const test = require("node:test");
const assert = require("node:assert/strict");
const { fixture, expectStatus } = require("./support");

test("failure handling: validation, unhealthy dependencies and rejected promises", async (t) => {
    const app = await fixture();
    t.after(() => app.close());
    const anonymous = await app.client().init();
    const admin = await app.client().init();
    const manager = await app.client().init();
    const guest = await app.client().init();
    expectStatus(await admin.login("admin"), 200);
    expectStatus(await manager.login("manager"), 200);

    await t.test("invalid input, CSRF and unsupported routes return defined JSON errors", async () => {
        expectStatus(await anonymous.request("POST", "/api/bookTable", "{broken",
            { raw: true, headers: { "Content-Type": "application/json" } }), 400);
        expectStatus(await anonymous.request("POST", "/api/bookTable", { name: "A" },
            { noCsrf: true }), 403);
        expectStatus(await anonymous.request("POST", "/api/bookTable", { name: "A" },
            { origin: "https://malicious.invalid" }), 403);
        expectStatus(await admin.request("POST", "/api/admin/menu/update",
            { id: { $gt: "" }, name: "Soup", price: 1 }), 400);
        expectStatus(await manager.request("POST", "/api/manager/tables/invalid/ready", {}), 400);
        expectStatus(await manager.request("POST", "/api/manager/tables/invalid/booking-code", {}), 400);
        expectStatus(await anonymous.request("POST", "/api/not-an-endpoint", {}), 404);
        const oversized = JSON.stringify({ junk: "x".repeat(70000) });
        expectStatus(await anonymous.request("POST", "/api/bookTable", oversized,
            { raw: true, headers: { "Content-Type": "application/json" } }), 413);
    });

    await t.test("health reports a rejected ping as unavailable and recovers", async () => {
        const original = app.db.command;
        app.db.command = async () => { throw new Error("database secret should not leak"); };
        try {
            const unhealthy = await anonymous.request("GET", "/api/health");
            assert.equal(unhealthy.status, 503);
            assert.equal(unhealthy.data.status, "unavailable");
            assert.ok(!JSON.stringify(unhealthy.data).includes("database secret"));
        } finally {
            app.db.command = original;
        }
        assert.equal(expectStatus(await anonymous.request("GET", "/api/health"), 200).status, "ok");
    });

    await t.test("health responds before the client deadline when ping hangs", async () => {
        const original = app.db.command;
        app.db.command = () => new Promise(() => {});
        const started = Date.now();
        try {
            const unhealthy = await anonymous.request("GET", "/api/health", undefined,
                { timeoutMs: 4000 });
            assert.equal(unhealthy.status, 503);
            assert.ok(Date.now() - started < 3500, "health should have a bounded dependency timeout");
        } finally {
            app.db.command = original;
        }
    });

    await t.test("async route and Promise.all failures are sanitized", async () => {
        const menu = require("../../models/menu");
        const originalMenu = menu.getAllMenuItems;
        menu.getAllMenuItems = async () => { throw new Error("private menu failure"); };
        try {
            assert.deepEqual(expectStatus(await anonymous.request("GET", "/api/menu"), 500),
                { error: "Internal server error" });
            assert.deepEqual(expectStatus(await admin.request("GET", "/api/admin/dashboard"), 500),
                { error: "Internal server error" });
        } finally {
            menu.getAllMenuItems = originalMenu;
        }
        expectStatus(await anonymous.request("GET", "/api/menu"), 200);
        expectStatus(await admin.request("GET", "/api/admin/dashboard"), 200);
    });

    await t.test("gated operation releases its counter after a rejected promise", async () => {
        const orders = require("../../models/orders");
        const original = orders.acceptOrder;
        orders.acceptOrder = async () => { throw new Error("private order failure"); };
        try {
            assert.deepEqual(expectStatus(await manager.request("POST", "/api/manager/acceptOrder",
                { orderId: String(app.itemId) }), 500), { error: "Internal server error" });
        } finally {
            orders.acceptOrder = original;
        }
        const gate = await app.db.collection("serviceControl").findOne({ _id: "service-day" });
        assert.equal(gate.inFlight, 0);
        expectStatus(await manager.request("GET", "/api/manager/orders"), 200);
    });

    await t.test("failed checkout can be retried without a duplicate order", async () => {
        const code = expectStatus(await manager.request("POST",
            `/api/manager/tables/${app.tableIds[0]}/booking-code`, {}), 200).code;
        expectStatus(await guest.request("POST", "/api/bookTable",
            { name: "Retry guest", tableNumber: 1, bookingCode: code }), 200);
        expectStatus(await guest.request("POST", "/api/cart/add",
            { menuItemId: String(app.itemId), quantity: 1 }), 200);
        const orders = require("../../models/orders");
        const original = orders.createOrder;
        orders.createOrder = async () => { throw new Error("private insert failure"); };
        try {
            assert.deepEqual(expectStatus(await guest.request("POST", "/api/checkout", {}), 500),
                { error: "Internal server error" });
        } finally {
            orders.createOrder = original;
        }
        assert.equal((await app.db.collection("serviceControl").findOne({ _id: "service-day" })).inFlight, 0);
        expectStatus(await guest.request("POST", "/api/checkout", {}), 409);
        await app.db.collection("tableSessions").updateOne({ tableNumber: 1, status: "active" },
            { $set: { checkoutStartedAt: new Date(Date.now() - 180000) } });
        expectStatus(await guest.request("POST", "/api/checkout", {}), 200);
        assert.equal(await app.db.collection("orders").countDocuments({ tableNumber: 1 }), 1);
    });
});
