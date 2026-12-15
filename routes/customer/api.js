const express = require("express");
const router = express.Router();

const { apiGetMenu, apiGetSession } = require("../../controllers/baseController");
const {
    apiGetCart,
    postAddToCart,
    postRemoveFromCart,
    apiUpdateCartItem,
    apiGetPayments,
    apiGetMyPayments,
    apiCheckout
} = require("../../controllers/customer/cartController");
const { apiGetOrders } = require("../../controllers/customer/ordersController");
const { apiBookTable } = require("../../controllers/customer/tablesController");
const { apiEndSession } = require("../../controllers/customer/sessionController");
const qrBooking = require("../../controllers/customer/qrBookingController");
const { withServiceOperation } = require("../../services/dayGate");

// ─── Menu ────────────────────────────────────────────────
router.get("/menu", apiGetMenu);

// ─── Session ─────────────────────────────────────────────
router.get("/session", apiGetSession);

// ─── Cart ────────────────────────────────────────────────
router.get("/cart", apiGetCart);
router.post("/cart/add", postAddToCart);
router.post("/cart/remove", postRemoveFromCart);
router.post("/cart/update", apiUpdateCartItem);

// ─── Orders ──────────────────────────────────────────────
router.get("/orders", apiGetOrders);

// ─── Payments / Checkout ─────────────────────────────────
router.get("/payments", apiGetPayments);
router.get("/myPayments", apiGetMyPayments);
router.post("/checkout", withServiceOperation(apiCheckout));

// ─── Tables / Booking ────────────────────────────────────
router.post("/bookTable", withServiceOperation(apiBookTable));
router.get("/qr-tables/:token", qrBooking.getQrTable);
router.post("/qr-tables/:token/book", withServiceOperation(qrBooking.bookQrTable));

// ─── End Session ─────────────────────────────────────────
router.post("/endSession", withServiceOperation(apiEndSession));

module.exports = router;
