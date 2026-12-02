// src/app/api/payment-intents/route.ts
// Stores temporary hidden payment intent when user clicks "Pay via UPI"
// Never shown in Admin Pay Proofs — only used to auto-match when Bank/UPI notification arrives.

import { NextResponse } from "next/server";
import { prisma } from "@/superadmin/prisma/client";
import crypto from "crypto";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const id = (searchParams.get("id") || "").trim();

    if (!id) {
      return NextResponse.json({ error: "Missing intent id" }, { status: 400 });
    }

    const rows: Array<{ status: string }> = await prisma.$queryRawUnsafe(
      `SELECT "status" FROM "PaymentIntent" WHERE "id" = $1 LIMIT 1`,
      id
    );

    if (!rows || rows.length === 0) {
      return NextResponse.json({ status: "NOT_FOUND" });
    }

    return NextResponse.json(
      { status: rows[0].status },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch (error) {
    console.error("PaymentIntent status check error:", error);
    return NextResponse.json({ error: "Failed to check status" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const registrationNo = String(body.registrationNo || "").trim().toUpperCase();
    const studentName = String(body.studentName || "").trim();
    const schoolName = String(body.schoolName || "").trim();
    const emailId = String(body.emailId || "").trim().toLowerCase();
    const classGrade = String(body.classGrade || "").trim();
    const amount = String(body.amount || "2006.00").trim();

    if (!studentName || !emailId) {
      return NextResponse.json({ error: "Missing student details" }, { status: 400 });
    }

    const id = `pi_${crypto.randomBytes(10).toString("hex")}`;

    await prisma.$executeRawUnsafe(
      `INSERT INTO "PaymentIntent" ("id", "registrationNo", "studentName", "schoolName", "emailId", "classGrade", "amount", "status", "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'INITIATED', NOW())`,
      id,
      registrationNo,
      studentName,
      schoolName,
      emailId,
      classGrade,
      amount
    );

    return NextResponse.json({ success: true, intentId: id }, { status: 201 });
  } catch (error) {
    console.error("PaymentIntent error:", error);
    return NextResponse.json({ error: "Failed to record intent" }, { status: 500 });
  }
}
