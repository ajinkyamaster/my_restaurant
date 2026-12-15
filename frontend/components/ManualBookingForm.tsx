"use client";

import { useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { bookTable, fetchSession } from "@/utils/api";
import styles from "./BookingForm.module.css";

export default function ManualBookingForm({ assignedTableNumber }: { assignedTableNumber?: number }) {
  const [name, setName] = useState("");
  const [tableNumber, setTableNumber] = useState(assignedTableNumber ? String(assignedTableNumber) : "");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  useEffect(() => {
    fetchSession().then((session) => {
      if (session.active) setSuccess(`Table ${session.tableNumber} is booked for ${session.customerName}.`);
    }).catch(() => {});
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const number = Number(tableNumber);
    if (!name.trim() || !Number.isInteger(number) || number < 1 || number > 9999 || submitting) return;
    setSubmitting(true);
    setError("");
    try {
      const result = await bookTable(name.trim(), number);
      setSuccess(`Table ${result.booking.tableNumber} is booked for ${result.booking.customerName}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not book this table");
    } finally {
      setSubmitting(false);
    }
  };

  if (success) return (
    <div className={styles.success} role="status">
      <p>{success}</p>
      <Link href="/menu" className={styles.nextLink}>Browse the menu</Link>
    </div>
  );

  return (
    <form onSubmit={submit} className={styles.form}>
      <p>{assignedTableNumber ? "Enter your name to start your visit." :
        "Use this form if the QR at your assigned table is not working."}</p>
      {assignedTableNumber && <div className={styles.lockedField}>Table {assignedTableNumber}</div>}
      <div className={styles.group}>
        <label htmlFor="manualName" className={styles.label}>Your Name</label>
        <input id="manualName" className={styles.input} value={name}
          onChange={(event) => setName(event.target.value)} required maxLength={60} />
      </div>
      {!assignedTableNumber && <div className={styles.group}>
        <label htmlFor="manualTable" className={styles.label}>Table Number</label>
        <input id="manualTable" className={styles.input} type="number" inputMode="numeric"
          min={1} max={9999} step={1} value={tableNumber}
          onChange={(event) => setTableNumber(event.target.value)} required />
      </div>}
      {error && <p className={styles.error} role="alert">{error}</p>}
      <button type="submit" className={styles.submitBtn} disabled={submitting || !name.trim() || !tableNumber}>
        {submitting ? "Booking table…" : "Book Assigned Table"}
      </button>
    </form>
  );
}
