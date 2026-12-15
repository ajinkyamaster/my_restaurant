const bookingsModel = require("../../models/bookings");
const tablesModel = require("../../models/tables");
const lifecycle = require("../../services/tableLifecycle");
const { getTableSession, startTableSession } = require("../../services/tableSession");
const tableSessions = require("../../models/tableSessions");
const jwtLib = require("../../auth/jwt");
const validate = require("../../utils/validate");
const { ConflictError } = require("../../utils/errors");

/**
 * Manual fallback for a guest already directed to a table by staff.
 * The conditional update shares the table state with QR booking, so only
 * one of two concurrent claims can win.
 */
async function apiBookTable(req, res) {
    const name = validate.str(req.body && req.body.name, { field: "name", min: 1, max: 60 });
    const tableNumber = validate.int(req.body && req.body.tableNumber, {
        field: "tableNumber",
        min: 1,
        max: 9999
    });
    if (await getTableSession(req)) {
        throw new ConflictError("End your current visit before booking another table");
    }

    await lifecycle.reconcileExpiredSessions();
    const table = await tablesModel.claimVacantByNumber(tableNumber);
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
    apiBookTable
};
