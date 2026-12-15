const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const bcrypt = require("bcryptjs");
const crypto = require("node:crypto");
const { MongoMemoryServer } = require("mongodb-memory-server");

const ADMIN_PASSWORD = "AdminPass123";
const MANAGER_PASSWORD = "ManagerPass123";

function normalizeRoute(method, url) {
    const pathname = new URL(url, "http://localhost").pathname;
    return `${method.toUpperCase()} ${pathname
        .replace(/\/[A-Za-z0-9_-]{43}(?=\/|$)/g, "/:token")
        .replace(/\/[a-f0-9]{24}(?=\/|$)/gi, "/:id")}`;
}

function registeredRoutes() {
    const root = path.resolve(__dirname, "../..");
    const files = [
        ["app.js", ""], ["routes/auth/api.js", "/api/auth"],
        ["routes/admin/api.js", "/api/admin"],
        ["routes/manager/api.js", "/api/manager"],
        ["routes/customer/api.js", "/api"]
    ];
    const routes = new Set();
    for (const [file, prefix] of files) {
        const source = fs.readFileSync(path.join(root, file), "utf8");
        const expression = /\b(?:app|router)\.(get|post|put|patch|delete)\(\s*(['"`])([^'"`]+)\2/g;
        for (const match of source.matchAll(expression)) {
            routes.add(`${match[1].toUpperCase()} ${prefix}${match[3]}`);
        }
    }
    return routes;
}

class HttpClient {
    constructor(base, coverage) {
        this.base = base;
        this.coverage = coverage;
        this.cookies = new Map();
        this.csrfToken = null;
    }

    cookie(name) { return this.cookies.get(name); }

    async request(method, url, body, options = {}) {
        const headers = { ...(options.headers || {}) };
        if (this.cookies.size) {
            headers.Cookie = [...this.cookies].map(([key, value]) => `${key}=${value}`).join("; ");
        }
        if (method !== "GET") {
            if (!options.noCsrf) headers["X-CSRF-Token"] = this.csrfToken;
            if (!options.raw) headers["Content-Type"] = "application/json";
        }
        if (options.origin) headers.Origin = options.origin;
        const signal = AbortSignal.timeout(options.timeoutMs || 8000);
        const response = await fetch(this.base + url, {
            method, headers, signal,
            body: body === undefined ? undefined : options.raw ? body : JSON.stringify(body)
        });
        for (const raw of response.headers.getSetCookie()) {
            const pair = raw.split(";")[0];
            const index = pair.indexOf("=");
            if (index < 0) continue;
            const key = pair.slice(0, index);
            const value = pair.slice(index + 1);
            if (value) this.cookies.set(key, value);
            else this.cookies.delete(key);
        }
        const text = await response.text();
        let data;
        try { data = JSON.parse(text); } catch { data = text; }
        this.coverage.add(normalizeRoute(method, url));
        assert.match(response.headers.get("content-type") || "", /application\/json/,
            `${method} ${url} must return JSON`);
        return { status: response.status, data, headers: response.headers };
    }

    async init() {
        const response = await this.request("GET", "/api/csrf");
        assert.equal(response.status, 200);
        this.csrfToken = response.data.csrfToken;
        return this;
    }

    async login(role, username = role, password = role === "admin" ? ADMIN_PASSWORD : MANAGER_PASSWORD) {
        return this.request("POST", `/api/${role}/login`, { username, password });
    }
}

async function fixture() {
    process.env.NODE_ENV = "test";
    process.env.JWT_SECRET = "suite-only-secret".padEnd(48, "0");
    process.env.FRONTEND_URL = "http://localhost:3000";
    process.env.DB_NAME = "restaurant_test_suite";
    process.env.MOCK_GATEWAY_DELAY_MS = "40";
    const mongo = await MongoMemoryServer.create();
    process.env.MONGO_URI = mongo.getUri();
    const database = require("../../data/database");
    await database.connectToDb();
    const db = database.getDb();
    await db.collection("admins").insertOne({ username: "admin",
        password: await bcrypt.hash(ADMIN_PASSWORD, 10), tokenVersion: 0 });
    await db.collection("managers").insertOne({ username: "manager",
        password: await bcrypt.hash(MANAGER_PASSWORD, 10), tokenVersion: 0 });
    const tableIds = [];
    const qrTokens = [];
    for (let tableNumber = 1; tableNumber <= 4; tableNumber++) {
        const qrToken = crypto.randomBytes(32).toString("base64url");
        const result = await db.collection("tables").insertOne({ tableNumber,
            capacity: 4, state: "AVAILABLE", isVacant: true, qrToken });
        tableIds.push(result.insertedId);
        qrTokens.push(qrToken);
    }
    const itemId = (await db.collection("menu").insertOne({ name: "Demo meal", price: 125 })).insertedId;
    const server = require("../../app").listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    require("../../services/mockPaymentGateway").setGatewayPort(server.address().port);
    const base = `http://127.0.0.1:${server.address().port}`;
    const coverage = new Set();
    return {
        db, database, mongo, server, base, coverage, tableIds, qrTokens, itemId,
        client: () => new HttpClient(base, coverage),
        async close() {
            await new Promise((resolve) => server.close(resolve));
            await database.closeDb();
            await mongo.stop();
        }
    };
}

function expectStatus(response, status, label = "request") {
    assert.equal(response.status, status, `${label}: ${JSON.stringify(response.data)}`);
    if (status >= 400) {
        assert.equal(typeof response.data.error, "string", `${label}: error shape`);
        assert.ok(!/stack|node_modules|at .*\.js:\d+/i.test(JSON.stringify(response.data)),
            `${label}: internal details leaked`);
    }
    return response.data;
}

module.exports = { fixture, expectStatus, registeredRoutes, normalizeRoute,
    ADMIN_PASSWORD, MANAGER_PASSWORD };
