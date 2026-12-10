const { getDb } = require("../data/database");

const COLLECTION = "bookings";

const createBooking = async (bookingData) => {
    const db = getDb();
    return await db.collection(COLLECTION).insertOne({
        customerName: bookingData.customerName,
        tableNumber: bookingData.tableNumber,
        tableSessionId: bookingData.tableSessionId,
        status: "ACTIVE",
        createdAt: bookingData.bookingTime
    });
};

const getAllBookings = async () => {
    const db = getDb();
    return await db.collection(COLLECTION).find({ archivedAt: { $exists: false } })
        .sort({ createdAt: -1, _id: -1 }).toArray();
};

const closeBySessionId = async (id, status) => getDb().collection(COLLECTION).updateOne(
    { tableSessionId: id, status: "ACTIVE" },
    { $set: { status, endedAt: new Date() }, $unset: { customerName: "" } }
);

const archiveAll = async () => getDb().collection(COLLECTION).updateMany(
    { archivedAt: { $exists: false } },
    { $set: { archivedAt: new Date(), status: "CLOSED" }, $unset: { customerName: "" } }
);

module.exports = {
    createBooking,
    getAllBookings,
    closeBySessionId,
    archiveAll
};
