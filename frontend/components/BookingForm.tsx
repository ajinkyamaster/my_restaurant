"use client";

import { useState, useEffect, useRef, type FormEvent } from "react";
import Link from "next/link";
import { fetchTables, requestTableBooking, fetchBookingRequest,
  completeTableBooking, cancelTableBooking, bookTable } from "@/utils/api";
import styles from "./BookingForm.module.css";

interface Table { _id: string; tableNumber: number; capacity: number; isVacant: boolean; }
interface BookingRequest { status: string; requestId?: string; tableNumber?: number; name?: string; }

interface BookingFormProps {
  prefilledTable?: number;
  locked?: boolean;
}

export default function BookingForm({ prefilledTable, locked }: BookingFormProps) {
  const [name, setName] = useState("");
  const [tableNumber, setTableNumber] = useState<number | "">(prefilledTable || "");
  const [tables, setTables] = useState<Table[]>([]);
  const [pending, setPending] = useState<BookingRequest | null>(null);
  const [manualCodeMode, setManualCodeMode] = useState(false);
  const [bookingCode, setBookingCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const completing = useRef(false);

  useEffect(() => {
    if (!locked) fetchTables().then(setTables).catch(() => {});
    fetchBookingRequest().then((request: BookingRequest) => {
      if (["PENDING", "APPROVED", "CLAIMING"].includes(request.status)) setPending(request);
      if (request.status === "COMPLETED") setSuccess("Table " + request.tableNumber + " booked for " + request.name + "!");
    }).catch(() => {});
  }, [locked]);

  const pendingRequestId = pending?.requestId;
  useEffect(() => {
    if (!pendingRequestId) return;
    let cancelled = false;
    const check = async () => {
      if (completing.current) return;
      try {
        const request: BookingRequest = await fetchBookingRequest();
        if (cancelled) return;
        if (request.status === "PENDING") {
          setPending(request);
        } else if (request.status === "APPROVED" || request.status === "CLAIMING") {
          completing.current = true;
          try {
            const result = await completeTableBooking();
            if (cancelled) return;
            setSuccess("Table " + result.booking.tableNumber + " booked for " + result.booking.customerName + "!");
            setPending(null);
            setError(null);
          } finally {
            completing.current = false;
          }
        } else if (request.status === "COMPLETED") {
          setSuccess("Table " + request.tableNumber + " booked for " + request.name + "!");
          setPending(null);
        } else {
          setPending(null);
          setError(request.status === "REJECTED" ?
            "Staff declined this request or the table became unavailable. Choose another table." :
            "Your booking request expired. Please try again.");
        }
      } catch (err: unknown) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not check booking status");
      }
    };
    void check();
    const timer = setInterval(check, 2000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [pendingRequestId]);

  const vacantTables = tables.filter((table) => table.isVacant);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || !tableNumber || (manualCodeMode && !/^\d{6}$/.test(bookingCode))) return;
    setLoading(true);
    setError(null);
    setSuccess(null);
    try {
      if (manualCodeMode) {
        const result = await bookTable(name.trim(), Number(tableNumber), bookingCode);
        setSuccess("Table " + result.booking.tableNumber + " booked for " + result.booking.customerName + "!");
      } else {
        const request = await requestTableBooking(name.trim(), Number(tableNumber));
        setPending(request);
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not request table");
    } finally {
      setLoading(false);
    }
  };

  const handleCancel = async () => {
    try {
      await cancelTableBooking();
      setPending(null);
      setError(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Could not cancel request");
    }
  };

  if (success) return (
    <div className={styles.success} role="status">
      <p>{success}</p>
      <Link href="/menu" className={styles.nextLink}>Browse the menu</Link>
    </div>
  );

  if (pending) return (
    <div className={styles.waiting} role="status" aria-live="polite">
      <span className={styles.waitingSpinner} aria-hidden="true" />
      <h2>{pending.status === "PENDING" ? "Waiting for staff approval" : "Completing your booking"}</h2>
      <p>Table {pending.tableNumber} for {pending.name}. The booking will finish automatically once approved.</p>
      {error && <p className={styles.error}>{error}</p>}
      {pending.status === "PENDING" && <button type="button" className={styles.cancelBtn} onClick={handleCancel}>Cancel request</button>}
    </div>
  );

  return (
    <form onSubmit={handleSubmit} className={styles.form}>
      <div className={styles.group}>
        <label htmlFor="name" className={styles.label}>Your Name</label>
        <input id="name" type="text" value={name} onChange={(event) => setName(event.target.value)}
          placeholder="Enter your name" required className={styles.input} />
      </div>

      <div className={styles.group}>
        <label htmlFor="tableNumber" className={styles.label}>{locked ? "Your Table" : "Select Table"}</label>
        {locked && prefilledTable ? (
          <div className={styles.lockedField}>Table {prefilledTable}</div>
        ) : (
          <>
            <select id="tableNumber" value={tableNumber}
              onChange={(event) => setTableNumber(event.target.value ? Number(event.target.value) : "")}
              required className={styles.input}>
              <option value="">Choose a table…</option>
              {vacantTables.map((table) => (
                <option key={table._id} value={table.tableNumber}>
                  Table {table.tableNumber} — Seats {table.capacity}
                </option>
              ))}
            </select>
            {vacantTables.length === 0 && tables.length > 0 && (
              <p className={styles.noTables}>No tables available right now. Please try again later.</p>
            )}
          </>
        )}
      </div>

      {manualCodeMode && (
        <div className={styles.group}>
          <label htmlFor="bookingCode" className={styles.label}>Staff Code</label>
          <input id="bookingCode" type="text" inputMode="numeric" pattern="[0-9]{6}"
            maxLength={6} value={bookingCode}
            onChange={(event) => setBookingCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
            placeholder="Six-digit code" required className={styles.input} />
        </div>
      )}

      {error && <div className={styles.error}>{error}</div>}
      <button type="submit" disabled={loading || !name.trim() || !tableNumber || (manualCodeMode && bookingCode.length !== 6)} className={styles.submitBtn}>
        {loading ? "Sending request…" : manualCodeMode ? "Reserve with Code" : "Request This Table"}
      </button>
      <button type="button" className={styles.modeToggle} onClick={() => { setManualCodeMode(!manualCodeMode); setError(null); }}>
        {manualCodeMode ? "Request staff approval instead" : "Have a staff code?"}
      </button>
    </form>
  );
}
