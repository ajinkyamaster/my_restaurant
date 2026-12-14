const test = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { fixture, expectStatus } = require("./support");

test("smoke: restaurant opens, serves one diner and closes the day", async (t) => {
    const app = await fixture();
    t.after(() => app.close());
    const admin = await app.client().init();
    const manager = await app.client().init();
    const diner = await app.client().init();

    assert.equal(expectStatus(await diner.request("GET", "/api/health"), 200).status, "ok");
    assert.equal(expectStatus(await diner.request("GET", "/api/menu"), 200).length, 1);
    expectStatus(await admin.login("admin"), 200);
    expectStatus(await manager.login("manager"), 200);
    const code = expectStatus(await manager.request("POST",
        `/api/manager/tables/${app.tableIds[0]}/booking-code`, {}), 200).code;
    expectStatus(await diner.request("POST", "/api/bookTable",
        { name: "Smoke diner", tableNumber: 1, bookingCode: code }), 200);
    expectStatus(await diner.request("POST", "/api/cart/add",
        { menuItemId: String(app.itemId), quantity: 1 }), 200);
    const order = expectStatus(await diner.request("POST", "/api/checkout", {}), 200);
    expectStatus(await manager.request("POST", `/api/manager/orders/${order.orderId}/confirm-cash`, {}), 200);
    expectStatus(await diner.request("POST", "/api/endSession", {}), 200);
    expectStatus(await manager.request("POST", `/api/manager/tables/${app.tableIds[0]}/ready`, {}), 200);
    expectStatus(await admin.request("POST", "/api/admin/reset", {}), 200);
    assert.equal(expectStatus(await diner.request("GET", "/api/health"), 200).status, "ok");

    await t.test("the real app entrypoint starts and stops cleanly", async () => {
        const reservation = net.createServer();
        await new Promise((resolve) => reservation.listen(0, "127.0.0.1", resolve));
        const port = reservation.address().port;
        await new Promise((resolve) => reservation.close(resolve));
        const child = spawn(process.execPath, [path.resolve(__dirname, "../../app.js")], {
            env: { ...process.env, PORT: String(port), DB_NAME: "restaurant_startup_smoke" },
            stdio: ["ignore", "pipe", "pipe"]
        });
        let output = "";
        child.stdout.on("data", (chunk) => { output += chunk.toString(); });
        child.stderr.on("data", (chunk) => { output += chunk.toString(); });
        try {
            let healthy = false;
            const deadline = Date.now() + 6000;
            while (Date.now() < deadline && child.exitCode === null) {
                try {
                    const response = await fetch(`http://127.0.0.1:${port}/api/health`,
                        { signal: AbortSignal.timeout(500) });
                    if (response.status === 200) { healthy = true; break; }
                } catch { /* Boot is still in progress. */ }
                await new Promise((resolve) => setTimeout(resolve, 100));
            }
            assert.ok(healthy, `app.js did not become healthy: ${output}`);
        } finally {
            if (child.exitCode === null) child.kill("SIGTERM");
            let killTimer;
            const exitCode = child.exitCode !== null ? child.exitCode : await Promise.race([
                new Promise((resolve) => child.once("exit", resolve)),
                new Promise((resolve) => {
                    killTimer = setTimeout(() => { child.kill("SIGKILL"); resolve(-1); }, 4000);
                })
            ]);
            clearTimeout(killTimer);
            assert.equal(exitCode, 0, `app.js did not shut down cleanly: ${output}`);
        }
    });
});
