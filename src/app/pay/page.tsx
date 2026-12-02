"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import QRCode from "qrcode";
import {
  CreditCard,
  Building2,
  User,
  Mail,
  GraduationCap,
  Check,
  Smartphone,
  QrCode,
  ShieldCheck,
  AlertCircle,
  ExternalLink,
  Clock,
  Info,
  Fingerprint,
  Loader2,
  RefreshCw,
} from "lucide-react";

type OrderStatus = "PENDING" | "OBSERVED" | "RECONCILED" | "FAILED" | "EXPIRED";

interface ActiveOrder {
  orderId: string;
  youpiPaymentId: string | null;
  checkoutUrl: string | null;
  upiUri: string | null;
  amountRupees: string;
  status: OrderStatus;
  settlementState: string;
  utrNumber?: string | null;
  expiresAt?: string | null;
}

export default function YoupiStudentPaymentPage() {
  // Student lookup & details
  const [regNo, setRegNo] = useState("NA-");
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupFound, setLookupFound] = useState<boolean | null>(null);
  const [verifiedCourseInfo, setVerifiedCourseInfo] = useState<string | null>(null);

  const [studentName, setStudentName] = useState("");
  const [schoolName, setSchoolName] = useState("");
  const [emailId, setEmailId] = useState("");
  const [classGrade, setClassGrade] = useState("");
  const [serverAmount, setServerAmount] = useState("2006.00");

  // Order & Checkout UI state
  const [activeOrder, setActiveOrder] = useState<ActiveOrder | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [isMobileDevice, setIsMobileDevice] = useState(false);
  const [qrCodeDataUrl, setQrCodeDataUrl] = useState("");
  const [timeLeft, setTimeLeft] = useState(300); // 5:00 window synced with YouPI-PG
  const [utrInput, setUtrInput] = useState("");
  const [utrSubmitting, setUtrSubmitting] = useState(false);
  const [utrError, setUtrError] = useState("");

  // Detect mobile vs desktop
  useEffect(() => {
    const ua = navigator.userAgent || navigator.vendor || (window as any).opera || "";
    setIsMobileDevice(/android|iphone|ipad|ipod|blackberry|iemobile|opera mini/i.test(ua.toLowerCase()));
  }, []);

  // Registration No formatting
  const handleRegNoChange = (raw: string) => {
    let val = raw.toUpperCase();
    if (!val.startsWith("NA-") && !val.startsWith("NA")) {
      val = val.length === 0 ? "NA-" : `NA-${val.replace(/^NA-?/, "")}`;
    }
    setRegNo(val);
  };

  // Debounced student lookup from PostgreSQL
  useEffect(() => {
    const clean = regNo.trim().toUpperCase();
    if (clean.length < 6 || clean === "NA-") {
      setLookupFound(null);
      setVerifiedCourseInfo(null);
      return;
    }

    const timer = setTimeout(async () => {
      setLookupLoading(true);
      try {
        const res = await fetch(`/api/enrollments/lookup?regNo=${encodeURIComponent(clean)}`);
        const data = await res.json();
        if (res.ok && data.found && data.student) {
          setLookupFound(true);
          setVerifiedCourseInfo(data.student.courseTitle || data.student.school || "Enrolled Student");
          setStudentName(data.student.studentName || "");
          setSchoolName(data.student.school || "");
          setEmailId(data.student.studentEmail || "");
          setClassGrade(data.student.classGrade || "");
          const feeClean = String(data.student.monthlyFee || "").replace(/[^0-9.]/g, "");
          const feeNum = parseFloat(feeClean);
          setServerAmount(feeNum > 0 ? feeNum.toFixed(2) : "2006.00");
        } else {
          setLookupFound(false);
          setVerifiedCourseInfo(null);
        }
      } catch (err) {
        console.error("Student lookup error:", err);
        setLookupFound(false);
      } finally {
        setLookupLoading(false);
      }
    }, 300);

    return () => clearTimeout(timer);
  }, [regNo]);

  // Generate dynamic QR code when activeOrder is created
  useEffect(() => {
    if (!activeOrder) return;
    const qrTarget = activeOrder.upiUri || activeOrder.checkoutUrl;
    if (!qrTarget) return;

    QRCode.toDataURL(qrTarget, {
      width: 320,
      margin: 2,
      color: { dark: "#090C14", light: "#FFFFFF" },
      errorCorrectionLevel: "M",
    })
      .then((url) => setQrCodeDataUrl(url))
      .catch((err) => console.error("QR generation error:", err));
  }, [activeOrder?.upiUri, activeOrder?.checkoutUrl]);

  // Countdown timer synced with expiresAt
  useEffect(() => {
    if (!activeOrder || activeOrder.status !== "PENDING") return;
    const interval = setInterval(() => {
      if (activeOrder.expiresAt) {
        const diff = Math.max(0, Math.floor((new Date(activeOrder.expiresAt).getTime() - Date.now()) / 1000));
        setTimeLeft(diff);
      } else {
        setTimeLeft((prev) => (prev <= 1 ? 0 : prev - 1));
      }
    }, 1000);
    return () => clearInterval(interval);
  }, [activeOrder]);

  // Poll YouPI-PG order status every 3s
  useEffect(() => {
    if (!activeOrder || activeOrder.status !== "PENDING") return;
    const poll = setInterval(async () => {
      try {
        const res = await fetch(
          `/api/youpi/order-status?orderId=${encodeURIComponent(activeOrder.orderId)}`,
          { cache: "no-store" }
        );
        const data = await res.json();
        if (res.ok && data.status) {
          setActiveOrder((prev) =>
            prev
              ? {
                  ...prev,
                  status: data.status,
                  settlementState: data.settlementState || prev.settlementState,
                  utrNumber: data.utrNumber || prev.utrNumber,
                }
              : prev
          );
        }
      } catch {
        // Ignore transient polling errors
      }
    }, 3000);
    return () => clearInterval(poll);
  }, [activeOrder?.orderId, activeOrder?.status]);

  // Notify admin if student closes/cuts the tab while PENDING
  useEffect(() => {
    if (!activeOrder || activeOrder.status !== "PENDING") return;
    const handleLeave = () => {
      try {
        navigator.sendBeacon(
          "/api/youpi/order-event",
          JSON.stringify({ orderId: activeOrder.orderId, event: "ABANDONED" })
        );
      } catch {
        // Ignore beacon errors
      }
    };
    window.addEventListener("pagehide", handleLeave);
    return () => window.removeEventListener("pagehide", handleLeave);
  }, [activeOrder?.orderId, activeOrder?.status]);

  const handleSubmitUtrClaim = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeOrder) return;
    setUtrError("");
    const cleanUtr = utrInput.trim();
    if (!/^[A-Za-z0-9]{8,22}$/.test(cleanUtr)) {
      setUtrError("Please enter a valid 12-digit UPI UTR / Reference number.");
      return;
    }

    setUtrSubmitting(true);
    try {
      const res = await fetch("/api/youpi/order-event", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderId: activeOrder.orderId,
          event: "UTR_CLAIMED",
          utrNumber: cleanUtr,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setUtrError(data.error || "Could not submit UTR.");
        return;
      }
      setActiveOrder((prev) =>
        prev ? { ...prev, status: "OBSERVED", utrNumber: cleanUtr } : prev
      );
    } catch {
      setUtrError("Network error while submitting UTR.");
    } finally {
      setUtrSubmitting(false);
    }
  };

  const handleCancelOrder = async () => {
    if (!activeOrder) return;
    try {
      await fetch("/api/youpi/order-event", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId: activeOrder.orderId, event: "CANCELLED" }),
      });
    } catch {
      // Ignore
    }
    setActiveOrder(null);
    setUtrInput("");
    setUtrError("");
  };

  const formatTime = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  };

  // Create server-authoritative YouPI-PG order
  const handleCreateOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage("");

    const cleanRegNo = regNo.trim().toUpperCase();
    if (!lookupFound || cleanRegNo === "NA-" || cleanRegNo.length < 6) {
      setErrorMessage("Please enter a valid enrolled Student Registration Number (e.g. NA-202600101).");
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await fetch("/api/youpi/create-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ registrationNo: cleanRegNo }),
      });

      const data = await res.json();
      if (!res.ok) {
        setErrorMessage(data.error || "Unable to create YouPI-PG payment order.");
        return;
      }

      const initialSecs = data.expiresAt
        ? Math.max(0, Math.floor((new Date(data.expiresAt).getTime() - Date.now()) / 1000))
        : 300;
      setTimeLeft(initialSecs);

      setActiveOrder({
        orderId: data.orderId,
        youpiPaymentId: data.youpiPaymentId || null,
        checkoutUrl: data.checkoutUrl || null,
        upiUri: data.upiUri || null,
        amountRupees: data.amountRupees || serverAmount,
        status: data.status || "PENDING",
        settlementState: "NOT_RECONCILED",
        expiresAt: data.expiresAt || null,
      });

      if (isMobileDevice && data.upiUri) {
        window.location.href = data.upiUri;
      }
    } catch (err) {
      console.error("Create order error:", err);
      setErrorMessage("Could not connect to payment service. Please try again.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const displayAmount = `₹${Number(activeOrder?.amountRupees || serverAmount).toLocaleString("en-IN")}`;

  return (
    <div className="min-h-screen bg-[#090C14] text-[#F3F6FB] selection:bg-[#4DE8E0]/30 selection:text-[#4DE8E0]">
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div className="absolute -top-40 right-1/4 h-96 w-96 rounded-full bg-[#4DE8E0]/10 blur-[120px]" />
        <div className="absolute bottom-0 left-1/4 h-96 w-96 rounded-full bg-[#8B7CFF]/10 blur-[120px]" />
      </div>

      <main className="relative z-10 mx-auto max-w-2xl px-4 pt-28 pb-16 sm:pt-32 sm:pb-20">
        <div className="text-center mb-8">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#4DE8E0]/30 bg-[#4DE8E0]/10 px-3 py-1 text-xs font-medium text-[#4DE8E0] mb-3">
            <ShieldCheck className="h-3.5 w-3.5" />
            Direct Bandhan Bank UPI Checkout
          </span>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
            Student Fee Payment
          </h1>
          <p className="mt-2 text-xs sm:text-sm text-[#8891A8] max-w-md mx-auto">
            Enter your NEOS ASTRA Registration Number to fetch your verified fee and pay securely via UPI.
          </p>
        </div>

        {!activeOrder ? (
          <form
            onSubmit={handleCreateOrder}
            className="rounded-2xl border border-[#1D2436] bg-[#0F1420] p-6 sm:p-8 shadow-2xl space-y-5"
          >
            {errorMessage && (
              <div className="flex items-center gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-xs text-rose-300">
                <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
                <span>{errorMessage}</span>
              </div>
            )}

            {/* Registration Number */}
            <div className="rounded-xl border border-[#4DE8E0]/25 bg-[#4DE8E0]/5 p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <label className="flex items-center gap-1.5 text-xs font-semibold text-[#4DE8E0] uppercase tracking-wider">
                  <Fingerprint className="h-3.5 w-3.5" />
                  Student Registration No <span className="text-rose-400">*</span>
                </label>
                {lookupLoading && (
                  <span className="flex items-center gap-1 text-[11px] text-[#4DE8E0]">
                    <Loader2 className="h-3 w-3 animate-spin" /> Fetching...
                  </span>
                )}
              </div>

              <input
                type="text"
                value={regNo}
                onChange={(e) => handleRegNoChange(e.target.value)}
                placeholder="NA-202600101"
                required
                className="w-full rounded-xl border border-[#1D2436] bg-[#0A0D16] px-4 py-3 font-mono text-sm tracking-wider text-[#4DE8E0] placeholder-[#555E73] focus:border-[#4DE8E0] focus:outline-none"
              />

              {lookupFound === true && (
                <div className="flex items-center justify-between rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
                  <span className="flex items-center gap-1.5">
                    <Check className="h-4 w-4 text-emerald-400" />
                    Verified: <strong>{studentName}</strong> {verifiedCourseInfo ? `• ${verifiedCourseInfo}` : ""}
                  </span>
                </div>
              )}

              {lookupFound === false && regNo.trim().length >= 6 && (
                <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-300">
                  No enrolled student found for <strong>{regNo}</strong>. Please check your Registration Number.
                </div>
              )}
            </div>

            {/* Read-only verified student details */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="flex items-center gap-1.5 text-xs font-semibold text-[#8891A8] mb-1.5">
                  <User className="h-3.5 w-3.5 text-[#4DE8E0]" /> Student Name
                </label>
                <input
                  type="text"
                  value={studentName}
                  readOnly
                  placeholder="Auto-filled from database"
                  className="w-full rounded-xl border border-[#1D2436] bg-[#0A0D16] px-4 py-2.5 text-sm text-[#F3F6FB] placeholder-[#555E73]"
                />
              </div>

              <div>
                <label className="flex items-center gap-1.5 text-xs font-semibold text-[#8891A8] mb-1.5">
                  <Building2 className="h-3.5 w-3.5 text-[#8B7CFF]" /> School
                </label>
                <input
                  type="text"
                  value={schoolName}
                  readOnly
                  placeholder="Auto-filled from database"
                  className="w-full rounded-xl border border-[#1D2436] bg-[#0A0D16] px-4 py-2.5 text-sm text-[#F3F6FB] placeholder-[#555E73]"
                />
              </div>

              <div>
                <label className="flex items-center gap-1.5 text-xs font-semibold text-[#8891A8] mb-1.5">
                  <Mail className="h-3.5 w-3.5 text-[#4ADE80]" /> Email ID
                </label>
                <input
                  type="email"
                  value={emailId}
                  readOnly
                  placeholder="Auto-filled from database"
                  className="w-full rounded-xl border border-[#1D2436] bg-[#0A0D16] px-4 py-2.5 text-sm text-[#F3F6FB] placeholder-[#555E73]"
                />
              </div>

              <div>
                <label className="flex items-center gap-1.5 text-xs font-semibold text-[#8891A8] mb-1.5">
                  <GraduationCap className="h-3.5 w-3.5 text-[#FACC15]" /> Class
                </label>
                <input
                  type="text"
                  value={classGrade}
                  readOnly
                  placeholder="Auto-filled from database"
                  className="w-full rounded-xl border border-[#1D2436] bg-[#0A0D16] px-4 py-2.5 text-sm text-[#F3F6FB] placeholder-[#555E73]"
                />
              </div>
            </div>

            {/* Server-Authoritative Fee Summary */}
            <div className="rounded-xl border border-[#1D2436] bg-[#0A0D16] p-4 space-y-2.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-[#8891A8]">Company</span>
                <span className="font-bold text-[#F3F6FB]">Neos Astra</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#8891A8]">Gateway</span>
                <span className="font-semibold text-[#4DE8E0] inline-flex items-center gap-1">
                  <CreditCard className="h-3.5 w-3.5" /> YouPI-PG (Direct Bank UPI)
                </span>
              </div>
              <div className="flex items-center justify-between border-t border-[#1D2436] pt-2.5">
                <span className="font-bold text-[#F3F6FB]">Payable Course Fee (Verified)</span>
                <span className="text-lg font-black text-[#4DE8E0]">{displayAmount}</span>
              </div>
            </div>

            <button
              type="submit"
              disabled={isSubmitting || !lookupFound}
              className="w-full rounded-xl bg-gradient-to-r from-[#4DE8E0] via-[#5EEAD4] to-[#8B7CFF] px-6 py-4 text-sm sm:text-base font-bold text-[#090C14] transition-all hover:opacity-95 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="h-5 w-5 animate-spin" /> Creating Payment Order...
                </>
              ) : (
                <>
                  <Smartphone className="h-5 w-5" /> Pay {displayAmount} via UPI
                </>
              )}
            </button>
          </form>
        ) : (
          /* ================= STEP 2: YOUPI-PG DYNAMIC ORDER CHECKOUT ================= */
          <div className="rounded-2xl border border-[#1D2436] bg-[#0F1420] p-6 sm:p-8 shadow-2xl space-y-6">
            {/* Status Banner */}
            {activeOrder.status === "RECONCILED" ? (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-5 text-center">
                <ShieldCheck className="h-10 w-10 text-emerald-400 mx-auto mb-2" />
                <h2 className="text-base font-bold text-emerald-300">
                  Payment Reconciled &amp; Verified!
                </h2>
                <p className="mt-1 text-xs text-[#8891A8]">
                  Order <span className="font-mono text-[#F3F6FB]">{activeOrder.orderId}</span> ({displayAmount}) has been reconciled against bank records.
                </p>
              </div>
            ) : activeOrder.status === "OBSERVED" ? (
              <div className="rounded-xl border border-cyan-500/30 bg-cyan-500/10 p-5 text-center">
                <Clock className="h-10 w-10 text-cyan-400 mx-auto mb-2 animate-pulse" />
                <h2 className="text-base font-bold text-cyan-300">
                  Payment Observed — Awaiting Bank Reconciliation
                </h2>
                <p className="mt-1 text-xs text-[#8891A8]">
                  Order <span className="font-mono text-[#F3F6FB]">{activeOrder.orderId}</span> was detected by our banking observer. Final status updates after Bandhan Bank statement reconciliation.
                </p>
              </div>
            ) : activeOrder.status === "FAILED" || activeOrder.status === "EXPIRED" || timeLeft === 0 ? (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 p-5 text-center space-y-3">
                <AlertCircle className="h-10 w-10 text-rose-400 mx-auto" />
                <h2 className="text-base font-bold text-rose-300">
                  Payment Session {activeOrder.status === "FAILED" ? "Failed" : "Expired"}
                </h2>
                <button
                  type="button"
                  onClick={() => setActiveOrder(null)}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#4DE8E0] px-5 py-2.5 text-xs font-bold text-[#090C14] cursor-pointer"
                >
                  <RefreshCw className="h-3.5 w-3.5" /> Start New Payment Order
                </button>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between rounded-xl border border-[#4DE8E0]/30 bg-[#4DE8E0]/5 px-4 py-3 text-xs">
                  <span className="flex items-center gap-2 font-semibold text-[#4DE8E0]">
                    <Clock className="h-4 w-4" /> Order Valid For
                  </span>
                  <span className="font-mono text-sm font-bold text-[#4DE8E0]">
                    {formatTime(timeLeft)}
                  </span>
                </div>

                {/* Order Summary */}
                <div className="rounded-xl border border-[#1D2436] bg-[#0A0D16] p-4 text-xs space-y-2">
                  <div className="flex justify-between">
                    <span className="text-[#8891A8]">Order ID:</span>
                    <span className="font-mono font-bold text-[#4DE8E0]">{activeOrder.orderId}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#8891A8]">Student:</span>
                    <span className="font-semibold text-[#F3F6FB]">
                      {studentName} ({regNo})
                    </span>
                  </div>
                  <div className="flex justify-between border-t border-[#1D2436] pt-2">
                    <span className="text-[#8891A8]">Payable Amount:</span>
                    <span className="font-bold text-[#4DE8E0]">{displayAmount}</span>
                  </div>
                </div>

                {/* QR & Checkout Portal */}
                <div className="rounded-xl border border-[#1D2436] bg-[#0A0D16] p-5 text-center space-y-4">
                  <div className="flex items-center justify-center gap-2 text-xs font-semibold text-[#4DE8E0]">
                    <QrCode className="h-4 w-4" /> Scan UPI QR to Pay ({displayAmount})
                  </div>

                  {qrCodeDataUrl && (
                    <div className="inline-block rounded-2xl bg-white p-3 shadow-lg">
                      <img
                        src={qrCodeDataUrl}
                        alt="YouPI-PG Dynamic UPI QR"
                        className="h-56 w-56 sm:h-64 sm:w-64 object-contain mx-auto"
                      />
                    </div>
                  )}

                  <div className="flex flex-col sm:flex-row gap-2.5 pt-2">
                    {isMobileDevice && activeOrder.upiUri && (
                      <a
                        href={activeOrder.upiUri}
                        className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-[#4DE8E0] px-4 py-3 text-xs font-bold text-[#090C14]"
                      >
                        <Smartphone className="h-4 w-4" /> Open UPI App
                      </a>
                    )}
                    {activeOrder.checkoutUrl && (
                      <a
                        href={activeOrder.checkoutUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl border border-[#4DE8E0]/40 bg-[#4DE8E0]/10 px-4 py-3 text-xs font-bold text-[#4DE8E0] hover:bg-[#4DE8E0] hover:text-[#090C14] transition-colors"
                      >
                        <ExternalLink className="h-4 w-4" /> Open YouPI-PG Checkout
                      </a>
                    )}
                  </div>

                  <p className="text-[11px] text-[#8891A8] flex items-center justify-center gap-1.5">
                    <Loader2 className="h-3 w-3 animate-spin text-[#4DE8E0]" />
                    Listening for payment confirmation... Do not close this tab while paying.
                  </p>
                </div>

                {/* Live Reminder & UTR Claim / Cancel */}
                <form
                  onSubmit={handleSubmitUtrClaim}
                  className="rounded-xl border border-[#1D2436] bg-[#0A0D16] p-4 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-[#F3F6FB]">
                      Completed UPI Payment?
                    </span>
                    <span className="text-[10px] font-mono text-amber-300">
                      Time Left: {formatTime(timeLeft)}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#8891A8]">
                    Enter your 12-digit UPI Ref / UTR number below so our admin can verify &amp; reconcile immediately:
                  </p>

                  {utrError && (
                    <div className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
                      {utrError}
                    </div>
                  )}

                  <input
                    type="text"
                    value={utrInput}
                    onChange={(e) => setUtrInput(e.target.value)}
                    placeholder="Enter 12-digit UTR / Ref No (e.g. 320445885315)"
                    className="w-full rounded-xl border border-[#1D2436] bg-[#0F1420] px-3.5 py-2.5 text-xs font-mono text-[#F3F6FB] placeholder-[#555E73] focus:border-[#4DE8E0] focus:outline-none"
                  />

                  <div className="flex flex-col sm:flex-row gap-2.5">
                    <button
                      type="button"
                      onClick={handleCancelOrder}
                      className="sm:w-1/3 rounded-xl border border-rose-500/30 bg-rose-500/10 py-2.5 text-xs font-semibold text-rose-300 hover:bg-rose-500/20 cursor-pointer"
                    >
                      Cancel Payment
                    </button>
                    <button
                      type="submit"
                      disabled={utrSubmitting}
                      className="sm:w-2/3 rounded-xl bg-[#4DE8E0] py-2.5 text-xs font-bold text-[#090C14] hover:opacity-90 cursor-pointer disabled:opacity-50"
                    >
                      {utrSubmitting ? "Submitting..." : "I Have Paid — Submit 12-Digit UTR"}
                    </button>
                  </div>
                </form>
              </>
            )}

            <div className="rounded-xl border border-[#1D2436] bg-[#0A0D16] p-4 text-[11px] text-[#8891A8] space-y-1.5">
              <div className="flex items-center gap-1.5 text-amber-300 font-semibold">
                <Info className="h-3.5 w-3.5 shrink-0" /> Settlement Notice:
              </div>
              <p>
                Payments are monitored by YouPI-PG observers and finalized only after Bandhan Bank statement reconciliation.
              </p>
            </div>

            <div className="text-center">
              <Link href="/" className="text-xs text-[#8891A8] hover:text-[#4DE8E0]">
                ← Return to Neos Astra Home
              </Link>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
