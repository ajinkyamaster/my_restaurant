"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import Navbar from "@/components/Navbar";
import Footer from "@/components/Footer";
import PaymentCard from "@/components/PaymentCard";
import {
  fetchPaymentSummary,
  fetchMyPayments,
  processCheckout,
} from "@/utils/api";
import styles from "./page.module.css";

interface CartItem { menuItemId: string; item: string; quantity: number; price: number; totalPrice: number; }
interface OrderItem { item: string; quantity: number; price: number; totalPrice: number; }
interface Order { _id: string; tableNumber: number; customer: { name: string }; items: OrderItem[]; grandTotal: number; orderedAt: string; status: string; payment?: { mode: string; status: string; transactionId?: string }; }

export default function PaymentsPage() {
  const router = useRouter();
  const [cart, setCart] = useState<CartItem[]>([]);
  const [grandTotal, setGrandTotal] = useState(0);
  const [tableNumber, setTableNumber] = useState<number | null>(null);
  const [pastOrders, setPastOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [paying, setPaying] = useState(false);
  const [paid, setPaid] = useState(false);
  const [mode, setMode] = useState<"CASH" | "ONLINE">("CASH");
  const [pendingMode, setPendingMode] = useState<"CASH" | "ONLINE" | null>(null);
  const [placedMode, setPlacedMode] = useState<"CASH" | "ONLINE">("CASH");
  const [noSession, setNoSession] = useState(false);

  useEffect(() => {
    Promise.all([
      fetchPaymentSummary().catch(() => null),
      fetchMyPayments().catch(() => ({ tableOrders: [] })),
    ]).then(([payData, ordersData]) => {
      if (payData) {
        setCart(payData.cart);
        setGrandTotal(payData.grandTotal);
        setTableNumber(payData.tableNumber);
        if (payData.pendingCheckoutMode === "CASH" || payData.pendingCheckoutMode === "ONLINE") {
          setMode(payData.pendingCheckoutMode);
          setPendingMode(payData.pendingCheckoutMode);
        }
      } else {
        setNoSession(true);
      }
      setPastOrders(ordersData.tableOrders);
    }).catch(() => setNoSession(true))
      .finally(() => setLoading(false));
  }, []);

  const handlePay = async () => {
    setPaying(true);
    try {
      const result = await processCheckout(mode);
      setPlacedMode(result.payment.mode);
      setPaid(true);
      setCart([]);
      setGrandTotal(0);
      // Refresh past orders
      const ordersData = await fetchMyPayments();
      setPastOrders(ordersData.tableOrders);
    } catch (err: unknown) {
      const summary = await fetchPaymentSummary().catch(() => null);
      if (summary?.pendingCheckoutMode === "CASH" || summary?.pendingCheckoutMode === "ONLINE") {
        setMode(summary.pendingCheckoutMode);
        setPendingMode(summary.pendingCheckoutMode);
      }
      alert(err instanceof Error ? err.message : "Could not place order");
    } finally {
      setPaying(false);
    }
  };

  return (
    <>
      <Navbar />
      <div className="page-wrapper">
        <section className={styles.header}>
          <div className="container">
            <h1 className={styles.title}>
              <span className={styles.gold}>Payments</span>
            </h1>
            {tableNumber && (
              <p className={styles.subtitle}>Table {tableNumber}</p>
            )}
          </div>
        </section>

        <section className="section">
          <div className="container">
            {loading ? (
              <div className="loading-container">
                <div className="spinner" />
                <p>Loading…</p>
              </div>
            ) : noSession ? (
              <div className="empty-state">
                <div className="icon">🪑</div>
                <h3>No Active Session</h3>
                <p>Please book a table to access payments.</p>
                <Link
                  href="/booking"
                  className="btn btn-primary"
                  style={{ marginTop: "1.5rem" }}
                >
                  Book a Table
                </Link>
              </div>
            ) : (
              <>
                {/* Payment Success Message */}
                {paid && (
                  <div className={styles.successBanner}>
                    <span className={styles.successIcon}>✓</span>
                    <div>
                      <h3>{placedMode === "ONLINE" ? "Demo Payment Complete" : "Order Placed"}</h3>
                      <p>{placedMode === "ONLINE" ? "The mock gateway confirmed this payment. No real money was charged." : "Please pay cash at the counter. Your order stays unpaid until staff confirms collection."}</p>
                    </div>
                    <button
                      onClick={() => router.push("/orders")}
                      className="btn btn-outline"
                    >
                      View Orders
                    </button>
                  </div>
                )}

                {/* Current Cart → Pay */}
                {cart.length > 0 && !paid && (
                  <div className={styles.checkoutCard}>
                    {paying && mode === "ONLINE" ? (
                      <div className={styles.processingPanel} role="status" aria-live="polite">
                        <div className={styles.processingSymbol} aria-hidden="true">
                          <span>₹</span>
                        </div>
                        <h2>Processing your demo payment</h2>
                        <p>Waiting for the mock gateway to confirm ₹{grandTotal}. Please keep this page open.</p>
                      </div>
                    ) : (
                      <>
                        <h2 className={styles.sectionTitle}>Place Your Order</h2>

                        <div className={styles.checkoutItems}>
                          {cart.map((item) => (
                            <div key={item.menuItemId} className={styles.checkoutRow}>
                              <span>
                                {item.item}{" "}
                                <span className={styles.qty}>×{item.quantity}</span>
                              </span>
                              <span className={styles.rowPrice}>₹{item.totalPrice}</span>
                            </div>
                          ))}
                        </div>

                        <div className={styles.checkoutTotal}>
                          <span>Total</span>
                          <span>₹{grandTotal}</span>
                        </div>

                        <fieldset className={styles.paymentOptions} disabled={paying || pendingMode !== null}>
                          <legend>Payment method</legend>
                          <label><input type="radio" name="paymentMode" checked={mode === "CASH"} onChange={() => setMode("CASH")} /> Cash at counter</label>
                          <label><input type="radio" name="paymentMode" checked={mode === "ONLINE"} onChange={() => setMode("ONLINE")} /> Online (demo gateway)</label>
                        </fieldset>
                        {pendingMode && <p>A payment is already in progress. Retry this method to finish checkout.</p>}

                        <button onClick={handlePay} disabled={paying} className={styles.payBtn}>
                          {paying ? "Placing order…" : mode === "ONLINE" ?
                            `Pay ₹${grandTotal} online (demo)` : `Place order · Pay ₹${grandTotal} at counter`}
                        </button>
                      </>
                    )}
                  </div>
                )}

                {/* Past Payments */}
                {pastOrders.length > 0 && (
                  <div className={styles.pastSection}>
                    <h2 className={styles.sectionTitle}>Order History</h2>
                    <div className={styles.pastGrid}>
                      {pastOrders.map((order, i) => (
                        <PaymentCard
                          key={order._id}
                          order={order}
                          index={i}
                        />
                      ))}
                    </div>
                  </div>
                )}

                {cart.length === 0 && pastOrders.length === 0 && !paid && (
                  <div className="empty-state">
                    <div className="icon">💳</div>
                    <h3>No Payments</h3>
                    <p>Add items to your cart and checkout to see payments.</p>
                    <Link
                      href="/menu"
                      className="btn btn-primary"
                      style={{ marginTop: "1.5rem" }}
                    >
                      Browse Menu
                    </Link>
                  </div>
                )}
              </>
            )}
          </div>
        </section>
      </div>
      <Footer />
    </>
  );
}
