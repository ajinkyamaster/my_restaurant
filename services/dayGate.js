const { getDb } = require("../data/database");
const { ConflictError } = require("../utils/errors");

const COLLECTION = "serviceControl";
const ID = "service-day";

async function beginOperation() {
    const result = await getDb().collection(COLLECTION).findOneAndUpdate(
        { _id: ID, state: "OPEN" },
        { $inc: { inFlight: 1 } },
        { returnDocument: "after" }
    );
    if (!result) throw new ConflictError("Service day is closing. Try again shortly.");
}

async function endOperation() {
    await getDb().collection(COLLECTION).updateOne(
        { _id: ID, inFlight: { $gt: 0 } }, { $inc: { inFlight: -1 } }
    );
}

function withServiceOperation(handler) {
    return async (req, res) => {
        await beginOperation();
        try {
            return await handler(req, res);
        } finally {
            await endOperation();
        }
    };
}

async function beginClose() {
    const result = await getDb().collection(COLLECTION).findOneAndUpdate(
        { _id: ID, state: "OPEN" },
        { $set: { state: "CLOSING", closeStartedAt: new Date() } },
        { returnDocument: "after" }
    );
    if (!result) throw new ConflictError("Service day is already closing");
}

async function waitForOperations(timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (true) {
        const control = await getDb().collection(COLLECTION).findOne({ _id: ID });
        if (control.inFlight === 0) return;
        if (Date.now() >= deadline) {
            throw new ConflictError("Wait for in-progress operations before closing the day");
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
}

async function endClose(completed) {
    await getDb().collection(COLLECTION).updateOne(
        { _id: ID, state: "CLOSING" },
        { $set: { state: "OPEN", ...(completed ? { lastClosedAt: new Date() } : {}) },
            $unset: { closeStartedAt: "" } }
    );
}

module.exports = { beginOperation, endOperation, withServiceOperation,
    beginClose, waitForOperations, endClose };
