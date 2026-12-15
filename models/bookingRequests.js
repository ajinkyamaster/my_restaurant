const { ObjectId } = require("mongodb");
const { getDb } = require("../data/database");

// Cleanup for requests created before direct booking removed the approval queue.
const collection = () => getDb().collection("bookingRequests");
const findById = (id) => collection().findOne({ _id: new ObjectId(id) });

async function expireOld() {
    await collection().updateMany({ status: { $in: ["PENDING", "APPROVED"] },
        expiresAt: { $lte: new Date() } },
    { $set: { status: "EXPIRED", updatedAt: new Date() } });
}

const findStaleClaims = () => collection().find({ $or: [
    { status: "CLAIMING", expiresAt: { $lte: new Date() } },
    { status: "EXPIRED", cleanupPending: true }
] }).limit(100).toArray();

const expireClaim = (id) => collection().updateOne(
    { _id: new ObjectId(id), status: "CLAIMING", expiresAt: { $lte: new Date() } },
    { $set: { status: "EXPIRED", cleanupPending: true, updatedAt: new Date() } }
);

const completeCleanup = (id) => collection().updateOne(
    { _id: new ObjectId(id), status: "EXPIRED", cleanupPending: true },
    { $set: { cleanupPending: false, cleanupCompletedAt: new Date() } }
);

const expireAllOpen = () => collection().updateMany(
    { status: { $in: ["PENDING", "APPROVED"] } },
    { $set: { status: "EXPIRED", updatedAt: new Date() } }
);

module.exports = { findById, expireOld, findStaleClaims,
    expireClaim, completeCleanup, expireAllOpen };
