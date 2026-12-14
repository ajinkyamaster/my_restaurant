const crypto = require("node:crypto");
const { AppError, AuthError, ValidationError } = require("../utils/errors");
const orders = require("../models/orders");

// This is a private HTTP stand-in for a payment provider. The key lives only
// in this process; customers can select a mode but cannot call the provider.
const serviceKey = crypto.randomBytes(32).toString("hex");
let gatewayPort;

function setGatewayPort(port) {
    gatewayPort = port;
}

function transactionId(checkoutId, amount) {
    return "mock_" + crypto.createHmac("sha256", serviceKey)
        .update(`${checkoutId}:${amount}`).digest("hex").slice(0, 32);
}

async function handleCharge(req, res) {
    const provided = req.get("X-Mock-Gateway-Key") || "";
    const expected = Buffer.from(serviceKey);
    const supplied = Buffer.from(provided);
    if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
        throw new AuthError("Gateway authentication required");
    }
    const { idempotencyKey, amount, currency } = req.body || {};
    if (typeof idempotencyKey !== "string" || !/^[0-9a-f-]{36}$/.test(idempotencyKey) ||
        !Number.isSafeInteger(amount) || amount < 1 || amount > 1000000000000 || currency !== "INR") {
        throw new ValidationError("Invalid gateway charge");
    }
    const configured = Number(process.env.MOCK_GATEWAY_DELAY_MS);
    const delayMs = Number.isInteger(configured) && configured >= 0 && configured <= 4000 ?
        configured : 1500;
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    res.json({ status: "SUCCEEDED", transactionId: transactionId(idempotencyKey, amount),
        idempotencyKey, amount, currency });
}

async function settleOnlineOrder(order, port = gatewayPort || process.env.PORT || 5000) {
    if (order.payment?.mode !== "ONLINE") throw new Error("Expected an online order");
    if (order.payment.status === "CAPTURED") return order;
    if (order.payment.status !== "PENDING") throw new Error("Online order cannot be settled");
    const amount = Math.round(order.grandTotal * 100);
    let result;
    try {
        const response = await fetch(`http://127.0.0.1:${port}/api/mock-gateway/charge`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "X-Mock-Gateway-Key": serviceKey },
            body: JSON.stringify({ idempotencyKey: order.checkoutId, amount, currency: "INR" }),
            signal: AbortSignal.timeout(6000)
        });
        if (!response.ok) throw new Error(`Gateway HTTP ${response.status}`);
        result = await response.json();
    } catch (error) {
        throw new AppError(`Mock gateway unavailable: ${error.message}`, 503);
    }
    if (result.status !== "SUCCEEDED" || result.amount !== amount || result.currency !== "INR" ||
        result.idempotencyKey !== order.checkoutId ||
        result.transactionId !== transactionId(order.checkoutId, amount)) {
        throw new AppError("Mock gateway returned an invalid result", 503);
    }
    await orders.captureOnline(order._id, result.transactionId);
    const captured = await orders.findByCheckoutId(order.checkoutId);
    if (captured?.payment?.status !== "CAPTURED") throw new AppError("Payment state could not be confirmed", 503);
    return captured;
}

module.exports = { handleCharge, settleOnlineOrder, setGatewayPort };
