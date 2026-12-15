const express = require("express");
const router = express.Router();

const managerModel = require("../../models/manager");
const ordersModel = require("../../models/orders");
const lifecycle = require("../../services/tableLifecycle");
const bookingRequests = require("../../models/bookingRequests");
const tablesModel = require("../../models/tables");
const { resolveUser, requireRole } = require("../../middleware/auth");
const { startStaffSession, endStaffSession } = require("../../auth/staffAuth");
const validate = require("../../utils/validate");
const { AuthError, ConflictError } = require("../../utils/errors");
const { withServiceOperation } = require("../../services/dayGate");

// ─── Auth ────────────────────────────────────────────────

router.post("/login", async (req, res) => {
    const username = validate.username(req.body && req.body.username);
    const password = validate.loginPassword(req.body && req.body.password);

    const manager = await managerModel.findManagerByUsername(username);
    if (!manager) throw new AuthError("Invalid credentials");

    const valid = await managerModel.verifyPassword(manager, password);
    if (!valid) throw new AuthError("Invalid credentials");

    await startStaffSession(res, {
        id: manager._id,
        role: "manager",
        username: manager.username,
        tokenVersion: manager.tokenVersion || 0
    });

    res.json({ success: true, manager: { username: manager.username } });
});

router.get("/session", async (req, res) => {
    const user = await resolveUser(req);
    if (user && user.role === "manager") {
        return res.json({ authenticated: true, manager: { username: user.username } });
    }
    res.json({ authenticated: false });
});

router.post("/logout", async (req, res) => {
    await endStaffSession(req, res);
    res.json({ success: true });
});

// ─── Guard ───────────────────────────────────────────────
router.use(requireRole("manager"));

// ─── Orders ──────────────────────────────────────────────
router.get("/orders", async (req, res) => {
    const orders = await ordersModel.getAllOrders();
    res.json({ orders });
});

router.post("/acceptOrder", withServiceOperation(async (req, res) => {
    const orderId = validate.objectId(req.body && req.body.orderId, { field: "orderId" });

    const result = await ordersModel.acceptOrder(orderId);
    if (result.matchedCount === 0) {
        throw new ConflictError("Order not found or already accepted");
    }

    res.json({ success: true });
}));

router.post("/orders/:id/status", withServiceOperation(async (req, res) => {
    const id = validate.objectId(req.params.id);
    const nextStatus = validate.enumValue(req.body && req.body.status,
        ["PREPARING", "READY", "SERVED"], { field: "status" });
    const previous = { PREPARING: "ACCEPTED", READY: "PREPARING", SERVED: "READY" }[nextStatus];
    const result = await ordersModel.updateOrderStatus(id, previous, nextStatus);
    if (result.matchedCount !== 1) throw new ConflictError(`Order must be ${previous} first`);
    res.json({ success: true, status: nextStatus });
}));

router.post("/orders/:id/confirm-cash", withServiceOperation(async (req, res) => {
    const id = validate.objectId(req.params.id);
    const result = await ordersModel.confirmCash(id, req.user);
    if (result.matchedCount !== 1) throw new ConflictError("Cash payment is not pending");
    res.json({ success: true, status: "CAPTURED" });
}));

router.post("/orders/:id/void-cash", withServiceOperation(async (req, res) => {
    const id = validate.objectId(req.params.id);
    const reason = validate.str(req.body && req.body.reason,
        { field: "reason", min: 3, max: 200 });
    const result = await ordersModel.voidCash(id, req.user, reason);
    if (result.matchedCount !== 1) throw new ConflictError("Cash payment is not pending");
    res.json({ success: true, status: "VOIDED" });
}));

router.get("/turnover", async (req, res) => res.json(await lifecycle.getTurnoverDashboard()));

router.get("/booking-requests", async (req, res) => {
    res.json({ requests: await bookingRequests.listPending() });
});

router.post("/booking-requests/:id/approve", withServiceOperation(async (req, res) => {
    const id = validate.objectId(req.params.id);
    const request = await bookingRequests.findById(id);
    if (!request || request.status !== "PENDING" || request.expiresAt <= new Date()) {
        throw new ConflictError("Booking request is no longer pending");
    }
    const table = await tablesModel.getTableByNumber(request.tableNumber);
    if (!table || table.state !== tablesModel.STATES.AVAILABLE || !table.isVacant) {
        throw new ConflictError("Table is no longer available");
    }
    let approved;
    try {
        approved = await bookingRequests.approve(id, req.user);
    } catch (error) {
        if (error.code === 11000) throw new ConflictError("Another booking request already holds this table");
        throw error;
    }
    if (!approved) throw new ConflictError("Booking request is no longer pending");
    res.json({ success: true, request: approved });
}));

router.post("/booking-requests/:id/reject", withServiceOperation(async (req, res) => {
    const id = validate.objectId(req.params.id);
    const result = await bookingRequests.reject(id, req.user);
    if (result.matchedCount !== 1) throw new ConflictError("Booking request is no longer pending");
    res.json({ success: true });
}));

router.post("/tables/:id/booking-code", withServiceOperation(async (req, res) => {
    const id = validate.objectId(req.params.id);
    res.json(await lifecycle.issueBookingCode(id));
}));

router.post("/tables/:id/ready", withServiceOperation(async (req, res) => {
    const id = validate.objectId(req.params.id);
    res.json(await lifecycle.markTableReady(id));
}));

module.exports = router;
