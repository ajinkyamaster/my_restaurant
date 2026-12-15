const { ObjectId } = require("mongodb");
const { getDb } = require("../data/database");

const collection = () => getDb().collection("bookingRequests");
const REQUEST_TTL_MS = 5 * 60 * 1000;

async function create(name, tableNumber, tokenHash) {
    const now = new Date();
    const request = { name, tableNumber, tokenHash, status: "PENDING", createdAt: now,
        expiresAt: new Date(now.getTime() + REQUEST_TTL_MS),
        purgeAt: new Date(now.getTime() + 24 * 60 * 60 * 1000) };
    const result = await collection().insertOne(request);
    return { ...request, _id: result.insertedId };
}

const findByToken = (tokenHash) => collection().findOne({ tokenHash });
const findById = (id) => collection().findOne({ _id: new ObjectId(id) });

async function expireOld() {
    await collection().updateMany({ status: { $in: ["PENDING", "APPROVED"] },
        expiresAt: { $lte: new Date() } },
    { $set: { status: "EXPIRED", updatedAt: new Date() } });
}

async function listPending() {
    await expireOld();
    return collection().find({ status: "PENDING", expiresAt: { $gt: new Date() } },
        { projection: { tokenHash: 0 } }).sort({ createdAt: 1 }).limit(100).toArray();
}

async function approve(id, manager) {
    await expireOld();
    return collection().findOneAndUpdate(
        { _id: new ObjectId(id), status: "PENDING", expiresAt: { $gt: new Date() } },
        { $set: { status: "APPROVED", approvedAt: new Date(),
            approvedBy: { id: manager.id, username: manager.username },
            expiresAt: new Date(Date.now() + REQUEST_TTL_MS) } },
        { returnDocument: "after", projection: { tokenHash: 0 } }
    );
}

const reject = (id, manager) => collection().updateOne(
    { _id: new ObjectId(id), status: { $in: ["PENDING", "APPROVED"] } },
    { $set: { status: "REJECTED", rejectedAt: new Date(),
        rejectedBy: { id: manager.id, username: manager.username } } }
);

const cancelByToken = (tokenHash) => collection().updateOne(
    { tokenHash, status: { $in: ["PENDING", "APPROVED"] } },
    { $set: { status: "CANCELLED", cancelledAt: new Date() } }
);

const beginClaim = (id) => collection().findOneAndUpdate(
    { _id: new ObjectId(id), status: "APPROVED", expiresAt: { $gt: new Date() } },
    { $set: { status: "CLAIMING", claimStartedAt: new Date(),
        expiresAt: new Date(Date.now() + 10 * 60 * 1000) } },
    { returnDocument: "after" }
);

const complete = (id, sessionId) => collection().updateOne(
    { _id: new ObjectId(id), status: "CLAIMING" },
    { $set: { status: "COMPLETED", tableSessionId: sessionId, completedAt: new Date() } }
);

const failClaim = (id) => collection().updateOne(
    { _id: new ObjectId(id), status: "CLAIMING" },
    { $set: { status: "REJECTED", rejectedAt: new Date() } }
);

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

module.exports = { create, findByToken, findById, listPending, approve, reject,
    cancelByToken, beginClaim, complete, failClaim, expireOld, findStaleClaims,
    expireClaim, completeCleanup, expireAllOpen };
