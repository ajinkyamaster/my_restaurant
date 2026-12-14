#!/usr/bin/env node
require("dotenv").config();

// Recovery is deliberately offline: resetting the persisted in-flight count
// while an API instance is handling requests would break the close barrier.
if (process.env.RECOVERY_CONFIRM_OFFLINE !== "1") {
    console.error("Stop every API instance, then run with RECOVERY_CONFIRM_OFFLINE=1");
    process.exit(1);
}

const database = require("../data/database");
const serviceDay = require("../services/serviceDay");

(async () => {
    try {
        await database.connectToDb();
        console.log(await serviceDay.recoverOffline());
    } catch (error) {
        console.error(`Recovery failed: ${error.message}`);
        process.exitCode = 1;
    } finally {
        await database.closeDb();
    }
})();
