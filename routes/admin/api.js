const express = require("express");
const router = express.Router();
const bcrypt = require("bcryptjs");

const adminModel = require("../../models/admin");
const menuModel = require("../../models/menu");
const tablesModel = require("../../models/tables");
const bookingsModel = require("../../models/bookings");
const ordersModel = require("../../models/orders");
const managerModel = require("../../models/manager");
const tableSessions = require("../../models/tableSessions");
const lifecycle = require("../../services/tableLifecycle");
const { getDb } = require("../../data/database");

const { resolveUser, requireRole } = require("../../middleware/auth");
const { startStaffSession, endStaffSession } = require("../../auth/staffAuth");
const validate = require("../../utils/validate");
const { AuthError, NotFoundError, ConflictError } = require("../../utils/errors");
const dayGate = require("../../services/dayGate");

// ─── Auth ────────────────────────────────────────────────

router.post("/login", async (req, res) => {
  const username = validate.username(req.body && req.body.username);
  const password = validate.loginPassword(req.body && req.body.password);

  const admin = await adminModel.findAdminByUsername(username);
  if (!admin) throw new AuthError("Invalid credentials");

  const valid = await bcrypt.compare(password, admin.password);
  if (!valid) throw new AuthError("Invalid credentials");

  await startStaffSession(res, {
    id: admin._id,
    role: "admin",
    username: admin.username,
    tokenVersion: admin.tokenVersion || 0
  });

  res.json({ success: true, admin: { username: admin.username } });
});

router.get("/session", async (req, res) => {
  const user = await resolveUser(req);
  if (user && user.role === "admin") {
    return res.json({ authenticated: true, admin: { id: user.id, username: user.username } });
  }
  res.json({ authenticated: false });
});

router.post("/logout", async (req, res) => {
  await endStaffSession(req, res);
  res.json({ success: true });
});

// ─── Guard middleware for everything below ───────────────
router.use(requireRole("admin"));

// ─── Dashboard ───────────────────────────────────────────
router.get("/dashboard", async (req, res) => {
  await lifecycle.reconcileExpiredSessions();
  const [tables, menuItems, bookings, orders, managers] = await Promise.all([
    tablesModel.getAllTables(),
    menuModel.getAllMenuItems(),
    bookingsModel.getAllBookings(),
    ordersModel.getAllOrders(),
    managerModel.getAllManagers()
  ]);

  const occupiedTables = tables.filter((t) => t.state === tablesModel.STATES.OCCUPIED).length;
  const cleaningTables = tables.filter((t) => t.state === tablesModel.STATES.CLEANING).length;

  // Orders store `grandTotal`. Reading a non-existent `totalAmount` reported ₹0.
  const totalRevenue = orders.filter((o) => o.payment?.status === "CAPTURED")
    .reduce((sum, order) => sum + (Number(order.grandTotal) || 0), 0);
  const simulatedSales = orders.filter((o) => o.payment?.mode === "SIMULATED")
    .reduce((sum, order) => sum + (Number(order.grandTotal) || 0), 0);
  const pendingCash = orders.filter((o) => o.payment?.mode === "CASH" && o.payment?.status === "PENDING")
    .reduce((sum, order) => sum + (Number(order.grandTotal) || 0), 0);

  res.json({
    admin: { id: req.user.id, username: req.user.username },
    stats: {
      totalTables: tables.length,
      occupiedTables,
      cleaningTables,
      totalMenuItems: menuItems.length,
      totalBookings: bookings.length,
      totalOrders: orders.length,
      totalManagers: managers.length,
      totalRevenue: Math.round(totalRevenue * 100) / 100,
      pendingCash: Math.round(pendingCash * 100) / 100,
      simulatedSales: Math.round(simulatedSales * 100) / 100
    }
  });
});

// ─── Menu ────────────────────────────────────────────────
router.get("/menu", async (req, res) => {
  const menuItems = await menuModel.getAllMenuItems();
  res.json({ menuItems });
});

router.post("/menu", async (req, res) => {
  const name = validate.str(req.body && req.body.name, { field: "name", min: 1, max: 80 });
  const price = validate.money(req.body && req.body.price, { field: "price", min: 0.01 });

  await menuModel.addMenuItem(name, price);
  res.json({ success: true });
});

router.post("/menu/update", async (req, res) => {
  const id = validate.objectId(req.body && req.body.id);
  const name = validate.str(req.body && req.body.name, { field: "name", min: 1, max: 80 });
  const price = validate.money(req.body && req.body.price, { field: "price", min: 0.01 });

  const result = await menuModel.updateMenuItem(id, name, price);
  if (result.matchedCount === 0) throw new NotFoundError("Menu item not found");

  res.json({ success: true });
});

router.post("/menu/delete", async (req, res) => {
  const id = validate.objectId(req.body && req.body.id);

  const result = await menuModel.deleteMenuItem(id);
  if (result.deletedCount === 0) throw new NotFoundError("Menu item not found");

  res.json({ success: true });
});

// ─── Tables ──────────────────────────────────────────────
router.get("/tables", async (req, res) => {
  await lifecycle.reconcileExpiredSessions();
  const tables = await tablesModel.getAllTables();
  res.json({ tables });
});

router.post("/tables", async (req, res) => {
  const tableNumber = validate.int(req.body && req.body.tableNumber, {
    field: "tableNumber",
    min: 1,
    max: 9999
  });
  const capacity = validate.int(req.body && req.body.capacity, {
    field: "capacity",
    min: 1,
    max: 100
  });

  const existing = await tablesModel.getAllTables();
  if (existing.some((t) => t.tableNumber === tableNumber)) {
    throw new ConflictError(`Table ${tableNumber} already exists`);
  }

  await tablesModel.addTable({ tableNumber, capacity });
  res.json({ success: true });
});

router.post("/tables/update", async (req, res) => {
  const id = validate.objectId(req.body && req.body.id);
  const tableNumber = validate.int(req.body && req.body.tableNumber, {
    field: "tableNumber",
    min: 1,
    max: 9999
  });
  const capacity = validate.int(req.body && req.body.capacity, {
    field: "capacity",
    min: 1,
    max: 100
  });
  if (req.body && req.body.isVacant !== undefined &&
      !validate.boolean(req.body.isVacant, { field: "isVacant" })) {
    throw new ConflictError("Use the cleaning workflow to change availability");
  }
  const result = await tablesModel.updateTable(id, tableNumber, capacity);
  if (result.matchedCount === 0) throw new ConflictError("Table is occupied, cleaning, or missing");

  res.json({ success: true });
});

router.post("/tables/delete", async (req, res) => {
  const id = validate.objectId(req.body && req.body.id);

  const result = await tablesModel.deleteTable(id);
  if (result.deletedCount === 0) throw new ConflictError("Table is occupied, cleaning, or missing");

  res.json({ success: true });
});

// ─── Bookings ────────────────────────────────────────────
router.get("/bookings", async (req, res) => {
  await lifecycle.reconcileExpiredSessions();
  const bookings = await bookingsModel.getAllBookings();

  const bookingsWithStatus = bookings.map((booking) => ({
    ...booking,
    status: booking.status === "ACTIVE" ? "Booking Active" :
      booking.status === "EXPIRED" ? "Booking Expired" : "Booking Ended"
  }));

  res.json({ bookings: bookingsWithStatus });
});

router.get("/turnover", async (req, res) => res.json(await lifecycle.getTurnoverDashboard()));

router.get("/archive", async (req, res) => {
  const limit = req.query.limit === undefined ? 50 : validate.int(req.query.limit,
    { field: "limit", min: 1, max: 100 });
  const offset = req.query.offset === undefined ? 0 : validate.int(req.query.offset,
    { field: "offset", min: 0, max: 100000 });
  const [orders, bookings] = await Promise.all([
    getDb().collection("orders").find({ archivedAt: { $exists: true } })
      .sort({ archivedAt: -1, _id: -1 }).skip(offset).limit(limit).toArray(),
    getDb().collection("bookings").find({ archivedAt: { $exists: true } })
      .sort({ archivedAt: -1, _id: -1 }).skip(offset).limit(limit).toArray()
  ]);
  res.json({ orders, bookings, limit, offset });
});

router.post("/tables/:id/booking-code", dayGate.withServiceOperation(async (req, res) => {
  const id = validate.objectId(req.params.id);
  res.json(await lifecycle.issueBookingCode(id));
}));

router.post("/tables/:id/ready", dayGate.withServiceOperation(async (req, res) => {
  const id = validate.objectId(req.params.id);
  res.json(await lifecycle.markTableReady(id));
}));

// ─── Managers ────────────────────────────────────────────
router.get("/managers", async (req, res) => {
  const managers = await managerModel.getAllManagers();
  res.json({ managers });
});

router.post("/managers/create", async (req, res) => {
  const username = validate.username(req.body && req.body.username);
  const password = validate.password(req.body && req.body.password);

  const existing = await managerModel.findManagerByUsername(username);
  if (existing) throw new ConflictError("Manager already exists");

  await managerModel.createManager(username, password);
  res.json({ success: true });
});

router.post("/managers/vacate", async (req, res) => {
  const username = validate.username(req.body && req.body.username);

  const manager = await managerModel.findManagerByUsername(username);
  if (!manager) throw new NotFoundError("Manager not found");

  // Deleting the record revokes their tokens: the auth middleware re-loads the
  // manager by id on every request and fails closed.
  await managerModel.vacateManager(username);
  res.json({ success: true });
});

router.post("/admins/create", async (req, res) => {
  const username = validate.username(req.body && req.body.username);
  const password = validate.password(req.body && req.body.password);

  const existing = await adminModel.findAdminByUsername(username);
  if (existing) throw new ConflictError("Admin already exists");

  await adminModel.createAdmin({ username, password });
  res.json({ success: true });
});

// ─── Reset ───────────────────────────────────────────────
router.post("/reset", async (req, res) => {
  await dayGate.beginClose();
  let completed = false;
  try {
    await dayGate.waitForOperations();
    const pending = await getDb().collection("tableSessions").countDocuments({
      status: "active", checkoutLock: true
    });
    if (pending) throw new ConflictError("Wait for in-progress checkouts before closing the day");
    const unpaid = await getDb().collection("orders").countDocuments({
      archivedAt: { $exists: false }, "payment.mode": "CASH", "payment.status": "PENDING"
    });
    if (unpaid) throw new ConflictError("Confirm or void pending cash orders before closing the day");
    await tableSessions.closeAllActive();
    await bookingsModel.archiveAll();
    await ordersModel.archiveAll();
    await tablesModel.startCleaningAllOccupied();
    await tablesModel.invalidateBookingCodes();
    completed = true;
  } finally {
    await dayGate.endClose(completed);
  }
  res.json({ success: true, message: "Day archived; occupied tables require cleaning confirmation" });
});

module.exports = router;
