const { ObjectId } = require("mongodb");
const crypto = require("node:crypto");
const { getDb } = require("../data/database");

const COLLECTION = "tables";
const STATES = Object.freeze({ AVAILABLE: "AVAILABLE", OCCUPIED: "OCCUPIED", CLEANING: "CLEANING" });

const addTable = async ({ tableNumber, capacity }) => getDb().collection(COLLECTION).insertOne({
    tableNumber, capacity, qrToken: crypto.randomBytes(32).toString("base64url"),
    state: STATES.AVAILABLE, isVacant: true, createdAt: new Date()
});

const getAllTables = async () => getDb().collection(COLLECTION).find({}, {
    projection: { bookingCodeHash: 0 }
}).sort({ tableNumber: 1 }).toArray();

const getTableById = async (id) => getDb().collection(COLLECTION).findOne({ _id: new ObjectId(id) });
const getTableByNumber = async (number) => getDb().collection(COLLECTION).findOne({ tableNumber: number });
const getTableByQrToken = async (token) => getDb().collection(COLLECTION).findOne({ qrToken: token });

const claimVacantByNumber = async (number) => getDb().collection(COLLECTION).findOneAndUpdate(
    { tableNumber: number, state: STATES.AVAILABLE, isVacant: true },
    { $set: { state: STATES.OCCUPIED, isVacant: false, occupiedAt: new Date() },
        $unset: { bookingCodeHash: "", bookingCodeExpiresAt: "", cleaningStartedAt: "" } },
    { returnDocument: "after" }
);

const claimVacantByQrToken = async (token) => getDb().collection(COLLECTION).findOneAndUpdate(
    { qrToken: token, state: STATES.AVAILABLE, isVacant: true },
    { $set: { state: STATES.OCCUPIED, isVacant: false, occupiedAt: new Date() },
        $unset: { bookingCodeHash: "", bookingCodeExpiresAt: "", cleaningStartedAt: "" } },
    { returnDocument: "after" }
);

/** Only booking failure compensation may return directly to AVAILABLE. */
const releaseFailedClaim = async (id, occupiedAt) => getDb().collection(COLLECTION).updateOne(
    { _id: new ObjectId(id), state: STATES.OCCUPIED, occupiedAt },
    { $set: { state: STATES.AVAILABLE, isVacant: true },
        $unset: { occupiedAt: "", bookingRequestId: "" } }
);

const releaseUnclaimedRequest = async (requestId) => getDb().collection(COLLECTION).updateOne(
    { bookingRequestId: new ObjectId(requestId), state: { $in: [STATES.OCCUPIED, STATES.CLEANING] } },
    { $set: { state: STATES.AVAILABLE, isVacant: true },
        $unset: { occupiedAt: "", cleaningStartedAt: "", bookingRequestId: "" } }
);

const startCleaning = async (id) => getDb().collection(COLLECTION).findOneAndUpdate(
    { _id: new ObjectId(id), state: STATES.OCCUPIED },
    { $set: { state: STATES.CLEANING, isVacant: false, cleaningStartedAt: new Date() } },
    { returnDocument: "after" }
);

const markReady = async (id) => getDb().collection(COLLECTION).findOneAndUpdate(
    { _id: new ObjectId(id), state: STATES.CLEANING },
    {
        $set: { state: STATES.AVAILABLE, isVacant: true, readyAt: new Date() },
        $unset: { occupiedAt: "", cleaningStartedAt: "", bookingRequestId: "" }
    },
    { returnDocument: "before" }
);

/** Generic edits cannot change occupancy. The conditional prevents a booking race. */
const updateTable = async (id, tableNumber, capacity) => {
    const current = await getTableById(id);
    if (!current) return { matchedCount: 0 };
    const set = { tableNumber, capacity };
    if (current.tableNumber !== tableNumber) {
        set.qrToken = crypto.randomBytes(32).toString("base64url");
    }
    return getDb().collection(COLLECTION).updateOne(
        { _id: new ObjectId(id), tableNumber: current.tableNumber,
            state: STATES.AVAILABLE, isVacant: true },
        { $set: set, $unset: { bookingCodeHash: "", bookingCodeExpiresAt: "" } }
    );
};

const deleteTable = async (id) => getDb().collection(COLLECTION).deleteOne({
    _id: new ObjectId(id), state: STATES.AVAILABLE, isVacant: true
});

const startCleaningAllOccupied = async () => getDb().collection(COLLECTION).updateMany(
    { state: STATES.OCCUPIED },
    { $set: { state: STATES.CLEANING, isVacant: false, cleaningStartedAt: new Date() } }
);

const invalidateBookingCodes = async () => getDb().collection(COLLECTION).updateMany(
    { bookingCodeHash: { $exists: true } },
    { $unset: { bookingCodeHash: "", bookingCodeExpiresAt: "" } }
);

module.exports = {
    STATES, addTable, getAllTables, getTableById, getTableByNumber,
    getTableByQrToken, claimVacantByQrToken, claimVacantByNumber,
    releaseFailedClaim,
    releaseUnclaimedRequest, startCleaning, markReady,
    updateTable, deleteTable, startCleaningAllOccupied, invalidateBookingCodes
};
