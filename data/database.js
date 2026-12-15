const { MongoClient } = require("mongodb");

let db;
let client;

const connectToDb = async () => {
    try {
        client = new MongoClient(process.env.MONGO_URI);
        await client.connect();

        db = client.db(process.env.DB_NAME);
        console.log(`Connected to MongoDB database: ${process.env.DB_NAME}`);
        await dropLegacySessionTtl();
        await migrateLegacyData();
        await ensureIndexes();
        await db.collection("serviceControl").updateOne(
            { _id: "service-day" },
            { $setOnInsert: { state: "OPEN", inFlight: 0 } },
            { upsert: true }
        );
    } catch (error) {
        console.error("MongoDB connection failed:", error.message);
        process.exit(1);
    }
};

/**
 * Indexes are created on boot so lookups are not collection scans and the
 * uniqueness constraints the application relies on actually exist.
 * A failure is logged rather than fatal: production may already contain
 * duplicates that need cleaning up first.
 */
const ensureIndexes = async () => {
    const definitions = [
        ["admins", { username: 1 }, { unique: true, name: "uniq_admin_username" }],
        ["managers", { username: 1 }, { unique: true, name: "uniq_manager_username" }],
        ["tables", { tableNumber: 1 }, { unique: true, name: "uniq_table_number" }],
        ["menu", { name: 1 }, { name: "idx_menu_name" }],
        ["orders", { tableSessionId: 1, orderedAt: -1 }, { name: "idx_orders_session" }],
        ["orders", { orderedAt: -1 }, { name: "idx_orders_orderedAt" }],
        ["orders", { archivedAt: -1, _id: -1 }, { name: "idx_orders_archive" }],
        ["orders", { checkoutId: 1 }, { unique: true, name: "uniq_order_checkout",
            partialFilterExpression: { checkoutId: { $type: "string" } } }],
        ["bookings", { tableNumber: 1, createdAt: -1 }, { name: "idx_bookings_table" }],
        ["bookings", { archivedAt: -1, _id: -1 }, { name: "idx_bookings_archive" }],
        ["bookings", { tableSessionId: 1 }, { name: "idx_bookings_session" }],
        ["bookingRequests", { tokenHash: 1 }, { unique: true, name: "uniq_booking_request_token" }],
        ["tables", { qrToken: 1 }, { unique: true, name: "uniq_table_qr_token",
            partialFilterExpression: { qrToken: { $type: "string" } } }],
        ["bookingRequests", { tableNumber: 1 }, { unique: true, name: "uniq_approved_request_table",
            partialFilterExpression: { status: { $in: ["APPROVED", "CLAIMING"] } } }],
        ["bookingRequests", { purgeAt: 1 }, { expireAfterSeconds: 0, name: "ttl_booking_request_purge" }],
        ["tableSessions", { bookingRequestId: 1 }, { unique: true, name: "uniq_table_session_request",
            partialFilterExpression: { bookingRequestId: { $type: "objectId" } } }],
        ["bookings", { bookingRequestId: 1 }, { unique: true, name: "uniq_booking_request",
            partialFilterExpression: { bookingRequestId: { $type: "objectId" } } }],
        ["refreshTokens", { tokenHash: 1 }, { unique: true, name: "uniq_refresh_hash" }],
        ["refreshTokens", { familyId: 1 }, { name: "idx_refresh_family" }],
        ["refreshTokens", { expiresAt: 1 }, { expireAfterSeconds: 0, name: "ttl_refresh_expiry" }],
        ["refreshFamilies", { currentHash: 1 }, { unique: true, name: "uniq_refresh_family_current" }],
        ["refreshFamilies", { usedHashes: 1 }, { name: "idx_refresh_family_used" }],
        ["refreshFamilies", { expiresAt: 1 }, { expireAfterSeconds: 0, name: "ttl_refresh_family_expiry" }],
        ["tableSessions", { purgeAt: 1 }, { expireAfterSeconds: 0, name: "ttl_table_session_purge" }],
        ["tableSessions", { tableId: 1, status: 1 }, { name: "idx_table_session_table" }],
        ["tableTurnovers", { tableId: 1, occupiedAt: 1 },
            { unique: true, name: "uniq_turnover_visit" }]
    ];

    for (const [collection, keys, options] of definitions) {
        try {
            await db.collection(collection).createIndex(keys, options);
        } catch (error) {
            if (options.unique) throw error;
            console.warn(`[db] Could not create index ${options.name} on ${collection}: ${error.message}`);
        }
    }
};

const dropLegacySessionTtl = async () => {
    // The old TTL removed active sessions before occupancy could be reconciled.
    let oldTtl = false;
    try {
        oldTtl = await db.collection("tableSessions").indexExists("ttl_table_session_expiry");
    } catch (error) {
        if (error.code !== 26) throw error; // Fresh database, collection not created yet.
    }
    if (oldTtl) await db.collection("tableSessions").dropIndex("ttl_table_session_expiry");
};

const migrateLegacyData = async () => {
    await db.collection("tables").updateMany({ bookingCodeHash: { $exists: true } },
        { $unset: { bookingCodeHash: "", bookingCodeExpiresAt: "" } });
    const missingQr = await db.collection("tables").find({ qrToken: { $exists: false } },
        { projection: { _id: 1 } }).toArray();
    for (const table of missingQr) {
        await db.collection("tables").updateOne({ _id: table._id, qrToken: { $exists: false } },
            { $set: { qrToken: require("node:crypto").randomBytes(32).toString("base64url") } });
    }
    await db.collection("tables").updateMany(
        { state: { $exists: false }, isVacant: true },
        { $set: { state: "AVAILABLE" } }
    );
    await db.collection("tables").updateMany(
        { state: { $exists: false }, isVacant: false },
        { $set: { state: "OCCUPIED" } }
    );
    await db.collection("tableSessions").updateMany(
        { cartVersion: { $exists: false } }, { $set: { cartVersion: 0 } }
    );
    await db.collection("tableSessions").updateMany(
        { checkoutLock: { $exists: false } }, { $set: { checkoutLock: false } }
    );
    await db.collection("tableSessions").updateMany(
        { status: { $in: ["ended", "expired"] }, purgeAt: { $exists: false } },
        { $set: { cart: [], purgeAt: new Date(Date.now() + 30 * 86400000) },
            $unset: { customerName: "" } }
    );
    await db.collection("tableSessions").updateMany(
        { status: { $in: ["ended", "expired"] }, cleanupPending: { $exists: false } },
        { $set: { cleanupPending: true } }
    );
    // Older bookings were keyed only by table number. Attach the latest one
    // to each active visit before defaulting prior visits to closed.
    const active = await db.collection("tableSessions").find({ status: "active" }).toArray();
    for (const session of active) {
        await db.collection("tables").updateOne(
            { _id: session.tableId },
            { $set: { state: "OCCUPIED", isVacant: false } }
        );
        const latest = await db.collection("bookings").find({
            tableNumber: session.tableNumber, tableSessionId: { $exists: false }
        }).sort({ createdAt: -1 }).limit(1).toArray();
        if (latest.length) await db.collection("bookings").updateOne(
            { _id: latest[0]._id },
            { $set: { tableSessionId: session._id, status: "ACTIVE" } }
        );
    }
    await db.collection("bookings").updateMany(
        { status: { $exists: false } },
        { $set: { status: "ENDED" }, $unset: { customerName: "" } }
    );
};

const getDb = () => {
    if (!db) {
        throw new Error("Database not initialized");
    }
    return db;
};

const closeDb = async () => {
    if (client) await client.close();
};

module.exports = {
    connectToDb,
    getDb,
    ensureIndexes,
    closeDb
};
