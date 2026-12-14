const { getTableSessionForClosure } = require("../../services/tableSession");
const { finishSession } = require("../../services/tableLifecycle");
const jwtLib = require("../../auth/jwt");

async function apiEndSession(req, res) {
    const session = await getTableSessionForClosure(req);
    if (!session) {
        return res.json({ success: true, message: "No active session" });
    }

    await finishSession(session, "ended");
    jwtLib.clearTableCookie(res);

    res.json({ success: true });
}

module.exports = {
    apiEndSession
};
