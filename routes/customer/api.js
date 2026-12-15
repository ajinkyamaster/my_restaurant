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
const { apiGetTables, apiBookTable } = require("../../controllers/customer/tablesController");
const { apiEndSession } = require("../../controllers/customer/sessionController");
const bookingRequests = require("../../controllers/customer/bookingRequestController");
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
router.get("/tables", apiGetTables);
router.post("/bookTable", withServiceOperation(apiBookTable));
router.get("/booking-requests/current", bookingRequests.getCurrent);
router.post("/booking-requests", withServiceOperation(bookingRequests.submit));
router.post("/booking-requests/complete", withServiceOperation(bookingRequests.complete));
router.post("/booking-requests/cancel", withServiceOperation(bookingRequests.cancel));

// ─── End Session ─────────────────────────────────────────
router.post("/endSession", withServiceOperation(apiEndSession));

module.exports = router;
