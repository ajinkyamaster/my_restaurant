"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { fetchQrTable, bookQrTable, fetchSession } from "@/utils/api";
import ManualBookingForm from "./ManualBookingForm";
import styles from "./BookingForm.module.css";

interface QrTable {
  tableNumber: number;
  capacity: number;
  state: string;
  isVacant: boolean;
}

export default function BookingForm({ qrToken }: { qrToken: string }) {
  const legacyNumber = /^\d{1,4}$/.test(qrToken) ? Number(qrToken) : 0;
  if (legacyNumber >= 1 && legacyNumber <= 9999) {
    return <ManualBookingForm assignedTableNumber={legacyNumber} />;
  }
  return <QrBookingForm qrToken={qrToken} />;
}

function QrBookingForm({ qrToken }: { qrToken: string }) {
  const validToken = /^[A-Za-z0-9_-]{43}$/.test(qrToken);
  const [table, setTable] = useState<QrTable | null>(null);
  const [name, setName] = useState("");
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!validToken) return;
    Promise.all([fetchQrTable(qrToken), fetchSession()])
      .then(([tableData, session]) => {
        setTable(tableData);
        if (session.active && session.tableNumber === tableData.tableNumber) {
          setSuccess(`Table ${tableData.tableNumber} is booked for ${session.customerName}.`);
        }
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Could not load this table"))
      .finally(() => setLoading(false));
  }, [qrToken, validToken]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || !table?.isVacant || submitting) return;
    setSubmitting(true);
    setError("");
    try {
      const result = await bookQrTable(qrToken, name.trim());
      setSuccess(`Table ${result.booking.tableNumber} is booked for ${result.booking.customerName}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not book this table");
      try { setTable(await fetchQrTable(qrToken)); } catch { /* Keep the booking error visible. */ }
    } finally {
      setSubmitting(false);
    }
  };

  if (!validToken) return <p className={styles.error} role="alert">This table QR link is invalid. Please scan the QR at your table.</p>;
  if (loading) return <p role="status">Checking this table…</p>;
  if (success) return (
    <div className={styles.success} role="status">
      <p>{success}</p>
      <Link href="/menu" className={styles.nextLink}>Browse the menu</Link>
    </div>
  );
  if (!table) return <p className={styles.error} role="alert">{error}</p>;
  if (!table.isVacant) return (
    <p className={styles.error} role="status">
      Table {table.tableNumber} is currently {table.state.toLowerCase()}. Please ask the manager for a free table.
    </p>
  );

  return (
    <form onSubmit={submit} className={styles.form}>
      <div className={styles.lockedField}>Table {table.tableNumber} · {table.capacity} seats</div>
      <div className={styles.group}>
        <label htmlFor="name" className={styles.label}>Your Name</label>
        <input id="name" type="text" value={name} onChange={(event) => setName(event.target.value)}
          placeholder="Enter your name" required maxLength={60} className={styles.input} />
      </div>
      {error && <p className={styles.error} role="alert">{error}</p>}
      <button type="submit" disabled={submitting || !name.trim()} className={styles.submitBtn}>
        {submitting ? "Booking table…" : "Book This Table"}
      </button>
    </form>
  );
}
