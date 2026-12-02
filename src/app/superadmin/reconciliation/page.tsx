"use client";

import { useState, useEffect, useMemo } from "react";
import AdminShell from "@/app/components/AdminShell";
import {
  ShieldCheck,
  Clock,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  RefreshCw,
  Search,
  Eye,
} from "lucide-react";

interface PaymentOrder {
  id: string;
  orderId: string;
  registrationNo: string;
  studentName: string;
  studentEmail: string;
  schoolName: string;
  classGrade: string;
  amountPaise: number;
  youpiPaymentId: string | null;
  utrNumber: string | null;
  status: "PENDING" | "OBSERVED" | "RECONCILED" | "FAILED" | "EXPIRED";
  settlementState: string;
  observedAt: string | null;
  reconciledAt: string | null;
  reconciledBy: string | null;
  reconcileNotes: string | null;
  createdAt: string;
}

const STATUS_BADGES: Record<string, string> = {
  PENDING: "bg-slate-500/15 text-slate-300 border-slate-500/30",
  OBSERVED: "bg-cyan-500/15 text-cyan-300 border-cyan-500/30",
  RECONCILED: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  FAILED: "bg-rose-500/15 text-rose-300 border-rose-500/30",
  EXPIRED: "bg-amber-500/15 text-amber-300 border-amber-500/30",
};

export default function ReconciliationPage() {
  const [orders, setOrders] = useState<PaymentOrder[]>([]);
  const [stats, setStats] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState("OBSERVED");
  const [search, setSearch] = useState("");
  const [reconcilingOrder, setReconcilingOrder] = useState<PaymentOrder | null>(null);
  const [utrInput, setUtrInput] = useState("");
  const [notesInput, setNotesInput] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const fetchOrders = async (showLoader = false) => {
    if (showLoader) setLoading(true);
    try {
      const res = await fetch(`/api/admin/reconcile?status=${activeTab}`, { cache: "no-store" });
      const data = await res.json();
      if (res.ok) {
        setOrders(data.orders || []);
        setStats(data.stats || {});
      }
    } catch (err) {
      console.error("Failed to fetch orders:", err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchOrders(true);
    const interval = setInterval(() => fetchOrders(false), 5000);
    return () => clearInterval(interval);
  }, [activeTab]);

  const filtered = useMemo(() => {
    if (!search.trim()) return orders;
    const q = search.toLowerCase();
    return orders.filter(
      (o) =>
        o.orderId.toLowerCase().includes(q) ||
        o.registrationNo.toLowerCase().includes(q) ||
        o.studentName.toLowerCase().includes(q) ||
        (o.utrNumber && o.utrNumber.toLowerCase().includes(q))
    );
  }, [orders, search]);

  const handleAction = async (orderId: string, action: "RECONCILE" | "FAIL") => {
    setSubmitting(true);
    try {
      const res = await fetch("/api/admin/reconcile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderId,
          action,
          utrNumber: utrInput.trim(),
          notes: notesInput.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        alert(data.error || "Action failed");
        return;
      }
      setReconcilingOrder(null);
      setUtrInput("");
      setNotesInput("");
      await fetchOrders(false);
    } catch (err) {
      console.error(err);
      alert("Network error");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AdminShell title="Payment History & Reconciliation">
      <div className="space-y-6">
        {/* Safety Notice */}
        <div className="flex items-start gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-xs text-amber-200">
          <AlertTriangle className="h-5 w-5 shrink-0 text-amber-400 mt-0.5" />
          <div>
            <p className="font-bold text-amber-300">Settlement Verification Policy</p>
            <p className="mt-0.5 text-amber-200/80">
              <strong>OBSERVED</strong> orders were detected via SMS/Gmail/Notification observers and are{" "}
              <strong>NOT</strong> final bank settlement. Always verify the 12-digit UTR &amp; amount in your Bandhan Bank statement before clicking <strong>Reconcile</strong>.
            </p>
          </div>
        </div>

        {/* Stats Row */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {["ALL", "PENDING", "OBSERVED", "RECONCILED", "FAILED", "EXPIRED"].map((st) => (
            <button
              key={st}
              onClick={() => setActiveTab(st)}
              className={`rounded-xl border p-3.5 text-left transition-all cursor-pointer ${
                activeTab === st
                  ? "border-[#4DE8E0] bg-[#4DE8E0]/10"
                  : "border-[#1D2436] bg-[#0F1420] hover:border-[#2E3852]"
              }`}
            >
              <p className="text-[11px] font-semibold text-[#8891A8]">{st}</p>
              <p className="mt-1 text-xl font-black text-[#F3F6FB]">{stats[st] || 0}</p>
            </button>
          ))}
        </div>

        {/* Search & Refresh */}
        <div className="flex flex-col sm:flex-row gap-3 justify-between">
          <div className="relative flex-1 max-w-md">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[#555E73]" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search Order ID, NA-RegNo, Student Name, UTR..."
              className="w-full rounded-xl border border-[#1D2436] bg-[#0F1420] pl-10 pr-4 py-2.5 text-xs text-[#F3F6FB] placeholder-[#555E73] focus:border-[#4DE8E0] focus:outline-none"
            />
          </div>
          <button
            onClick={() => fetchOrders(true)}
            className="inline-flex items-center gap-2 rounded-xl border border-[#1D2436] bg-[#0F1420] px-4 py-2.5 text-xs font-semibold text-[#F3F6FB] hover:border-[#4DE8E0] cursor-pointer"
          >
            <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
            Live Sync (5s)
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>

        {/* Live Active Viewers Banner (PENDING orders currently on /pay) */}
        {(stats.PENDING || 0) > 0 && (
          <div className="flex items-center justify-between rounded-xl border border-[#4DE8E0]/30 bg-[#4DE8E0]/5 px-4 py-2.5 text-xs">
            <span className="flex items-center gap-2 text-[#4DE8E0] font-semibold">
              <span className="h-2 w-2 rounded-full bg-[#4DE8E0] animate-ping" />
              {stats.PENDING} student{stats.PENDING > 1 ? "s" : ""} currently viewing the /pay QR checkout
            </span>
            <button
              onClick={() => setActiveTab("PENDING")}
              className="text-[11px] font-bold text-[#4DE8E0] underline cursor-pointer"
            >
              View Live
            </button>
          </div>
        )}

        {/* Orders Table */}
        <div className="rounded-2xl border border-[#1D2436] bg-[#0F1420] overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#1D2436] bg-[#090C14] text-[#8891A8] uppercase text-[11px]">
              <tr>
                <th className="px-4 py-3">Order &amp; Reg No</th>
                <th className="px-4 py-3">Student</th>
                <th className="px-4 py-3">Amount</th>
                <th className="px-4 py-3">UTR / Ref</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Created</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1D2436]">
              {loading ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-[#8891A8]">
                    Loading payment orders...
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-[#8891A8]">
                    No payment orders found.
                  </td>
                </tr>
              ) : (
                filtered.map((o) => (
                  <tr key={o.id} className="hover:bg-[#151B2B]/60">
                    <td className="px-4 py-3">
                      <div className="font-mono font-bold text-[#4DE8E0]">{o.registrationNo}</div>
                      <div className="font-mono text-[10px] text-[#8891A8]">{o.orderId}</div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-[#F3F6FB]">{o.studentName}</div>
                      <div className="text-[11px] text-[#8891A8]">{o.studentEmail}</div>
                    </td>
                    <td className="px-4 py-3 font-bold text-[#F3F6FB]">
                      ₹{(o.amountPaise / 100).toLocaleString("en-IN")}
                    </td>
                    <td className="px-4 py-3 font-mono text-[#8891A8]">
                      {o.utrNumber || "—"}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${
                          STATUS_BADGES[o.status] || STATUS_BADGES.PENDING
                        }`}
                      >
                        {o.status}
                      </span>
                      {o.reconcileNotes && (
                        <div className="mt-1 text-[10px] text-[#8891A8] max-w-[200px] truncate" title={o.reconcileNotes}>
                          {o.reconcileNotes}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-[#8891A8]">
                      {new Date(o.createdAt).toLocaleString("en-IN")}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {o.status !== "RECONCILED" ? (
                        <button
                          onClick={() => {
                            setReconcilingOrder(o);
                            setUtrInput(o.utrNumber || "");
                            setNotesInput(o.reconcileNotes || "");
                          }}
                          className="inline-flex items-center gap-1 rounded-lg bg-[#4DE8E0]/15 border border-[#4DE8E0]/30 px-3 py-1.5 text-[11px] font-bold text-[#4DE8E0] hover:bg-[#4DE8E0] hover:text-[#090C14] transition-colors cursor-pointer"
                        >
                          <Eye className="h-3 w-3" /> Review
                        </button>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400 font-semibold">
                          <CheckCircle2 className="h-3.5 w-3.5" /> Settled
                        </span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Review / Reconcile Modal */}
      {reconcilingOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-2xl border border-[#1D2436] bg-[#0F1420] p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-[#1D2436] pb-3">
              <div>
                <h3 className="text-base font-bold text-[#F3F6FB]">Reconcile Payment Order</h3>
                <p className="text-xs font-mono text-[#4DE8E0]">{reconcilingOrder.orderId}</p>
              </div>
              <button
                onClick={() => setReconcilingOrder(null)}
                className="text-[#8891A8] hover:text-white text-xs cursor-pointer"
              >
                Close
              </button>
            </div>

            <div className="rounded-xl border border-[#1D2436] bg-[#090C14] p-3.5 text-xs space-y-1.5">
              <div className="flex justify-between">
                <span className="text-[#8891A8]">Student:</span>
                <span className="font-bold text-[#F3F6FB]">
                  {reconcilingOrder.studentName} ({reconcilingOrder.registrationNo})
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#8891A8]">Expected Amount:</span>
                <span className="font-bold text-[#4DE8E0]">
                  ₹{(reconcilingOrder.amountPaise / 100).toLocaleString("en-IN")}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#8891A8]">Current Status:</span>
                <span className="font-bold text-[#F3F6FB]">{reconcilingOrder.status}</span>
              </div>
            </div>

            <div>
              <label className="block text-xs text-[#8891A8] mb-1">
                Verified 12-Digit UTR (from Bandhan Bank Statement)
              </label>
              <input
                type="text"
                value={utrInput}
                onChange={(e) => setUtrInput(e.target.value)}
                placeholder="e.g. 320445885315"
                className="w-full rounded-xl border border-[#1D2436] bg-[#090C14] px-3.5 py-2.5 text-xs font-mono text-[#F3F6FB] focus:border-[#4DE8E0] focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs text-[#8891A8] mb-1">Reconciliation Notes</label>
              <input
                type="text"
                value={notesInput}
                onChange={(e) => setNotesInput(e.target.value)}
                placeholder="Verified in Bandhan Merchant statement"
                className="w-full rounded-xl border border-[#1D2436] bg-[#090C14] px-3.5 py-2.5 text-xs text-[#F3F6FB] focus:border-[#4DE8E0] focus:outline-none"
              />
            </div>

            <div className="flex gap-2.5 pt-2">
              <button
                disabled={submitting}
                onClick={() => handleAction(reconcilingOrder.orderId, "FAIL")}
                className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 py-2.5 text-xs font-bold text-rose-300 hover:bg-rose-500/20 cursor-pointer disabled:opacity-50"
              >
                <XCircle className="h-4 w-4" /> Mark Failed
              </button>
              <button
                disabled={submitting}
                onClick={() => handleAction(reconcilingOrder.orderId, "RECONCILE")}
                className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-400 py-2.5 text-xs font-bold text-[#090C14] hover:opacity-90 cursor-pointer disabled:opacity-50"
              >
                <ShieldCheck className="h-4 w-4" /> Confirm Reconciled
              </button>
            </div>
          </div>
        </div>
      )}
    </AdminShell>
  );
}
