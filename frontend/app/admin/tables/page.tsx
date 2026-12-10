"use client";

import { useState, useEffect, useCallback } from "react";
import AdminLayout from "@/components/AdminLayout";
import {
  fetchAdminTables,
  addTable,
  updateTable,
  deleteTable,
  issueAdminTableCode,
  markAdminTableReady,
  fetchAdminTurnover,
} from "@/utils/adminApi";
import styles from "../admin.module.css";

interface Table {
  _id: string;
  tableNumber: number;
  capacity: number;
  isVacant: boolean;
  state: "AVAILABLE" | "OCCUPIED" | "CLEANING";
}

interface TurnoverEstimate {
  id: string;
  estimatedReadyAt: string;
  minutesUntilReady: number;
  alert: string | null;
  prediction: { basis: string };
}

export default function AdminTablesPage() {
  const [tables, setTables] = useState<Table[]>([]);
  const [estimates, setEstimates] = useState<Record<string, TurnoverEstimate>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");
  const [codes, setCodes] = useState<Record<string, string>>({});

  // Add form
  const [showAdd, setShowAdd] = useState(false);
  const [addNumber, setAddNumber] = useState("");
  const [addCapacity, setAddCapacity] = useState("");

  // Edit form
  const [editTable, setEditTable] = useState<Table | null>(null);
  const [editNumber, setEditNumber] = useState("");
  const [editCapacity, setEditCapacity] = useState("");

  const load = useCallback(() => {
    Promise.all([fetchAdminTables(), fetchAdminTurnover()])
      .then(([data, turnover]) => {
        setTables(data.tables);
        setEstimates(Object.fromEntries((turnover.tables as TurnoverEstimate[]).map((t) => [t.id, t])));
      })
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(load, [load]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg("");
    try {
      await addTable(parseInt(addNumber), parseInt(addCapacity));
      setAddNumber("");
      setAddCapacity("");
      setShowAdd(false);
      setMsg("Table added.");
      load();
    } catch (err: unknown) {
      setMsg(err instanceof Error ? err.message : "Failed to add table");
    }
  };

  const handleEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTable) return;
    setMsg("");
    try {
      await updateTable(editTable._id, parseInt(editNumber), parseInt(editCapacity), true);
      setEditTable(null);
      setMsg("Table updated.");
      load();
    } catch (err: unknown) {
      setMsg(err instanceof Error ? err.message : "Failed to update table");
    }
  };

  const handleDelete = async (id: string) => {
    if (!confirm("Delete this table?")) return;
    setMsg("");
    try {
      await deleteTable(id);
      setMsg("Table deleted.");
      load();
    } catch (err: unknown) {
      setMsg(err instanceof Error ? err.message : "Failed to delete table");
    }
  };

  const openEdit = (t: Table) => {
    setEditTable(t);
    setEditNumber(String(t.tableNumber));
    setEditCapacity(String(t.capacity));
  };

  const vacant = tables.filter((t) => t.isVacant).length;
  const occupied = tables.filter((t) => t.state === "OCCUPIED").length;
  const cleaning = tables.filter((t) => t.state === "CLEANING").length;

  const handleCode = async (id: string) => {
    try {
      const result = await issueAdminTableCode(id);
      setCodes((current) => ({ ...current, [id]: result.code }));
      setTimeout(() => setCodes((current) => {
        if (current[id] !== result.code) return current;
        const next = { ...current }; delete next[id]; return next;
      }), 5 * 60 * 1000);
    } catch (err: unknown) { setMsg(err instanceof Error ? err.message : "Failed to issue code"); }
  };

  const handleReady = async (id: string) => {
    try { await markAdminTableReady(id); setMsg("Table is ready."); load(); }
    catch (err: unknown) { setMsg(err instanceof Error ? err.message : "Failed to mark ready"); }
  };

  return (
    <AdminLayout>
      {msg && <div className={styles.successMsg}>{msg}</div>}
      {error && <div className={styles.errorMsg}>{error}</div>}

      {/* Live status */}
      <div className={styles.statsGrid}>
        <div className={styles.statCard}>
          <div className={styles.statIcon}>🪑</div>
          <div className={styles.statValue}>{tables.length}</div>
          <div className={styles.statLabel}>Total Tables</div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statIcon}>🟢</div>
          <div className={styles.statValue}>{vacant}</div>
          <div className={styles.statLabel}>Vacant</div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statIcon}>🔴</div>
          <div className={styles.statValue}>{occupied}</div>
          <div className={styles.statLabel}>Occupied</div>
        </div>
        <div className={styles.statCard}>
          <div className={styles.statIcon}>🧹</div>
          <div className={styles.statValue}>{cleaning}</div>
          <div className={styles.statLabel}>Cleaning</div>
        </div>
      </div>

      <div className={styles.sectionCard}>
        <div className={styles.sectionHeader}>
          <h2 className={styles.sectionTitle}>All Tables</h2>
          <button
            className={`${styles.btnSmall} ${styles.btnPrimary}`}
            onClick={() => setShowAdd(true)}
          >
            + Add Table
          </button>
        </div>

        {loading ? (
          <div className={styles.empty}><p>Loading tables…</p></div>
        ) : tables.length === 0 ? (
          <div className={styles.empty}>
            <div className={styles.emptyIcon}>🪑</div>
            <p>No tables configured yet.</p>
          </div>
        ) : (
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Table #</th>
                <th>Capacity</th>
                <th>Status</th>
                <th>Ready estimate</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {tables.map((t) => (
                <tr key={t._id}>
                  <td>{t.tableNumber}</td>
                  <td>{t.capacity} seats</td>
                  <td>
                    <span className={`${styles.badge} ${t.isVacant ? styles.badgeGreen : styles.badgeRed}`}>
                      {t.state}
                    </span>
                  </td>
                  <td>
                    {t.state === "AVAILABLE" ? "Now" : estimates[t._id] ? (
                      <span>
                        {new Date(estimates[t._id].estimatedReadyAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                        {` · ${estimates[t._id].minutesUntilReady} min`}
                        {estimates[t._id].alert ? " · Overdue" : ""}
                        <small style={{ display: "block" }}>{estimates[t._id].prediction.basis}</small>
                      </span>
                    ) : "—"}
                  </td>
                  <td>
                    <div className={styles.btnRow}>
                      <button
                        className={`${styles.btnSmall} ${styles.btnEdit}`}
                        onClick={() => openEdit(t)}
                        disabled={t.state !== "AVAILABLE"}
                      >
                        Edit
                      </button>
                      <button
                        className={`${styles.btnSmall} ${styles.btnDelete}`}
                        onClick={() => handleDelete(t._id)}
                        disabled={t.state !== "AVAILABLE"}
                      >
                        Delete
                      </button>
                      {t.state === "AVAILABLE" && <button className={`${styles.btnSmall} ${styles.btnPrimary}`} onClick={() => handleCode(t._id)}>Issue Code</button>}
                      {t.state === "CLEANING" && <button className={`${styles.btnSmall} ${styles.btnPrimary}`} onClick={() => handleReady(t._id)}>Mark Ready</button>}
                      {t.state === "AVAILABLE" && codes[t._id] && <strong>Code: {codes[t._id]}</strong>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Add Modal */}
      {showAdd && (
        <div className={styles.modalOverlay} onClick={() => setShowAdd(false)}>
          <div className={styles.modal} onClick={(e) => e.stopPropagation()}>
            <h3 className={styles.modalTitle}>Add Table</h3>
            <form onSubmit={handleAdd}>
              <div className={styles.formGrid}>
                <div className={styles.formField}>
                  <label className={styles.formLabel}>Table Number</label>
                  <input
                    className={styles.formInput}
                    type="number"
                    value={addNumber}
                    onChange={(e) => setAddNumber(e.target.value)}
                    placeholder="e.g. 1"
                    required
                  />
                </div>
                <div className={styles.formField}>
                  <label className={styles.formLabel}>Capacity</label>
                  <input
                    className={styles.formInput}
                    type="number"
                    value={addCapacity}
                    onChange={(e) => setAddCapacity(e.target.value)}
                    placeholder="e.g. 4"
                    required
                  />
                </div>
              </div>
              <div className={styles.modalActions}>
                <button type="button" className={styles.btnCancel} onClick={() => setShowAdd(false)}>
                  Cancel
                </button>
                <button type="submit" className={`${styles.btnSmall} ${styles.btnPrimary}`}>
                  Add Table
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Modal */}
      {editTable && (
        <div className={styles.modalOverlay} onClick={() => setEditTable(null)}>
          <div className={styles.modal} onClick={(e) => e.stopPropagation()}>
            <h3 className={styles.modalTitle}>Edit Table #{editTable.tableNumber}</h3>
            <form onSubmit={handleEdit}>
              <div className={styles.formGrid}>
                <div className={styles.formField}>
                  <label className={styles.formLabel}>Table Number</label>
                  <input
                    className={styles.formInput}
                    type="number"
                    value={editNumber}
                    onChange={(e) => setEditNumber(e.target.value)}
                    required
                  />
                </div>
                <div className={styles.formField}>
                  <label className={styles.formLabel}>Capacity</label>
                  <input
                    className={styles.formInput}
                    type="number"
                    value={editCapacity}
                    onChange={(e) => setEditCapacity(e.target.value)}
                    required
                  />
                </div>
              </div>
              <div className={styles.modalActions}>
                <button type="button" className={styles.btnCancel} onClick={() => setEditTable(null)}>
                  Cancel
                </button>
                <button type="submit" className={`${styles.btnSmall} ${styles.btnPrimary}`}>
                  Save Changes
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AdminLayout>
  );
}
