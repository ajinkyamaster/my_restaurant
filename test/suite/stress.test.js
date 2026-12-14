const test = require("node:test");
const assert = require("node:assert/strict");
const { fixture, expectStatus } = require("./support");

test("demo-scale concurrency: booking, cart, checkout and reads", async (t) => {
    const app = await fixture();
    t.after(() => app.close());
    const manager = await app.client().init();
    expectStatus(await manager.login("manager"), 200);
    const contenders = await Promise.all(Array.from({ length: 12 }, async () => app.client().init()));

    await t.test("12 simultaneous claims allow exactly one diner", async () => {
        const code = expectStatus(await manager.request("POST",
            `/api/manager/tables/${app.tableIds[0]}/booking-code`, {}), 200).code;
        const results = await Promise.allSettled(contenders.map((client, i) => client.request("POST",
            "/api/bookTable", { name: `Diner ${i}`, tableNumber: 1, bookingCode: code })));
        assert.ok(results.every((result) => result.status === "fulfilled"), "no rejected HTTP promises");
        const responses = results.map((result) => result.value);
        assert.equal(responses.filter((result) => result.status === 200).length, 1);
        assert.ok(responses.every((result) => [200, 409].includes(result.status)));
        assert.equal(await app.db.collection("tableSessions").countDocuments({
            tableNumber: 1, status: "active" }), 1);
        app.diner = contenders[responses.findIndex((result) => result.status === 200)];
    });

    await t.test("12 cart writes and 12 checkouts preserve one order", async () => {
        const diner = app.diner;
        const itemId = String(app.itemId);
        const writes = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => diner.request(
            "POST", "/api/cart/add", { menuItemId: itemId, quantity: i + 1 })));
        assert.ok(writes.every((result) => result.status === "fulfilled"));
        assert.ok(writes.every((result) => [200, 409].includes(result.value.status)));
        const cart = expectStatus(await diner.request("GET", "/api/cart"), 200);
        assert.equal(cart.cart.length, 1);
        assert.ok(cart.cart[0].quantity >= 1 && cart.cart[0].quantity <= 12);
        const checkouts = await Promise.allSettled(Array.from({ length: 12 }, () =>
            diner.request("POST", "/api/checkout", {})));
        assert.ok(checkouts.every((result) => result.status === "fulfilled"));
        assert.ok(checkouts.some((result) => result.value.status === 200));
        assert.ok(checkouts.every((result) => [200, 400, 409].includes(result.value.status)));
        assert.equal(await app.db.collection("orders").countDocuments({ tableNumber: 1 }), 1);
        const order = await app.db.collection("orders").findOne({ tableNumber: 1 });
        assert.equal(order.grandTotal, cart.grandTotal);
        expectStatus(await manager.request("POST", `/api/manager/orders/${order._id}/confirm-cash`, {}), 200);
        expectStatus(await diner.request("POST", "/api/endSession", {}), 200);
        expectStatus(await manager.request("POST", `/api/manager/tables/${app.tableIds[0]}/ready`, {}), 200);
    });

    await t.test("60 parallel read requests remain healthy within a demo budget", async () => {
        const reader = await app.client().init();
        const paths = ["/api/health", "/api/menu", "/api/tables"];
        const started = Date.now();
        const requests = Array.from({ length: 60 }, (_, i) => reader.request("GET", paths[i % paths.length],
            undefined, { timeoutMs: 15000 }));
        const responses = await Promise.allSettled(requests);
        assert.ok(responses.every((result) => result.status === "fulfilled"),
            "every read must resolve before its deadline");
        assert.ok(responses.every((result) => result.value.status === 200),
            "no 5xx or throttling at demo load");
        assert.ok(Date.now() - started < 30000, "demo read burst must complete within 30 seconds");
        const control = await app.db.collection("serviceControl").findOne({ _id: "service-day" });
        assert.equal(control.inFlight, 0);
    });

    await t.test("12 concurrent demo online checkouts capture one order", async () => {
        const diner = await app.client().init();
        const code = expectStatus(await manager.request("POST",
            `/api/manager/tables/${app.tableIds[1]}/booking-code`, {}), 200).code;
        expectStatus(await diner.request("POST", "/api/bookTable",
            { name: "Online diner", tableNumber: 2, bookingCode: code }), 200);
        expectStatus(await diner.request("POST", "/api/cart/add",
            { menuItemId: String(app.itemId), quantity: 1 }), 200);
        const responses = await Promise.allSettled(Array.from({ length: 12 }, () =>
            diner.request("POST", "/api/checkout", { mode: "ONLINE" })));
        assert.ok(responses.every((result) => result.status === "fulfilled"));
        assert.ok(responses.some((result) => result.value.status === 200));
        assert.ok(responses.every((result) => [200, 409].includes(result.value.status)));
        const orders = await app.db.collection("orders").find({ tableNumber: 2 }).toArray();
        assert.equal(orders.length, 1);
        assert.equal(orders[0].payment.status, "CAPTURED");
        assert.match(orders[0].payment.transactionId, /^mock_[0-9a-f]{32}$/);
        expectStatus(await diner.request("POST", "/api/endSession", {}), 200);
    });
});
