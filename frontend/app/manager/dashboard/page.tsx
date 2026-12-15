"use client";

import { useState, useEffect, useCallback } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { fetchManagerSession, fetchManagerOrders, acceptOrder, advanceOrder, confirmCash, voidCash, fetchTurnover, issueTableCode, markTableReady, managerLogout, fetchManagerBookingRequests, approveBookingRequest, rejectBookingRequest } from "@/utils/managerApi";
import styles from "./page.module.css";

interface OrderItem {
  item: string;
  quantity: number;
  price: number;
}

interface Order {
  _id: string;
  tableNumber: number;
  items: OrderItem[];
  grandTotal: number;
  status: string;
  orderedAt: string;
  payment?: { mode: string; status: string };
}

interface TurnoverTable {
  id: string;
  tableNumber: number;
  state: "AVAILABLE" | "OCCUPIED" | "CLEANING";
  estimatedReadyAt: string;
  minutesUntilReady: number;
  overdueMinutes: number;
  latestOrderStatus: string | null;
  prediction: { diningMinutes: number; cleaningMinutes: number; sampleCount: number; basis: string };
}

interface BookingRequest { _id: string; name: string; tableNumber: number; createdAt: string; expiresAt: string; }

export default function ManagerDashboardPage() {
  const router = useRouter();
  const [orders, setOrders] = useState<Order[]>([]);
  const [turnover, setTurnover] = useState<TurnoverTable[]>([]);
  const [bookingRequests, setBookingRequests] = useState<BookingRequest[]>([]);
  const [codes, setCodes] = useState<Record<string, string>>( {} );
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    fetchManagerSession()
      .then((data) => {
        if (!data.authenticated) router.replace("/manager/login");
        else setChecking(false);
      })
      .catch(() => router.replace("/manager/login"));
  }, [router]);

  const load = useCallback(() => {
    Promise.all([fetchManagerOrders(), fetchTurnover(), fetchManagerBookingRequests()])
      .then(([data, tableData, requestData]) => {
        setOrders(data.orders || []);
        setTurnover(tableData.tables || []);
        setBookingRequests(requestData.requests || []);
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!checking) load();
  }, [checking, load]);

  useEffect(() => {
    if (checking) return;
    const mainTimer = setInterval(() => {
      Promise.all([fetchManagerOrders(), fetchTurnover()])
        .then(([data, tableData]) => {
          setOrders(data.orders || []);
          setTurnover(tableData.tables || []);
        })
        .catch(() => {});
    }, 30000);
    const requestTimer = setInterval(() => {
      fetchManagerBookingRequests().then((data) => setBookingRequests(data.requests || []))
        .catch(() => {});
    }, 5000);
    return () => { clearInterval(mainTimer); clearInterval(requestTimer); };
  }, [checking]);

  const handleAccept = async (orderId: string) => {
    try {
      await acceptOrder(orderId);
      load();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed");
    }
  };

  const handleAdvance = async (orderId: string, status: "PREPARING" | "READY" | "SERVED") => {
    try { await advanceOrder(orderId, status); load(); }
    catch (e: unknown) { setError(e instanceof Error ? e.message : "Failed to update order"); }
  };

  const handleConfirmCash = async (orderId: string) => {
    if (!confirm("Confirm that cash was collected for this order?")) return;
    try { await confirmCash(orderId); load(); }
    catch (e: unknown) { setError(e instanceof Error ? e.message : "Failed to confirm cash"); }
  };

  const handleVoidCash = async (orderId: string) => {
    const reason = prompt("Why was this cash order not paid?");
    if (reason === null) return;
    try { await voidCash(orderId, reason); load(); }
    catch (e: unknown) { setError(e instanceof Error ? e.message : "Failed to void cash payment"); }
  };

  const handleCode = async (id: string) => {
    try {
      const result = await issueTableCode(id);
      setCodes((current) => ({ ...current, [id]: result.code }));
      setTimeout(() => setCodes((current) => {
        if (current[id] !== result.code) return current;
        const next = { ...current }; delete next[id]; return next;
      }), 5 * 60 * 1000);
    } catch (e: unknown) { setError(e instanceof Error ? e.message : "Failed to issue code"); }
  };

  const handleBookingDecision = async (id: string, decision: "approve" | "reject") => {
    try {
      if (decision === "approve") await approveBookingRequest(id);
      else await rejectBookingRequest(id);
      setError("");
      load();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Could not update booking request");
      load();
    }
  };

  const handleReady = async (id: string) => {
    try { await markTableReady(id); load(); }
    catch (e: unknown) { setError(e instanceof Error ? e.message : "Failed to mark table ready"); }
  };

  const handleLogout = async () => {
    try { await managerLogout(); } catch { /* ignore */ }
    router.replace("/manager/login");
  };

  if (checking) {
    return (
      <div className={styles.loading}>
        <div className={styles.spinner} />
        <p>Verifying session…</p>
      </div>
    );
  }

  const pending = orders.filter((o) => o.status === "PLACED");
  const accepted = orders.filter((o) => o.status === "ACCEPTED");

  return (
    <div className={styles.page}>
      {/* Header */}
      <header className={styles.header}>
        <div className={styles.headerInner}>
          <div>
            <h1 className={styles.title}>
              <span className={styles.icon}>✦</span> Manager Dashboard
            </h1>
            <p className={styles.subtitle}>Order management panel</p>
          </div>
          <div className={styles.headerRight}>
            <Link href="/" className={styles.homeLink}>View Site</Link>
            <button onClick={handleLogout} className={styles.logoutBtn}>Logout</button>
          </div>
        </div>

      </header>

      <main className={styles.main}>
        {error && <div className={styles.errorMsg}>{error}</div>}

        <section className={styles.requestSection}>
          <h2>Table Booking Requests</h2>
          <p>Confirm the guest is at the table, then approve. Their booking page will finish automatically.</p>
          {bookingRequests.length === 0 ? <p>No guests are waiting for approval.</p> : (
            <div className={styles.requestGrid}>
              {bookingRequests.map((request) => (
                <div key={request._id} className={styles.requestCard}>
                  <strong>{request.name} · Table {request.tableNumber}</strong>
                  <small>Requested {new Date(request.createdAt).toLocaleTimeString()} · Expires {new Date(request.expiresAt).toLocaleTimeString()}</small>
                  <div className={styles.requestActions}>
                    <button onClick={() => handleBookingDecision(request._id, "approve")}>Approve</button>
                    <button onClick={() => handleBookingDecision(request._id, "reject")}>Decline</button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className={styles.turnoverSection}>
          <h2>Smart Table Turnover</h2>
          <p>Ready times use recent dining and cleaning history. Staff confirms each table after cleaning.</p>
          <div className={styles.turnoverGrid}>
            {turnover.map((table) => (
              <div key={table.id} className={styles.turnoverCard}>
                <div className={styles.turnoverTop}>
                  <strong>Table {table.tableNumber}</strong>
                  <span>{table.state}</span>
                </div>
                {table.state === "AVAILABLE" ? (
                  <>
                    <p>Ready for a guest</p>
                    <button onClick={() => handleCode(table.id)} className={styles.acceptBtn}>Issue manual code (fallback)</button>
                    {codes[table.id] && <p className={styles.tableCode}>Code: {codes[table.id]}</p>}
                  </>
                ) : (
                  <>
                    <p>Estimated ready: {new Date(table.estimatedReadyAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · {table.minutesUntilReady} min</p>
                    {table.latestOrderStatus && <p>Latest order: {table.latestOrderStatus}</p>}
                    {table.overdueMinutes >= 10 && <p className={styles.overdue}>Overdue by {table.overdueMinutes} min</p>}
                    {table.state === "CLEANING" && <button onClick={() => handleReady(table.id)} className={styles.acceptBtn}>Cleaning complete</button>}
                  </>
                )}
                <small>Estimate: {table.prediction.basis} · {table.prediction.sampleCount} table samples</small>
              </div>
            ))}
          </div>
        </section>

        {/* Stats */}
        <div className={styles.statsRow}>
          <div className={styles.stat}>
            <span className={styles.statVal}>{orders.length}</span>
            <span className={styles.statLabel}>Total Orders</span>
          </div>
          <div className={styles.stat}>
            <span className={styles.statVal}>{pending.length}</span>
            <span className={styles.statLabel}>Pending</span>
          </div>
          <div className={styles.stat}>
            <span className={styles.statVal}>{accepted.length}</span>
            <span className={styles.statLabel}>Accepted</span>
          </div>
        </div>

        {loading ? (
          <div className={styles.empty}><p>Loading orders…</p></div>
        ) : orders.length === 0 ? (
          <div className={styles.empty}>
            <div className={styles.emptyIcon}>📦</div>
            <p>No orders yet.</p>
          </div>
        ) : (
          <div className={styles.orderGrid}>
            {orders.map((order) => (
              <div key={order._id} className={styles.orderCard}>
                <div className={styles.orderHeader}>
                  <span className={styles.orderTable}>Table {order.tableNumber}</span>
                  <span
                    className={`${styles.badge} ${
                      order.status === "PLACED" ? styles.badgeYellow : styles.badgeGreen
                    }`}
                  >
                    {order.status}
                  </span>
                </div>
                <div className={styles.orderItems}>
                  {order.items?.map((item, i) => (
                    <div key={i} className={styles.orderItem}>
                      <span>{item.item} × {item.quantity}</span>
                      <span>₹{item.price * item.quantity}</span>
                    </div>
                  ))}
                </div>
                <div className={styles.orderFooter}>
                  <span className={styles.orderTotal}>
                    Total: ₹{order.grandTotal || 0}
                  </span>
                  <span className={styles.orderTime}>
                    {new Date(order.orderedAt).toLocaleTimeString()}
                  </span>
                </div>
                <p>Payment: {order.payment?.status === "PENDING" ? order.payment.mode === "ONLINE" ? "Demo payment processing" : "Cash due" : order.payment?.mode === "ONLINE" && order.payment.status === "CAPTURED" ? "Demo online paid" : order.payment?.status || "Unrecorded"}</p>
                {order.payment?.mode === "CASH" && order.payment.status === "PENDING" && (
                  <div>
                    <button className={styles.acceptBtn} onClick={() => handleConfirmCash(order._id)}>Confirm cash collected</button>
                    <button className={styles.acceptBtn} onClick={() => handleVoidCash(order._id)}>Void unpaid order</button>
                  </div>
                )}
                {order.status === "PLACED" && (
                  <button
                    className={styles.acceptBtn}
                    onClick={() => handleAccept(order._id)}
                  >
                    Accept Order
                  </button>
                )}
                {order.status === "ACCEPTED" && <button className={styles.acceptBtn} onClick={() => handleAdvance(order._id, "PREPARING")}>Start Preparing</button>}
                {order.status === "PREPARING" && <button className={styles.acceptBtn} onClick={() => handleAdvance(order._id, "READY")}>Mark Ready</button>}
                {order.status === "READY" && <button className={styles.acceptBtn} onClick={() => handleAdvance(order._id, "SERVED")}>Mark Served</button>}
              </div>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
