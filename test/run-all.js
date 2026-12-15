#!/usr/bin/env node
const { spawnSync } = require("node:child_process");
const path = require("node:path");

const suites = [
    ["smoke", ["--test", "suite/smoke.test.js"]],
    ["API contract", ["--test", "suite/contract.test.js"]],
    ["booking approval", ["--test", "suite/bookingApproval.test.js"]],
    ["failure handling", ["--test", "suite/failure.test.js"]],
    ["demo stress", ["--test", "suite/stress.test.js"]],
    ["security regression", ["security.e2e.js"]],
    ["turnover regression", ["turnover.e2e.js"]]
];

for (const [name, args] of suites) {
    process.stdout.write(`\n=== ${name} ===\n`);
    const result = spawnSync(process.execPath,
        args.map((arg) => arg.startsWith("-") ? arg : path.join(__dirname, arg)),
        { stdio: "inherit", env: process.env });
    if (result.error) {
        console.error(result.error);
        process.exit(1);
    }
    if (result.status !== 0) process.exit(result.status || 1);
}

console.log("\nAll backend suites passed.");
