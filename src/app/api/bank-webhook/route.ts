// src/app/api/bank-webhook/route.ts
// Receives real-time UPI / Bank payment notifications from MacroDroid
// Parses Amount, UTR, Payer Name, matches with recent PaymentIntent, and saves VERIFIED entry in DB.

import { NextResponse } from "next/server";
import { prisma } from "@/superadmin/prisma/client";
import crypto from "crypto";

export const dynamic = "force-dynamic";

function parseNotificationText(rawText: string) {
  const text = rawText.replace(/\s+/g, " ").trim();

  // 1. Extract Amount (e.g. ₹2,006.00, Rs. 2006, INR 1, paid ₹1.00, received Rs 500)
  let amountNum: number | null = null;
  const amtPatterns = [
    /(?:₹|rs\.?|inr)\s*([0-9,]+(?:\.[0-9]{1,2})?)/i,
    /([0-9,]+(?:\.[0-9]{1,2})?)\s*(?:₹|rs\.?|inr)/i,
  ];
  for (const pat of amtPatterns) {
    const m = text.match(pat);
    if (m && m[1]) {
      const parsed = parseFloat(m[1].replace(/,/g, ""));
      if (!isNaN(parsed) && parsed > 0) {
        amountNum = parsed;
        break;
      }
    }
  }

  // 2. Extract 12-digit UTR / UPI Ref No
  let utr = "";
  const utrExplicit = text.match(/(?:utr|ref(?:\s*no)?|txn(?:\s*id)?|upi\s*ref)[:\s#-]*([0-9]{12})/i);
  if (utrExplicit && utrExplicit[1]) {
    utr = utrExplicit[1];
  } else {
    const any12 = text.match(/\b([0-9]{12})\b/);
    if (any12 && any12[1]) {
      utr = any12[1];
    }
  }

  // 3. Extract Payer Name if mentioned (e.g. "from Rahul Sharma", "by Saraswati Jena")
  let payerName = "";
  const fromMatch = text.match(/(?:from|by)\s+([A-Za-z][A-Za-z\s.]{2,35}?)(?:\s+(?:on|via|to|for|at|ref|utr|upi|a\/c|using)|[.,]|$)/i);
  if (fromMatch && fromMatch[1]) {
    payerName = fromMatch[1].trim();
  }

  return { amountNum, utr, payerName, cleanText: text };
}

export async function POST(request: Request) {
  try {
    const expectedSecret = process.env.BANK_WEBHOOK_SECRET || "na_upi_sec_2026_x9k4m7p2";
    const headerSecret = request.headers.get("x-webhook-secret") || "";

    let body: any = {};
    try {
      body = await request.json();
    } catch {
      const txt = await request.text();
      body = { message: txt };
    }

    const providedSecret = headerSecret || body.secret || "";
    if (providedSecret !== expectedSecret) {
      return NextResponse.json({ error: "Unauthorized webhook secret" }, { status: 401 });
    }

    const rawMessage = [body.title, body.text, body.message, body.notification]
      .filter(Boolean)
      .join(" | ")
      .trim();

    if (!rawMessage) {
      return NextResponse.json({ error: "Empty notification payload" }, { status: 400 });
    }

    // Ignore outgoing/debit alerts if notification explicitly says debited/sent
    if (/\b(debited|sent to|paid to)\b/i.test(rawMessage) && !/\b(received|credited)\b/i.test(rawMessage)) {
      return NextResponse.json({ ignored: true, reason: "Outgoing/debit notification ignored" });
    }

    const { amountNum, utr, payerName, cleanText } = parseNotificationText(rawMessage);

    if (!amountNum) {
      return NextResponse.json({
        ignored: true,
        reason: "No payment amount found in notification",
        raw: cleanText,
      });
    }

    // Duplicate UTR guard
    if (utr) {
      const existingUtr = await prisma.paymentSubmission.findFirst({
        where: { utrNumber: utr },
      });
      if (existingUtr) {
        return NextResponse.json({
          success: true,
          duplicate: true,
          message: "UTR already recorded",
          id: existingUtr.id,
        });
      }
    }

    // 1. Also match any recent PENDING PaymentOrder (by exact amountPaise within 20 mins) -> mark OBSERVED
    const amountPaise = Math.round(amountNum * 100);
    const pendingOrders: Array<{ id: string; orderId: string; studentName: string }> =
      await prisma.$queryRawUnsafe(
        `SELECT "id", "orderId", "studentName"
         FROM "PaymentOrder"
         WHERE "status" = 'PENDING'
           AND "amountPaise" = $1
           AND "createdAt" >= NOW() - INTERVAL '20 minutes'
         ORDER BY "createdAt" DESC
         LIMIT 1`,
        amountPaise
      );

    if (pendingOrders.length > 0) {
      const po = pendingOrders[0];
      await prisma.$executeRawUnsafe(
        `UPDATE "PaymentOrder"
         SET "status" = 'OBSERVED',
             "settlementState" = 'NOT_RECONCILED',
             "utrNumber" = COALESCE(NULLIF($1, ''), "utrNumber"),
             "observedAt" = NOW(),
             "reconcileNotes" = $2,
             "updatedAt" = NOW()
         WHERE "id" = $3`,
        utr || "",
        `Auto-Observed via Bank/Gmail Alert${payerName ? ` (Payer: ${payerName})` : ""}`,
        po.id
      );
    }

    // 2. Find most recent INITIATED PaymentIntent within last 20 minutes matching the same amount
    const recentIntents: Array<{
      id: string;
      registrationNo: string;
      studentName: string;
      schoolName: string;
      emailId: string;
      classGrade: string;
      amount: string;
    }> = await prisma.$queryRawUnsafe(
      `SELECT "id", "registrationNo", "studentName", "schoolName", "emailId", "classGrade", "amount"
       FROM "PaymentIntent"
       WHERE "status" = 'INITIATED'
         AND "createdAt" >= NOW() - INTERVAL '20 minutes'
       ORDER BY "createdAt" DESC
       LIMIT 20`
    );

    const matchedIntent = recentIntents.find((intent) => {
      const intentAmt = parseFloat(String(intent.amount).replace(/[^0-9.]/g, ""));
      return !isNaN(intentAmt) && Math.abs(intentAmt - amountNum) < 0.01;
    });

    const submissionId = `ps_${crypto.randomBytes(10).toString("hex")}`;
    const amountStr = amountNum.toFixed(2);

    if (matchedIntent) {
      // Mark intent matched
      await prisma.$executeRawUnsafe(
        `UPDATE "PaymentIntent" SET "status" = 'MATCHED' WHERE "id" = $1`,
        matchedIntent.id
      );

      const regPrefix = matchedIntent.registrationNo ? `[${matchedIntent.registrationNo}] ` : "";
      const schoolDisplay = matchedIntent.classGrade
        ? `${matchedIntent.schoolName} (Class: ${matchedIntent.classGrade})`
        : matchedIntent.schoolName;
      const noteText = `${regPrefix}Auto-Verified via UPI Notification | ₹${amountStr}${payerName ? ` | Payer: ${payerName}` : ""}`;

      await prisma.$executeRawUnsafe(
        `INSERT INTO "PaymentSubmission" ("id", "registrationNo", "studentName", "schoolName", "emailId", "screenshotUrl", "utrNumber", "status", "adminNotes", "reviewedBy", "reviewedAt", "createdAt", "updatedAt")
         VALUES ($1, $2, $3, $4, $5, '/logo.jpg', $6, 'VERIFIED', $7, 'Auto-Webhook', NOW(), NOW(), NOW())`,
        submissionId,
        matchedIntent.registrationNo || "",
        matchedIntent.studentName,
        schoolDisplay,
        matchedIntent.emailId,
        utr || "",
        noteText
      );

      return NextResponse.json({
        success: true,
        matched: true,
        submissionId,
        studentName: matchedIntent.studentName,
        amount: amountStr,
        utr,
      });
    } else {
      // No recent intent found — still record the verified payment so nothing is lost
      const fallbackName = payerName || "Direct UPI Payment";
      const noteText = `Auto-Verified Direct UPI (No web intent) | ₹${amountStr} | Msg: ${cleanText.slice(0, 180)}`;

      await prisma.$executeRawUnsafe(
        `INSERT INTO "PaymentSubmission" ("id", "registrationNo", "studentName", "schoolName", "emailId", "screenshotUrl", "utrNumber", "status", "adminNotes", "reviewedBy", "reviewedAt", "createdAt", "updatedAt")
         VALUES ($1, '', $2, 'Direct UPI Payment', 'auto-upi@neosastra.com', '/logo.jpg', $3, 'VERIFIED', $4, 'Auto-Webhook', NOW(), NOW(), NOW())`,
        submissionId,
        fallbackName,
        utr || "",
        noteText
      );

      return NextResponse.json({
        success: true,
        matched: false,
        submissionId,
        payerName: fallbackName,
        amount: amountStr,
        utr,
      });
    }
  } catch (error) {
    console.error("Bank webhook error:", error);
    return NextResponse.json({ error: "Webhook processing failed" }, { status: 500 });
  }
}
