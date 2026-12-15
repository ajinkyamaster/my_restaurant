const test = require("node:test");
const assert = require("node:assert/strict");
const { fixture, expectStatus, registeredRoutes } = require("./support");

test("every API route: status, response and role contract", async (t) => {
    const app = await fixture();
    t.after(() => app.close());
    const anonymous = await app.client().init();
    const admin = await app.client().init();
    const manager = await app.client().init();
    const guest = await app.client().init();
    const guest2 = await app.client().init();
    const id1 = String(app.tableIds[0]);
    const id2 = String(app.tableIds[1]);
    const itemId = String(app.itemId);

    await t.test("public endpoints and unauthenticated customer status codes", async () => {
        assert.equal(expectStatus(await anonymous.request("GET", "/api/health"), 200).status, "ok");
        expectStatus(await anonymous.request("POST", "/api/mock-gateway/charge",
            { idempotencyKey: "00000000-0000-0000-0000-000000000000", amount: 100, currency: "INR" }), 401);
        assert.ok(Array.isArray(expectStatus(await anonymous.request("GET", "/api/menu"), 200)));
        assert.equal(expectStatus(await anonymous.request("GET", "/api/tables"), 200).length, 4);
        assert.equal(expectStatus(await anonymous.request("GET", "/api/session"), 200).active, false);
        assert.deepEqual(expectStatus(await anonymous.request("GET", "/api/myPayments"), 200).tableOrders, []);
        assert.equal(expectStatus(await anonymous.request("GET", "/api/booking-requests/current"), 200).status, "NONE");
        expectStatus(await anonymous.request("POST", "/api/booking-requests/complete", {}), 401);
        expectStatus(await anonymous.request("POST", "/api/booking-requests", { name: "Guest" }), 400);
        for (const [method, url, body] of [
            ["GET", "/api/cart"], ["POST", "/api/cart/add", {}],
            ["POST", "/api/cart/remove", {}], ["POST", "/api/cart/update", {}],
            ["GET", "/api/orders"], ["GET", "/api/payments"],
            ["POST", "/api/checkout", {}]
        ]) expectStatus(await anonymous.request(method, url, body), 401, url);
        expectStatus(await anonymous.request("POST", "/api/endSession", {}), 200);
        expectStatus(await anonymous.request("POST", "/api/auth/refresh", {}), 401);
        assert.equal(expectStatus(await anonymous.request("GET", "/api/admin/session"), 200).authenticated, false);
        assert.equal(expectStatus(await anonymous.request("GET", "/api/manager/session"), 200).authenticated, false);
        expectStatus(await anonymous.request("GET", "/api/missing"), 404);
        expectStatus(await anonymous.request("POST", "/api/bookTable", { name: "Guest" }), 400);
    });

    await t.test("staff login, refresh and authorization for every protected route", async () => {
        expectStatus(await admin.login("admin", "admin", "incorrect"), 401);
        expectStatus(await manager.login("manager", "manager", "incorrect"), 401);
        expectStatus(await admin.login("admin"), 200);
        expectStatus(await manager.login("manager"), 200);
        assert.equal(expectStatus(await admin.request("GET", "/api/admin/session"), 200).authenticated, true);
        assert.equal(expectStatus(await manager.request("GET", "/api/manager/session"), 200).authenticated, true);
        const oldRefresh = manager.cookie("rt");
        expectStatus(await manager.request("POST", "/api/auth/refresh", {}), 200);
        assert.notEqual(manager.cookie("rt"), oldRefresh);

        const adminRoutes = [
            ["GET", "/dashboard"], ["GET", "/menu"], ["POST", "/menu"],
            ["POST", "/menu/update"], ["POST", "/menu/delete"],
            ["GET", "/tables"], ["POST", "/tables"],
            ["POST", "/tables/update"], ["POST", "/tables/delete"],
            ["GET", "/bookings"], ["GET", "/turnover"], ["GET", "/archive"],
            ["POST", `/tables/${id1}/booking-code`], ["POST", `/tables/${id1}/ready`],
            ["GET", "/managers"], ["POST", "/managers/create"],
            ["POST", "/managers/vacate"], ["POST", "/admins/create"],
            ["POST", "/reset"]
        ];
        const managerRoutes = [
            ["GET", "/orders"], ["POST", "/acceptOrder"],
            ["POST", `/orders/${id1}/status`],
            ["POST", `/orders/${id1}/confirm-cash`],
            ["POST", `/orders/${id1}/void-cash`],
            ["GET", "/turnover"],
            ["GET", "/booking-requests"],
            ["POST", `/booking-requests/${id1}/approve`],
            ["POST", `/booking-requests/${id1}/reject`],
            ["POST", `/tables/${id1}/booking-code`],
            ["POST", `/tables/${id1}/ready`]
        ];
        for (const [method, suffix] of adminRoutes) {
            const url = `/api/admin${suffix}`;
            expectStatus(await anonymous.request(method, url, method === "GET" ? undefined : {}), 401, `anonymous ${url}`);
            expectStatus(await manager.request(method, url, method === "GET" ? undefined : {}), 401, `manager ${url}`);
        }
        for (const [method, suffix] of managerRoutes) {
            const url = `/api/manager${suffix}`;
            expectStatus(await anonymous.request(method, url, method === "GET" ? undefined : {}), 401, `anonymous ${url}`);
            expectStatus(await admin.request(method, url, method === "GET" ? undefined : {}), 401, `admin ${url}`);
        }
    });

    await t.test("admin menu, table and account endpoints", async () => {
        const dashboard = expectStatus(await admin.request("GET", "/api/admin/dashboard"), 200);
        assert.equal(dashboard.stats.totalTables, 4);
        expectStatus(await admin.request("POST", "/api/admin/menu", { name: "Soup", price: 50 }), 200);
        expectStatus(await admin.request("POST", "/api/admin/menu", { name: "Bad", price: -1 }), 400);
        const soup = expectStatus(await admin.request("GET", "/api/admin/menu"), 200)
            .menuItems.find((item) => item.name === "Soup");
        expectStatus(await admin.request("POST", "/api/admin/menu/update",
            { id: soup._id, name: "Tomato soup", price: 55 }), 200);
        expectStatus(await admin.request("POST", "/api/admin/menu/delete", { id: soup._id }), 200);
        expectStatus(await admin.request("POST", "/api/admin/menu/update",
            { id: soup._id, name: "Gone", price: 10 }), 404);
        expectStatus(await admin.request("POST", "/api/admin/tables", { tableNumber: 5, capacity: 2 }), 200);
        expectStatus(await admin.request("POST", "/api/admin/tables", { tableNumber: 5, capacity: 2 }), 409);
        const added = expectStatus(await admin.request("GET", "/api/admin/tables"), 200)
            .tables.find((table) => table.tableNumber === 5);
        expectStatus(await admin.request("POST", "/api/admin/tables/update",
            { id: added._id, tableNumber: 6, capacity: 3 }), 200);
        expectStatus(await admin.request("POST", "/api/admin/tables/delete", { id: added._id }), 200);
        expectStatus(await admin.request("POST", "/api/admin/tables/delete", { id: added._id }), 409);
        expectStatus(await admin.request("POST", "/api/admin/managers/create",
            { username: "temporary", password: "Temporary123" }), 200);
        assert.ok(expectStatus(await admin.request("GET", "/api/admin/managers"), 200)
            .managers.some((person) => person.username === "temporary"));
        expectStatus(await admin.request("POST", "/api/admin/managers/vacate",
            { username: "temporary" }), 200);
        expectStatus(await admin.request("POST", "/api/admin/managers/vacate",
            { username: "temporary" }), 404);
        expectStatus(await admin.request("POST", "/api/admin/admins/create",
            { username: "secondadmin", password: "SecondAdmin123" }), 200);
        const secondAdmin = await app.client().init();
        expectStatus(await secondAdmin.login("admin", "secondadmin", "SecondAdmin123"), 200);
    });

    await t.test("booking, cart, checkout, order stages and cash settlement", async () => {
        const code = expectStatus(await manager.request("POST",
            `/api/manager/tables/${id1}/booking-code`, {}), 200).code;
        expectStatus(await guest.request("POST", "/api/bookTable",
            { name: "Alice", tableNumber: 1, bookingCode: "000000" }), 409);
        expectStatus(await guest.request("POST", "/api/bookTable",
            { name: "Alice", tableNumber: 1, bookingCode: code }), 200);
        expectStatus(await guest2.request("POST", "/api/bookTable",
            { name: "Bob", tableNumber: 1, bookingCode: code }), 409);
        assert.equal(expectStatus(await guest.request("GET", "/api/session"), 200).customerName, "Alice");
        assert.equal(expectStatus(await admin.request("GET", "/api/admin/bookings"), 200)
            .bookings[0].status, "Booking Active");
        expectStatus(await guest.request("GET", "/api/cart"), 200);
        expectStatus(await guest.request("POST", "/api/checkout", {}), 400);
        expectStatus(await guest.request("POST", "/api/cart/add",
            { menuItemId: itemId, quantity: 2, price: 0.01 }), 200);
        assert.equal(expectStatus(await guest.request("GET", "/api/payments"), 200).grandTotal, 250);
        expectStatus(await guest.request("POST", "/api/cart/update",
            { menuItemId: itemId, quantity: 3 }), 200);
        expectStatus(await guest.request("POST", "/api/cart/remove", { menuItemId: itemId }), 200);
        assert.equal(expectStatus(await guest.request("GET", "/api/cart"), 200).cart.length, 0);
        expectStatus(await guest.request("POST", "/api/cart/add",
            { menuItemId: itemId, quantity: 2 }), 200);
        const first = expectStatus(await guest.request("POST", "/api/checkout", {}), 200);
        assert.equal(first.grandTotal, 250);
        assert.equal(expectStatus(await guest.request("GET", "/api/orders"), 200).orders.length, 1);
        assert.equal(expectStatus(await guest.request("GET", "/api/myPayments"), 200).tableOrders.length, 1);
        assert.equal(expectStatus(await guest2.request("GET", "/api/myPayments"), 200).tableOrders.length, 0);
        assert.equal(expectStatus(await manager.request("GET", "/api/manager/orders"), 200).orders.length, 1);
        expectStatus(await manager.request("POST", `/api/manager/orders/${first.orderId}/status`,
            { status: "READY" }), 409);
        expectStatus(await manager.request("POST", "/api/manager/acceptOrder",
            { orderId: first.orderId }), 200);
        for (const status of ["PREPARING", "READY", "SERVED"]) {
            expectStatus(await manager.request("POST", `/api/manager/orders/${first.orderId}/status`,
                { status }), 200);
        }
        expectStatus(await guest.request("POST", "/api/endSession", {}), 409);
        expectStatus(await manager.request("POST", `/api/manager/orders/${first.orderId}/confirm-cash`, {}), 200);
        expectStatus(await manager.request("POST", `/api/manager/orders/${first.orderId}/confirm-cash`, {}), 409);
        expectStatus(await guest.request("POST", "/api/cart/add",
            { menuItemId: itemId, quantity: 1 }), 200);
        const second = expectStatus(await guest.request("POST", "/api/checkout", {}), 200);
        expectStatus(await manager.request("POST", `/api/manager/orders/${second.orderId}/void-cash`,
            { reason: "Guest cancelled" }), 200);
        expectStatus(await manager.request("POST", `/api/manager/orders/${second.orderId}/void-cash`,
            { reason: "Guest cancelled" }), 409);
        assert.equal(expectStatus(await admin.request("GET", "/api/admin/dashboard"), 200)
            .stats.totalRevenue, 250);
        assert.equal(expectStatus(await manager.request("GET", "/api/manager/turnover"), 200)
            .tables.find((table) => table.tableNumber === 1).state, "OCCUPIED");
        expectStatus(await guest.request("POST", "/api/endSession", {}), 200);
        assert.equal(expectStatus(await guest.request("GET", "/api/session"), 200).active, false);
        expectStatus(await guest.request("GET", "/api/orders"), 401);
        assert.equal(expectStatus(await guest.request("GET", "/api/myPayments"), 200).tableOrders.length, 0);
        expectStatus(await manager.request("POST", `/api/manager/tables/${id1}/ready`, {}), 200);
        expectStatus(await manager.request("POST", `/api/manager/tables/${id1}/ready`, {}), 409);
    });

    await t.test("mock online checkout captures once and cannot be cash-confirmed", async () => {
        const thirdId = String(app.tableIds[2]);
        const code = expectStatus(await manager.request("POST",
            `/api/manager/tables/${thirdId}/booking-code`, {}), 200).code;
        expectStatus(await guest.request("POST", "/api/bookTable",
            { name: "Online guest", tableNumber: 3, bookingCode: code }), 200);
        expectStatus(await guest.request("POST", "/api/cart/add",
            { menuItemId: itemId, quantity: 1 }), 200);
        expectStatus(await guest.request("POST", "/api/checkout", { mode: "CARD" }), 400);
        const previousDelay = process.env.MOCK_GATEWAY_DELAY_MS;
        process.env.MOCK_GATEWAY_DELAY_MS = "75";
        const startedAt = Date.now();
        let paid;
        try {
            paid = expectStatus(await guest.request("POST", "/api/checkout", { mode: "ONLINE" }), 200);
        } finally {
            process.env.MOCK_GATEWAY_DELAY_MS = previousDelay;
        }
        assert.ok(Date.now() - startedAt >= 65, "the gateway waits for its fixed delay");
        assert.equal(paid.payment.mode, "ONLINE");
        assert.equal(paid.payment.status, "CAPTURED");
        assert.match(paid.payment.transactionId, /^mock_[0-9a-f]{32}$/);
        const retry = expectStatus(await guest.request("POST", "/api/checkout", { mode: "ONLINE" }), 200);
        assert.equal(retry.orderId, paid.orderId);
        assert.equal(await app.db.collection("orders").countDocuments({ tableNumber: 3 }), 1);
        expectStatus(await manager.request("POST", `/api/manager/orders/${paid.orderId}/confirm-cash`, {}), 409);
        const dashboard = expectStatus(await admin.request("GET", "/api/admin/dashboard"), 200);
        assert.equal(dashboard.stats.mockOnlineSales, 125);
        assert.equal(dashboard.stats.totalRevenue, 250);
        expectStatus(await guest.request("POST", "/api/endSession", {}), 200);
        expectStatus(await manager.request("POST", `/api/manager/tables/${thirdId}/ready`, {}), 200);
    });

    await t.test("staff approval books the waiting guest without sharing a code", async () => {
        const diner = await app.client().init();
        const rival = await app.client().init();
        const request = expectStatus(await diner.request("POST", "/api/booking-requests",
            { name: "Waiting guest", tableNumber: 4 }), 201);
        assert.equal(request.status, "PENDING");
        assert.ok(diner.cookie("br"));
        assert.equal(expectStatus(await diner.request("GET", "/api/booking-requests/current"), 200).status, "PENDING");
        const rivalRequest = expectStatus(await rival.request("POST", "/api/booking-requests",
            { name: "Rival guest", tableNumber: 4 }), 201);
        assert.equal(expectStatus(await manager.request("GET", "/api/manager/booking-requests"), 200)
            .requests.length, 2);
        expectStatus(await manager.request("POST", `/api/manager/booking-requests/${request.requestId}/approve`, {}), 200);
        expectStatus(await manager.request("POST", `/api/manager/booking-requests/${rivalRequest.requestId}/approve`, {}), 409);
        assert.equal(expectStatus(await diner.request("GET", "/api/booking-requests/current"), 200).status, "APPROVED");
        assert.equal(expectStatus(await anonymous.request("POST", "/api/booking-requests/complete", {}), 401).error,
            "No booking request on this browser");
        const completed = expectStatus(await diner.request("POST", "/api/booking-requests/complete", {}), 200);
        assert.equal(completed.booking.tableNumber, 4);
        assert.ok(diner.cookie("ts"));
        assert.equal(expectStatus(await diner.request("GET", "/api/session"), 200).active, true);
        expectStatus(await diner.request("POST", "/api/booking-requests/complete", {}), 200);
        assert.equal(await app.db.collection("tableSessions").countDocuments({ tableNumber: 4 }), 1);
        assert.equal(await app.db.collection("bookings").countDocuments({ tableNumber: 4 }), 1);
        expectStatus(await manager.request("POST", `/api/manager/booking-requests/${rivalRequest.requestId}/reject`, {}), 200);
        assert.equal(expectStatus(await rival.request("GET", "/api/booking-requests/current"), 200).status, "REJECTED");
        expectStatus(await rival.request("POST", "/api/booking-requests/cancel", {}), 200);
        expectStatus(await diner.request("POST", "/api/endSession", {}), 200);
        expectStatus(await manager.request("POST", `/api/manager/tables/${app.tableIds[3]}/ready`, {}), 200);
    });

    await t.test("admin table actions, archive, reset and logout", async () => {
        assert.equal(expectStatus(await admin.request("GET", "/api/admin/turnover"), 200)
            .summary.available, 4);
        const code = expectStatus(await admin.request("POST",
            `/api/admin/tables/${id2}/booking-code`, {}), 200).code;
        expectStatus(await guest2.request("POST", "/api/bookTable",
            { name: "Bob", tableNumber: 2, bookingCode: code }), 200);
        expectStatus(await guest2.request("POST", "/api/endSession", {}), 200);
        expectStatus(await admin.request("POST", `/api/admin/tables/${id2}/ready`, {}), 200);
        expectStatus(await admin.request("POST", "/api/admin/reset", {}), 200);
        const archive = expectStatus(await admin.request("GET", "/api/admin/archive?limit=1&offset=0"), 200);
        assert.equal(archive.orders.length, 1);
        assert.equal(archive.bookings.length, 1);
        expectStatus(await admin.request("GET", "/api/admin/archive?limit=0"), 400);
        assert.equal(expectStatus(await manager.request("GET", "/api/manager/orders"), 200).orders.length, 0);
        expectStatus(await manager.request("POST", "/api/manager/logout", {}), 200);
        expectStatus(await admin.request("POST", "/api/admin/logout", {}), 200);
        assert.equal(expectStatus(await manager.request("GET", "/api/manager/session"), 200).authenticated, false);
        assert.equal(expectStatus(await admin.request("GET", "/api/admin/session"), 200).authenticated, false);
        expectStatus(await manager.request("GET", "/api/manager/orders"), 401);
    });

    await t.test("route inventory is fully exercised", () => {
        const missing = [...registeredRoutes()].filter((route) => !app.coverage.has(route));
        assert.deepEqual(missing, [], `Untested registered endpoints: ${missing.join(", ")}`);
    });
});
