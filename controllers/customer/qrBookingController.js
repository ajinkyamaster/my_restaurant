const bookings = require("../../models/bookings");
const tables = require("../../models/tables");
const sessions = require("../../models/tableSessions");
const lifecycle = require("../../services/tableLifecycle");
const { getTableSession, startTableSession } = require("../../services/tableSession");
const jwt = require("../../auth/jwt");
const validate = require("../../utils/validate");
const { ConflictError, NotFoundError, ValidationError } = require("../../utils/errors");

function qrToken(req) {
    const token = req.params.token;
    if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
        throw new ValidationError("Invalid table QR link");
    }
    return token;
}

async function getQrTable(req, res) {
    const token = qrToken(req);
    await lifecycle.reconcileExpiredSessions();
    const table = await tables.getTableByQrToken(token);
    if (!table) throw new NotFoundError("Table QR link not found");
    res.json({ tableNumber: table.tableNumber, capacity: table.capacity,
        state: table.state, isVacant: table.isVacant });
}

async function bookQrTable(req, res) {
    const token = qrToken(req);
    const name = validate.str(req.body?.name, { field: "name", min: 1, max: 60 });
    if (await getTableSession(req)) throw new ConflictError("End your current visit before booking another table");
    await lifecycle.reconcileExpiredSessions();
    const table = await tables.claimVacantByQrToken(token);
    if (!table) {
        if (!(await tables.getTableByQrToken(token))) throw new NotFoundError("Table QR link not found");
        throw new ConflictError("Table is not available");
    }

    let session;
    const bookingTime = new Date();
    try {
        session = await startTableSession(res, table, name);
        await bookings.createBooking({ customerName: name, tableNumber: table.tableNumber,
            bookingTime, tableSessionId: session._id });
    } catch (error) {
        if (session) await sessions.end(session._id).catch(() => {});
        jwt.clearTableCookie(res);
        await tables.releaseFailedClaim(table._id, table.occupiedAt).catch(() => {});
        throw error;
    }
    res.json({ success: true, booking: { customerName: name,
        tableNumber: table.tableNumber, bookingTime } });
}

module.exports = { getQrTable, bookQrTable };
