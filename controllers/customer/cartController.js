const menuModel = require("../../models/menu");
const ordersModel = require("../../models/orders");
const tableSessions = require("../../models/tableSessions");
const { getTableSession, cartTotal } = require("../../services/tableSession");
const { settleOnlineOrder } = require("../../services/mockPaymentGateway");
const validate = require("../../utils/validate");
const { NotFoundError, ConflictError } = require("../../utils/errors");

const MAX_QUANTITY = 50;

function lineTotal(price, quantity) {
    return Math.round(price * quantity * 100) / 100;
}

function cartPayload(session) {
    const cart = session.cart || [];
    return { cart, grandTotal: cartTotal(cart), tableNumber: session.tableNumber };
}

/**
 * Persist a cart mutation. `setCart` only matches sessions that are still
 * active, so a write that loses a race with End Session fails clearly instead
 * of reviving a closed tab.
 */
async function applyCart(session, cart) {
    const updated = await tableSessions.setCart(session._id, cart, session.cartVersion || 0);
    if (!updated) {
        throw new ConflictError("Cart changed, checkout started, or session ended. Refresh and try again.");
    }
    return updated;
}

/**
 * Add / set the quantity of a menu item.
 *
 * SECURITY: the client sends a menu item id and a quantity. The unit price is
 * always read from the menu collection, so a tampered request can no longer buy
 * a ₹500 dish for ₹1 (or with a negative quantity).
 */
async function postAddToCart(req, res) {
    const session = await getTableSession(req);
    if (!session) {
        return res.status(401).json({
            error: "Please book a table to add items to cart",
            redirect: "/booking"
        });
    }

    const menuItemId = validate.objectId(req.body && req.body.menuItemId, { field: "menuItemId" });
    const quantity = validate.int(req.body && req.body.quantity, {
        field: "quantity",
        min: 1,
        max: MAX_QUANTITY
    });

    const menuItem = await menuModel.getMenuItemById(menuItemId);
    if (!menuItem) throw new NotFoundError("Menu item not found");

    const price = validate.money(menuItem.price, { field: "menu item price" });
    const productId = String(menuItem._id);

    const cart = (session.cart || []).map((line) => ({ ...line }));
    const existing = cart.find((line) => line.menuItemId === productId);

    if (existing) {
        existing.item = menuItem.name;
        existing.price = price;
        existing.quantity = quantity;
        existing.totalPrice = lineTotal(price, quantity);
    } else {
        cart.push({
            menuItemId: productId,
            item: menuItem.name,
            quantity,
            price,
            totalPrice: lineTotal(price, quantity)
        });
    }

    const updated = await applyCart(session, cart);
    res.json(cartPayload(updated));
}

async function postRemoveFromCart(req, res) {
    const session = await getTableSession(req);
    if (!session) {
        return res.status(401).json({ error: "No active table session", redirect: "/booking" });
    }

    const menuItemId = validate.objectId(req.body && req.body.menuItemId, { field: "menuItemId" });
    const cart = (session.cart || []).filter((line) => line.menuItemId !== menuItemId);
    const updated = await applyCart(session, cart);

    res.json({ message: "Item removed", ...cartPayload(updated) });
}

async function apiGetCart(req, res) {
    const session = await getTableSession(req);
    if (!session) {
        return res.status(401).json({ error: "No active table session", redirect: "/booking" });
    }
    res.json(cartPayload(session));
}

/** quantity 0 removes the line; prices still come from the stored server value. */
async function apiUpdateCartItem(req, res) {
    const session = await getTableSession(req);
    if (!session) {
        return res.status(401).json({ error: "No active table session", redirect: "/booking" });
    }

    const menuItemId = validate.objectId(req.body && req.body.menuItemId, { field: "menuItemId" });
    const quantity = validate.int(req.body && req.body.quantity, {
        field: "quantity",
        min: 0,
        max: MAX_QUANTITY
    });

    let cart = (session.cart || []).map((line) => ({ ...line }));

    if (quantity === 0) {
        cart = cart.filter((line) => line.menuItemId !== menuItemId);
    } else {
        const line = cart.find((entry) => entry.menuItemId === menuItemId);
        if (!line) throw new NotFoundError("Item is not in the cart");

        // Re-price from the menu so a price change (or tampering) cannot stick.
        const menuItem = await menuModel.getMenuItemById(menuItemId);
        if (!menuItem) throw new NotFoundError("Menu item not found");

        const price = validate.money(menuItem.price, { field: "menu item price" });
        line.item = menuItem.name;
        line.price = price;
        line.quantity = quantity;
        line.totalPrice = lineTotal(price, quantity);
    }

    const updated = await applyCart(session, cart);
    res.json(cartPayload(updated));
}

async function apiGetPayments(req, res) {
    const session = await getTableSession(req);
    if (!session) {
        return res.status(401).json({ error: "No active table session", redirect: "/booking" });
    }
    const pendingOrder = session.checkoutLock && session.checkoutId &&
        await ordersModel.findByCheckoutId(session.checkoutId);
    res.json({
        ...cartPayload(session),
        customerName: session.customerName,
        pendingCheckoutMode: pendingOrder?.payment?.mode || null
    });
}

/** Payment history is scoped to this table session, never to a table number. */
async function apiGetMyPayments(req, res) {
    const session = await getTableSession(req);
    if (!session) {
        return res.json({ tableOrders: [] });
    }
    const tableOrders = await ordersModel.getOrdersBySessionId(session._id);
    res.json({ tableOrders });
}

/**
 * Checkout is claimed atomically in MongoDB, so a double-clicked Place Order button
 * produces one order rather than two.
 */
async function apiCheckout(req, res) {
    const session = await getTableSession(req);
    if (!session) {
        return res.status(401).json({ error: "No active table session", redirect: "/booking" });
    }
    const mode = validate.enumValue(req.body?.mode ?? "CASH", ["CASH", "ONLINE"],
        { field: "payment mode" });

    async function finish(order, checkoutId) {
        if (order.payment.mode !== mode) throw new ConflictError("Checkout payment mode changed");
        const settled = mode === "ONLINE" ?
            await settleOnlineOrder(order, req.socket.localPort) : order;
        const completed = await tableSessions.completeCheckout(session._id, checkoutId);
        if (completed.matchedCount !== 1) {
            const current = await tableSessions.findById(String(session._id));
            if (current?.lastCheckoutId !== checkoutId) {
                throw new ConflictError("Checkout state changed. Refresh orders.");
            }
        }
        return res.json({ success: true, orderId: String(settled._id),
            tableNumber: settled.tableNumber, grandTotal: settled.grandTotal,
            payment: settled.payment });
    }

    let claimed;
    if (session.checkoutLock) {
        const existing = session.checkoutId && await ordersModel.findByCheckoutId(session.checkoutId);
        if (existing) {
            return finish(existing, session.checkoutId);
        }
        const age = Date.now() - new Date(session.checkoutStartedAt || 0).getTime();
        if (age < 2 * 60 * 1000) throw new ConflictError("Checkout already in progress");
        // Resume the same checkout ID. A late first request and this retry
        // race on one unique order key, so only one can be inserted.
        claimed = session;
    }
    if (!Array.isArray(session.cart) || session.cart.length === 0) {
        if (session.lastCheckoutId) {
            const previous = await ordersModel.findByCheckoutId(session.lastCheckoutId);
            if (previous?.payment?.mode === mode) {
                return res.json({ success: true, orderId: String(previous._id),
                    tableNumber: previous.tableNumber, grandTotal: previous.grandTotal,
                    payment: previous.payment });
            }
        }
        return res.status(400).json({ error: "Cart is empty" });
    }

    if (!claimed) claimed = await tableSessions.claimForCheckout(session._id);
    if (!claimed) {
        throw new ConflictError("Checkout already in progress");
    }

    try {
        const items = (claimed.cart || []).map((line) => ({
            menuItemId: line.menuItemId,
            item: line.item,
            quantity: line.quantity,
            price: line.price,
            totalPrice: line.totalPrice
        }));

        if (items.length === 0) {
            await tableSessions.releaseCheckout(session._id);
            return res.status(400).json({ error: "Cart is empty" });
        }

        const grandTotal = cartTotal(items);

        let order;
        try {
            order = await ordersModel.createOrder({
            checkoutId: claimed.checkoutId,
            tableSessionId: claimed._id,
            tableNumber: claimed.tableNumber,
            customer: { name: claimed.customerName || "Dine-in Customer" },
            items,
            grandTotal,
            orderedAt: new Date(),
            status: "PLACED",
            // Cash waits for staff; online waits for the mock gateway result.
            payment: { mode, status: "PENDING" }
            });
        } catch (error) {
            if (error.code !== 11000) throw error;
            order = await ordersModel.findByCheckoutId(claimed.checkoutId);
            if (!order) throw error;
        }

        return finish(order, claimed.checkoutId);
    } catch (error) {
        // Keep the checkout id: retry can find an order whose insert succeeded
        // before an ambiguous database/network failure, without creating another.
        throw error;
    }
}

module.exports = {
    postAddToCart,
    postRemoveFromCart,
    apiGetCart,
    apiUpdateCartItem,
    apiGetPayments,
    apiGetMyPayments,
    apiCheckout
};
