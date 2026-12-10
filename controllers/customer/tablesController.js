const bookingsModel = require("../../models/bookings");
const tablesModel = require("../../models/tables");
const lifecycle = require("../../services/tableLifecycle");
const { startTableSession } = require("../../services/tableSession");
const tableSessions = require("../../models/tableSessions");
const jwtLib = require("../../auth/jwt");
const validate = require("../../utils/validate");
const { ConflictError, ValidationError } = require("../../utils/errors");

async function apiGetTables(req, res) {
    await lifecycle.reconcileExpiredSessions();
    const tables = await tablesModel.getPublicTables();
    res.json(tables);
}

/**
 * Book a table.
 *
 * The table is claimed with one atomic conditional update, so two people
 * scanning/entering the same table number at the same moment cannot both win.
 */
async function apiBookTable(req, res) {
    const name = validate.str(req.body && req.body.name, { field: "name", min: 1, max: 60 });
    const tableNumber = validate.int(req.body && req.body.tableNumber, {
        field: "tableNumber",
        min: 1,
        max: 9999
    });
    const bookingCode = validate.str(req.body && req.body.bookingCode,
        { field: "bookingCode", min: 6, max: 6 });
    if (!/^\d{6}$/.test(bookingCode)) {
        throw new ValidationError("bookingCode must be six digits");
    }

    await lifecycle.reconcileExpiredSessions();
    const candidate = await tablesModel.getTableByNumber(tableNumber);
    if (!candidate) throw new ConflictError(`Table ${tableNumber} is not available`);

    const table = await tablesModel.claimVacantTable(
        tableNumber, lifecycle.hashBookingCode(bookingCode, String(candidate._id))
    );
    if (!table) {
        throw new ConflictError(`Table ${tableNumber} is not available`);
    }

    const bookingData = {
        customerName: name,
        tableNumber: table.tableNumber,
        bookingTime: new Date()
    };

    let session;
    try {
        session = await startTableSession(res, table, name);
        bookingData.tableSessionId = session._id;
        await bookingsModel.createBooking(bookingData);
    } catch (error) {
        if (session) await tableSessions.end(session._id).catch(() => {});
        jwtLib.clearTableCookie(res);
        await tablesModel.releaseFailedClaim(table._id, table.occupiedAt).catch(() => {});
        throw error;
    }

    res.json({ success: true, booking: {
        customerName: name, tableNumber: table.tableNumber, bookingTime: bookingData.bookingTime
    } });
}

module.exports = {
    apiGetTables,
    apiBookTable
};
