#!/usr/bin/env node
if (process.env.NODE_ENV !== "production") require("dotenv").config();

const db = require("../data/database");
const admins = require("../models/admin");
const validate = require("../utils/validate");

async function main() {
    const username = validate.username(process.env.BOOTSTRAP_ADMIN_USERNAME);
    const password = validate.password(process.env.BOOTSTRAP_ADMIN_PASSWORD);
    if (!process.env.MONGO_URI || !process.env.DB_NAME) {
        throw new Error("MONGO_URI and DB_NAME are required");
    }
    await db.connectToDb();
    try {
        const count = await db.getDb().collection("admins").countDocuments({}, { limit: 1 });
        if (count > 0) throw new Error("An admin already exists; bootstrap is disabled");
        await admins.createAdmin({ username, password });
        console.log(`Created initial admin: ${username}`);
    } finally {
        await db.closeDb();
    }
}

main().catch((error) => {
    console.error(`Bootstrap failed: ${error.message}`);
    process.exitCode = 1;
});
