// src/app/api/youpi/create-order/route.ts
// Creates a server-authoritative PaymentOrder in PostgreSQL and initiates a YouPI-PG session.
// Never trusts client-supplied amounts.

import { NextResponse } from "next/server";
import { prisma } from "@/superadmin/prisma/client";
import { createYoupiPayment, isYoupiConfigured } from "@/lib/youpiClient";
import crypto from "crypto";

function parseRupees(val: string | number | null | undefined): number {
  if (!val) return 0;
  if (typeof val === "number") return val;
  return parseFloat(String(val).replace(/[^0-9.]/g, "")) || 0;
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const rawRegNo = String(body.registrationNo || "").trim().toUpperCase();

    if (!rawRegNo || rawRegNo === "NA-" || rawRegNo.length < 6) {
      return NextResponse.json(
        { error: "A valid Student Registration Number (e.g. NA-202600101) is required." },
        { status: 400 }
      );
    }

    const regNo = rawRegNo.startsWith("NA-") ? rawRegNo : `NA-${rawRegNo}`;

    // 1. Fetch student & authoritative fee from database
    const student = await prisma.enrollment.findUnique({
      where: { registrationNo: regNo },
      select: {
        id: true,
        registrationNo: true,
        studentName: true,
        studentEmail: true,
        studentPhone: true,
        school: true,
        classGrade: true,
        monthlyFee: true,
        admissionFee: true,
      },
    });

    if (!student) {
      return NextResponse.json(
        { error: `No enrolled student found for Registration No: ${regNo}` },
        { status: 404 }
      );
    }

    // Authoritative fee resolution from DB (fallback 2006 if unset)
    let feeRupees = parseRupees(student.monthlyFee);
    if (feeRupees <= 0) {
      feeRupees = parseRupees(student.admissionFee) || 2006;
    }
    const amountPaise = Math.round(feeRupees * 100);
    const amountRupeesStr = (amountPaise / 100).toFixed(2);

    // 2. Prevent duplicate active PENDING/OBSERVED orders for this student
    const existingActive: Array<{
      orderId: string;
      youpiPaymentId: string | null;
      amountPaise: number;
      checkoutUrl: string | null;
      upiUri: string | null;
      status: string;
      expiresAt: Date | null;
    }> = await prisma.$queryRawUnsafe(
      `SELECT "orderId", "youpiPaymentId", "amountPaise", "checkoutUrl", "upiUri", "status", "expiresAt"
       FROM "PaymentOrder"
       WHERE "registrationNo" = $1
         AND "status" IN ('PENDING', 'OBSERVED')
         AND ("expiresAt" IS NULL OR "expiresAt" > NOW())
       ORDER BY "createdAt" DESC
       LIMIT 1`,
      student.registrationNo
    );

    if (existingActive.length > 0) {
      const existing = existingActive[0];
      const amtStr = (existing.amountPaise / 100).toFixed(2);
      const merchantVpa = process.env.YOUPI_MERCHANT_VPA || "3451323a@bandhan";
      const payeeName = process.env.NEXT_PUBLIC_PAYEE_NAME || "Neos Astra";
      const safeUpiUri =
        existing.upiUri ||
        `upi://pay?pa=${encodeURIComponent(merchantVpa)}&pn=${encodeURIComponent(
          payeeName
        )}&am=${encodeURIComponent(amtStr)}&cu=INR&tn=${encodeURIComponent(
          `Neos Astra ${existing.orderId}`
        )}`;
      return NextResponse.json({
        orderId: existing.orderId,
        youpiPaymentId: existing.youpiPaymentId,
        amountPaise: existing.amountPaise,
        amountRupees: amtStr,
        checkoutUrl: existing.checkoutUrl,
        upiUri: safeUpiUri,
        status: existing.status,
        expiresAt: existing.expiresAt,
        reused: true,
      });
    }

    // 3. Create unique orderId (and optionally call external YouPI-PG if configured & reachable)
    const orderId = `NA-${student.registrationNo.replace(/^NA-/, "")}-${Date.now().toString(36).toUpperCase()}`;
    const origin = new URL(request.url).origin;
    const returnUrl = `${origin}/pay?orderId=${encodeURIComponent(orderId)}`;

    let youpiPaymentId: string | null = null;
    let checkoutUrl: string | null = null;
    let youpiUpiUri: string | null = null;
    let expiresAt = new Date(Date.now() + 5 * 60 * 1000);

    if (isYoupiConfigured()) {
      try {
        const youpiRes = await createYoupiPayment({
          orderId,
          amountRupees: amountRupeesStr,
          returnUrl,
          idempotencyKey: `idem_${orderId}`,
          customer: {
            phoneNumber: student.studentPhone || undefined,
            fullName: student.studentName,
          },
          metadata: {
            registrationNo: student.registrationNo,
            enrollmentId: student.id,
            studentName: student.studentName,
            school: student.school || "",
            classGrade: student.classGrade || "",
          },
        });
        youpiPaymentId = youpiRes.paymentId || null;
        checkoutUrl = youpiRes.checkoutUrl || null;
        youpiUpiUri = youpiRes.upiUri || null;
        if (youpiRes.expiresAt) {
          expiresAt = new Date(youpiRes.expiresAt);
        }
      } catch (youpiErr) {
        // Standalone Vercel + Supabase mode fallback when external YouPI-PG host is offline
        console.warn("YouPI-PG unreachable, using standalone Supabase PaymentOrder:", youpiErr);
      }
    }

    const id = `po_${crypto.randomBytes(10).toString("hex")}`;
    const merchantVpa = process.env.YOUPI_MERCHANT_VPA || "3451323a@bandhan";
    const payeeName = process.env.NEXT_PUBLIC_PAYEE_NAME || "Neos Astra";
    const fallbackUpiUri = `upi://pay?pa=${encodeURIComponent(
      merchantVpa
    )}&pn=${encodeURIComponent(payeeName)}&am=${encodeURIComponent(
      amountRupeesStr
    )}&cu=INR&tn=${encodeURIComponent(`Neos Astra ${orderId}`)}`;
    const finalUpiUri = youpiUpiUri || fallbackUpiUri;

    await prisma.$executeRawUnsafe(
      `INSERT INTO "PaymentOrder" (
        "id", "orderId", "registrationNo", "enrollmentId", "studentName", "studentEmail",
        "schoolName", "classGrade", "amountPaise", "youpiPaymentId", "checkoutUrl", "upiUri",
        "status", "settlementState", "expiresAt", "createdAt", "updatedAt"
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'PENDING', 'NOT_RECONCILED', $13, NOW(), NOW())`,
      id,
      orderId,
      student.registrationNo,
      student.id,
      student.studentName,
      student.studentEmail,
      student.school || "",
      student.classGrade || "",
      amountPaise,
      youpiPaymentId,
      checkoutUrl,
      finalUpiUri,
      expiresAt
    );

    return NextResponse.json(
      {
        orderId,
        youpiPaymentId,
        amountPaise,
        amountRupees: amountRupeesStr,
        checkoutUrl,
        upiUri: finalUpiUri,
        status: "PENDING",
        expiresAt: expiresAt.toISOString(),
      },
      { status: 201 }
    );
  } catch (error: any) {
    console.error("Create YouPI order error:", error);
    return NextResponse.json(
      { error: error?.message || "Failed to initiate YouPI-PG payment order." },
      { status: 500 }
    );
  }
}
