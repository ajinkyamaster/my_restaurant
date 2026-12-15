const { getDb } = require("../data/database");
const { ConflictError } = require("../utils/errors");
const dayGate = require("./dayGate");
const sessions = require("../models/tableSessions");
const bookings = require("../models/bookings");
const orders = require("../models/orders");
const tables = require("../models/tables");
const bookingRequests = require("../models/bookingRequests");

async function assertReadyToArchive() {
    const pending = await getDb().collection("tableSessions").countDocuments({
        status: "active", checkoutLock: true
    });
    if (pending) throw new ConflictError("Wait for in-progress checkouts before closing the day");
    const claiming = await getDb().collection("bookingRequests").countDocuments({ status: "CLAIMING" });
    if (claiming) throw new ConflictError("Wait for in-progress booking completions before closing the day");
    const unpaid = await getDb().collection("orders").countDocuments({
        archivedAt: { $exists: false }, "payment.status": "PENDING"
    });
    if (unpaid) throw new ConflictError("Settle pending payments before closing the day");
}

// Every write is idempotent so the offline recovery command can finish a
// partially archived day after a process or database failure.
async function archiveDay() {
    await bookingRequests.expireAllOpen();
    await sessions.closeAllActive();
    await bookings.archiveAll();
    await orders.archiveAll();
    await tables.startCleaningAllOccupied();
    await tables.invalidateBookingCodes();
    await sessions.completeAllCleanup();
}

async function closeDay() {
    await dayGate.beginClose();
    let completed = false;
    try {
        await dayGate.waitForOperations();
        await assertReadyToArchive();
        await dayGate.beginArchive();
        await archiveDay();
        completed = true;
    } finally {
        // An archive failure leaves the gate closed until offline recovery.
        await dayGate.endClose(completed);
    }
}

async function recoverOffline() {
    const control = await dayGate.getControl();
    if (!control) throw new Error("Service control is missing");
    await dayGate.clearStaleOperationsOffline();
    if (control.state === "OPEN") return "Cleared stale operation count";
    if (control.state !== "CLOSING") throw new Error("Unknown service state");
    if (control.closePhase === "WAITING") {
        await dayGate.endClose(false);
        return "Reopened a day close that had not started archiving";
    }
    if (control.closePhase !== "ARCHIVING") {
        throw new Error("Unknown close phase; inspect the database before recovery");
    }
    await assertReadyToArchive();
    await archiveDay();
    await dayGate.endClose(true);
    return "Finished interrupted day archive";
}

module.exports = { closeDay, recoverOffline };
