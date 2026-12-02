// src/app/api/youpi/order-event/route.ts
// Handles client lifecycle events: ABANDONED (tab closed via sendBeacon), CANCELLED, or UTR_CLAIMED.
// Never marks an order RECONCILED/PAID — only admin reconciliation can settle an order.

import { NextResponse } from "next/server";
import { prisma } from "@/superadmin/prisma/client";

export async function POST(request: Request) {
  try {
    let body: any = {};
    const text = await request.text();
    try {
      body = JSON.parse(text);
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }

    const orderId = String(body.orderId || "").trim();
    const event = String(body.event || "").toUpperCase();
    const utr = String(body.utrNumber || "").trim();

    if (!orderId || !event) {
      return NextResponse.json({ error: "orderId and event are required" }, { status: 400 });
    }

    const rows: Array<{ id: string; status: string }> = await prisma.$queryRawUnsafe(
      `SELECT "id", "status" FROM "PaymentOrder" WHERE "orderId" = $1 LIMIT 1`,
      orderId
    );

    if (rows.length === 0) {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }

    const order = rows[0];
    if (order.status === "RECONCILED") {
      return NextResponse.json({ success: true, status: "RECONCILED" });
    }

    if ((event === "ABANDONED" || event === "CANCELLED") && order.status === "PENDING") {
      const note =
        event === "ABANDONED"
          ? "Student closed/left the payment page before completing payment"
          : "Student cancelled the payment session";
      await prisma.$executeRawUnsafe(
        `UPDATE "PaymentOrder"
         SET "status" = 'FAILED', "reconcileNotes" = $1, "updatedAt" = NOW()
         WHERE "id" = $2 AND "status" = 'PENDING'`,
        note,
        order.id
      );
      return NextResponse.json({ success: true, status: "FAILED" });
    }

    if (event === "UTR_CLAIMED") {
      if (!/^[A-Za-z0-9]{8,22}$/.test(utr)) {
        return NextResponse.json(
          { error: "Please enter a valid 12-digit UPI UTR / Reference number." },
          { status: 400 }
        );
      }

      // Prevent duplicate UTR reuse across reconciled/observed orders
      const dup: Array<{ orderId: string }> = await prisma.$queryRawUnsafe(
        `SELECT "orderId" FROM "PaymentOrder" WHERE "utrNumber" = $1 AND "id" != $2 LIMIT 1`,
        utr,
        order.id
      );
      if (dup.length > 0) {
        return NextResponse.json(
          { error: `UTR ${utr} is already linked to order ${dup[0].orderId}` },
          { status: 400 }
        );
      }

      await prisma.$executeRawUnsafe(
        `UPDATE "PaymentOrder"
         SET "status" = 'OBSERVED',
             "settlementState" = 'NOT_RECONCILED',
             "utrNumber" = $1,
             "observedAt" = COALESCE("observedAt", NOW()),
             "reconcileNotes" = 'UTR claimed by student on /pay — verify in Bandhan Bank before reconciling',
             "updatedAt" = NOW()
         WHERE "id" = $2 AND "status" IN ('PENDING', 'FAILED', 'EXPIRED')`,
        utr,
        order.id
      );
      return NextResponse.json({ success: true, status: "OBSERVED" });
    }

    return NextResponse.json({ success: true, status: order.status });
  } catch (error) {
    console.error("Order event error:", error);
    return NextResponse.json({ error: "Failed to process order event" }, { status: 500 });
  }
}
