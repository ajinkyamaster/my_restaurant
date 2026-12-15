const { ObjectId } = require("mongodb");
const crypto = require("crypto");
const { getDb } = require("../data/database");

const COLLECTION = "tableSessions";

/**
 * Dine-in table sessions replace `req.session.table`.
 *
 * The cart lives in MongoDB instead of memory/session storage so that:
 *  - the customer only carries a signed, short-lived `ts` cookie;
 *  - an end-of-day reset can invalidate every open table at once;
 *  - checkout can be claimed atomically.
 */
const create = async ({ tableId, tableNumber, customerName, ttlMs, bookingRequestId }) => {
    const db = getDb();
    const now = new Date();
    const doc = {
        tableId: new ObjectId(tableId),
        tableNumber,
        customerName,
        cart: [],
        cartVersion: 0,
        status: "active",
        checkoutLock: false,
        createdAt: now,
        updatedAt: now,
        expiresAt: new Date(now.getTime() + ttlMs)
    };
    if (bookingRequestId) doc.bookingRequestId = new ObjectId(bookingRequestId);
    const result = await db.collection(COLLECTION).insertOne(doc);
    return { ...doc, _id: result.insertedId };
};

const findByBookingRequestId = (id) => getDb().collection(COLLECTION).findOne({
    bookingRequestId: new ObjectId(id)
});

const findById = async (id) => {
    if (typeof id !== "string" || !ObjectId.isValid(id)) return null;
    const db = getDb();
    return db.collection(COLLECTION).findOne({ _id: new ObjectId(id) });
};

const setCart = async (id, cart, expectedVersion) => {
    const db = getDb();
    return db.collection(COLLECTION).findOneAndUpdate(
        { _id: new ObjectId(id), status: "active", checkoutLock: false,
            expiresAt: { $gt: new Date() },
            cartVersion: expectedVersion },
        { $set: { cart, updatedAt: new Date() }, $inc: { cartVersion: 1 } },
        { returnDocument: "after" }
    );
};

/**
 * Atomically take ownership of a checkout. Only one request can succeed, which
 * makes order placement safe against double clicks and retries.
 */
const claimForCheckout = async (id) => {
    const db = getDb();
    return db.collection(COLLECTION).findOneAndUpdate(
        {
            _id: new ObjectId(id),
            status: "active",
            expiresAt: { $gt: new Date() },
            checkoutLock: { $ne: true },
            "cart.0": { $exists: true }
        },
        { $set: { checkoutLock: true, checkoutStartedAt: new Date(),
            checkoutId: crypto.randomUUID() } },
        { returnDocument: "after" }
    );
};

const releaseCheckout = async (id) => {
    const db = getDb();
    return db.collection(COLLECTION).updateOne(
        { _id: new ObjectId(id) },
        { $set: { checkoutLock: false, updatedAt: new Date() },
            $unset: { checkoutId: "", checkoutStartedAt: "" } }
    );
};

const releaseStaleCheckout = async (id, checkoutId) => getDb().collection(COLLECTION).updateOne(
    { _id: new ObjectId(id), checkoutId, checkoutLock: true },
    { $set: { checkoutLock: false, updatedAt: new Date() },
        $unset: { checkoutId: "", checkoutStartedAt: "" } }
);

const completeCheckout = async (id, checkoutId) => {
    const db = getDb();
    return db.collection(COLLECTION).updateOne(
        { _id: new ObjectId(id), checkoutId, checkoutLock: true },
        {
            $set: {
                cart: [],
                checkoutLock: false,
                lastCheckoutAt: new Date(),
                lastCheckoutId: checkoutId,
                updatedAt: new Date()
            },
            $unset: { checkoutId: "", checkoutStartedAt: "" },
            $inc: { cartVersion: 1 }
        }
    );
};

const end = async (id, expectedVersion) => {
    const db = getDb();
    const filter = { _id: new ObjectId(id), status: "active", checkoutLock: false };
    if (expectedVersion !== undefined) filter.cartVersion = expectedVersion;
    return db.collection(COLLECTION).updateOne(
        filter,
        { $set: { status: "ended", cart: [], endedAt: new Date(), updatedAt: new Date(),
            purgeAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000), cleanupPending: true },
            $unset: { customerName: "" } }
    );
};

/** Used to avoid vacating a table that another party already re-booked. */
const countActiveForTable = async (tableId, excludeId) => {
    const db = getDb();
    const filter = { tableId: new ObjectId(tableId), status: "active" };
    if (excludeId) filter._id = { $ne: new ObjectId(excludeId) };
    return db.collection(COLLECTION).countDocuments(filter);
};

const expire = async (id, expectedVersion) => getDb().collection(COLLECTION).findOneAndUpdate(
    { _id: new ObjectId(id), status: "active", checkoutLock: false,
        expiresAt: { $lte: new Date() }, cartVersion: expectedVersion },
    { $set: { status: "expired", cart: [], endedAt: new Date(),
        purgeAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000), cleanupPending: true },
        $unset: { customerName: "" } },
    { returnDocument: "before" }
);

const findExpired = async () => getDb().collection(COLLECTION).find({
    status: "active", expiresAt: { $lte: new Date() }
}).limit(100).toArray();

const findStaleCheckouts = async (cutoff) => getDb().collection(COLLECTION).find({
    status: "active", checkoutLock: true,
    $or: [{ checkoutStartedAt: { $lte: cutoff } }, { checkoutStartedAt: { $exists: false } }]
}).limit(100).toArray();

const findPendingCleanup = async () => getDb().collection(COLLECTION).find({
    cleanupPending: true, status: { $in: ["ended", "expired"] }
}).limit(100).toArray();

const completeCleanup = async (id) => getDb().collection(COLLECTION).updateOne(
    { _id: new ObjectId(id), cleanupPending: true },
    { $set: { cleanupPending: false, cleanupCompletedAt: new Date() } }
);

const completeAllCleanup = async () => getDb().collection(COLLECTION).updateMany(
    { cleanupPending: true, status: { $in: ["ended", "expired"] } },
    { $set: { cleanupPending: false, cleanupCompletedAt: new Date() } }
);

const closeAllActive = async () => getDb().collection(COLLECTION).updateMany(
    { status: "active", checkoutLock: false },
    { $set: { status: "ended", cart: [], endedAt: new Date(),
        purgeAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000), cleanupPending: true },
        $unset: { customerName: "" } }
);

module.exports = {
    create,
    findByBookingRequestId,
    findById,
    setCart,
    claimForCheckout,
    releaseCheckout,
    releaseStaleCheckout,
    completeCheckout,
    end,
    countActiveForTable,
    expire,
    findExpired,
    findStaleCheckouts,
    findPendingCleanup,
    completeCleanup,
    completeAllCleanup,
    closeAllActive
};
