const jwtLib = require("../auth/jwt");
const tableSessions = require("../models/tableSessions");

/** Read the dine-in session referenced by the signed `ts` cookie. */
async function getTableSession(req) {
    const session = await getTableSessionForClosure(req);
    if (!session || session.status !== "active") return null;
    if (session.expiresAt.getTime() <= Date.now()) return null;
    return session;
}

// A signed cookie may retry the finalization of its own closed session.
async function getTableSessionForClosure(req) {
    const token = req.cookies ? req.cookies[jwtLib.COOKIES.table] : null;
    if (!token) return null;

    let payload;
    try {
        payload = jwtLib.verifyTableToken(token);
    } catch {
        return null;
    }

    const session = await tableSessions.findById(payload.sid);
    return session;
}

async function startTableSession(res, table, customerName, bookingRequestId) {
    let session;
    try {
        session = await tableSessions.create({
            tableId: table._id,
            tableNumber: table.tableNumber,
            customerName,
            ttlMs: jwtLib.TABLE_TTL_MS,
            bookingRequestId
        });
    } catch (error) {
        if (error.code !== 11000 || !bookingRequestId) throw error;
        session = await tableSessions.findByBookingRequestId(bookingRequestId);
        if (!session) throw error;
    }
    jwtLib.setTableCookie(res, jwtLib.signTableToken(session._id));
    return session;
}

/** Money is computed from server-side prices only, never from the client. */
function cartTotal(cart) {
    const total = cart.reduce((sum, line) => sum + line.totalPrice, 0);
    return Math.round(total * 100) / 100;
}

module.exports = {
    getTableSession,
    getTableSessionForClosure,
    startTableSession,
    cartTotal
};
