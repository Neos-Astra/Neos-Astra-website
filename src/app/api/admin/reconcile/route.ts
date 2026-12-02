// src/app/api/admin/reconcile/route.ts
// Admin-only API for PaymentOrder history and manual/statement reconciliation.
// Only RECONCILED orders can record an official FeePayment (preventing premature course activation).

import { NextResponse } from "next/server";
import { prisma } from "@/superadmin/prisma/client";
import { auth } from "@/superadmin/auth";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const session = await auth();
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const statusFilter = (searchParams.get("status") || "ALL").toUpperCase();

    const orders: any[] =
      statusFilter === "ALL"
        ? await prisma.$queryRawUnsafe(
            `SELECT * FROM "PaymentOrder" ORDER BY "createdAt" DESC LIMIT 200`
          )
        : await prisma.$queryRawUnsafe(
            `SELECT * FROM "PaymentOrder" WHERE "status" = $1 ORDER BY "createdAt" DESC LIMIT 200`,
            statusFilter
          );

    const countsRows: Array<{ status: string; count: string | number }> =
      await prisma.$queryRawUnsafe(
        `SELECT "status", COUNT(*)::int AS count FROM "PaymentOrder" GROUP BY "status"`
      );

    const stats: Record<string, number> = {
      ALL: 0,
      PENDING: 0,
      OBSERVED: 0,
      RECONCILED: 0,
      FAILED: 0,
      EXPIRED: 0,
    };

    for (const row of countsRows) {
      const c = Number(row.count) || 0;
      stats[row.status] = c;
      stats.ALL += c;
    }

    return NextResponse.json({ orders, stats });
  } catch (error) {
    console.error("Admin reconcile GET error:", error);
    return NextResponse.json({ error: "Failed to load payment orders" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const session = await auth();
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json();
    const orderId = String(body.orderId || "").trim();
    const action = String(body.action || "").toUpperCase(); // RECONCILE | FAIL
    const utrNumber = String(body.utrNumber || "").trim();
    const notes = String(body.notes || "").trim();

    if (!orderId || !["RECONCILE", "FAIL"].includes(action)) {
      return NextResponse.json({ error: "Valid orderId and action (RECONCILE/FAIL) required." }, { status: 400 });
    }

    const rows: any[] = await prisma.$queryRawUnsafe(
      `SELECT * FROM "PaymentOrder" WHERE "orderId" = $1 LIMIT 1`,
      orderId
    );
    if (rows.length === 0) {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }

    const order = rows[0];
    if (order.status === "RECONCILED") {
      return NextResponse.json({ error: "Order is already reconciled." }, { status: 400 });
    }

    const reviewer = session.user.email || session.user.name || "admin";

    if (action === "FAIL") {
      await prisma.$executeRawUnsafe(
        `UPDATE "PaymentOrder"
         SET "status" = 'FAILED', "reconciledBy" = $1, "reconcileNotes" = $2, "updatedAt" = NOW()
         WHERE "id" = $3`,
        reviewer,
        notes || "Marked failed by admin",
        order.id
      );
      return NextResponse.json({ success: true, status: "FAILED" });
    }

    // RECONCILE: prevent duplicate UTR reuse
    const finalUtr = utrNumber || order.utrNumber || "";
    if (finalUtr) {
      const dupUtr: any[] = await prisma.$queryRawUnsafe(
        `SELECT "orderId" FROM "PaymentOrder" WHERE "utrNumber" = $1 AND "status" = 'RECONCILED' AND "id" != $2 LIMIT 1`,
        finalUtr,
        order.id
      );
      if (dupUtr.length > 0) {
        return NextResponse.json(
          { error: `UTR ${finalUtr} is already used by reconciled order ${dupUtr[0].orderId}` },
          { status: 400 }
        );
      }
    }

    await prisma.$executeRawUnsafe(
      `UPDATE "PaymentOrder"
       SET "status" = 'RECONCILED',
           "settlementState" = 'RECONCILED',
           "utrNumber" = COALESCE(NULLIF($1, ''), "utrNumber"),
           "reconciledAt" = NOW(),
           "reconciledBy" = $2,
           "reconcileNotes" = $3,
           "updatedAt" = NOW()
       WHERE "id" = $4`,
      finalUtr,
      reviewer,
      notes || "Reconciled against Bandhan Bank statement",
      order.id
    );

    return NextResponse.json({ success: true, status: "RECONCILED" });
  } catch (error) {
    console.error("Admin reconcile POST error:", error);
    return NextResponse.json({ error: "Reconciliation failed" }, { status: 500 });
  }
}
