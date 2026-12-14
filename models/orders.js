const { ObjectId } = require("mongodb");
const { getDb } = require("../data/database");

const COLLECTION = "orders";

const createOrder = async (orderData) => {
    const db = getDb();
    const result = await db.collection(COLLECTION).insertOne(orderData);
    return { ...orderData, _id: result.insertedId };
};

const findByCheckoutId = async (checkoutId) => getDb().collection(COLLECTION).findOne({ checkoutId });

const findLatestBySessionIds = async (sessionIds) => getDb().collection(COLLECTION)
    .find({ tableSessionId: { $in: sessionIds } },
        { projection: { tableSessionId: 1, status: 1, orderedAt: 1,
            acceptedAt: 1, preparingAt: 1, readyAt: 1, servedAt: 1 } })
    .sort({ orderedAt: -1 }).toArray();

const getAllOrders = async () => {
    const db = getDb();
    return db
        .collection(COLLECTION)
        .find({ archivedAt: { $exists: false } })
        .sort({ orderedAt: -1 })
        .toArray();
};

const archiveAll = async () => getDb().collection(COLLECTION).updateMany(
    { archivedAt: { $exists: false } },
    { $set: { archivedAt: new Date(), "customer.name": "Guest" } }
);

const anonymizeSession = async (sessionId) => getDb().collection(COLLECTION).updateMany(
    { tableSessionId: sessionId }, { $set: { "customer.name": "Guest" } }
);

const countPendingForSession = async (sessionId) => getDb().collection(COLLECTION).countDocuments({
    tableSessionId: sessionId, archivedAt: { $exists: false }, "payment.status": "PENDING"
});

const countPendingForTable = async (tableNumber) => getDb().collection(COLLECTION).countDocuments({
    tableNumber, archivedAt: { $exists: false }, "payment.status": "PENDING"
});

const captureOnline = async (orderId, transactionId) => getDb().collection(COLLECTION).updateOne(
    { _id: new ObjectId(orderId), "payment.mode": "ONLINE", "payment.status": "PENDING",
        archivedAt: { $exists: false } },
    { $set: { "payment.status": "CAPTURED", "payment.provider": "MOCK",
        "payment.transactionId": transactionId, "payment.capturedAt": new Date() } }
);

/**
 * Orders belong to a table *session*, not to a table number. Keying history by
 * number leaked the previous diners' orders to whoever booked that table next.
 */
const getOrdersBySessionId = async (tableSessionId) => {
    if (!ObjectId.isValid(tableSessionId)) return [];
    const db = getDb();
    return db
        .collection(COLLECTION)
        .find({ tableSessionId: new ObjectId(tableSessionId) })
        .sort({ orderedAt: -1 })
        .toArray();
};

/** Only a PLACED order can be accepted; state transitions are explicit. */
const acceptOrder = async (orderId) => {
    const db = getDb();
    return db.collection(COLLECTION).updateOne(
        { _id: new ObjectId(orderId), status: "PLACED",
            archivedAt: { $exists: false },
            $or: [{ "payment.mode": { $ne: "ONLINE" } }, { "payment.status": "CAPTURED" }] },
        { $set: { status: "ACCEPTED", acceptedAt: new Date() } }
    );
};

const updateOrderStatus = async (orderId, fromStatus, status) => {
    const db = getDb();
    return db.collection(COLLECTION).updateOne(
        { _id: new ObjectId(orderId), status: fromStatus,
            archivedAt: { $exists: false } },
        { $set: { status, [`${status.toLowerCase()}At`]: new Date() } }
    );
};

const confirmCash = async (orderId, manager) => getDb().collection(COLLECTION).updateOne(
    { _id: new ObjectId(orderId), "payment.mode": "CASH", "payment.status": "PENDING",
        archivedAt: { $exists: false } },
    { $set: { "payment.status": "CAPTURED", "payment.capturedAt": new Date(),
        "payment.capturedBy": { id: manager.id, username: manager.username } } }
);

const voidCash = async (orderId, manager, reason) => getDb().collection(COLLECTION).updateOne(
    { _id: new ObjectId(orderId), "payment.mode": "CASH", "payment.status": "PENDING",
        archivedAt: { $exists: false } },
    { $set: { "payment.status": "VOIDED", "payment.voidedAt": new Date(),
        "payment.voidedBy": { id: manager.id, username: manager.username },
        "payment.voidReason": reason } }
);

module.exports = {
    createOrder,
    findByCheckoutId,
    findLatestBySessionIds,
    getAllOrders,
    archiveAll,
    anonymizeSession,
    acceptOrder,
    updateOrderStatus,
    getOrdersBySessionId, confirmCash, voidCash,
    countPendingForSession, countPendingForTable, captureOnline
};
