// src/app/api/youpi/order-status/route.ts
// Polled by /pay checkout UI to display real-time order state.

import { NextResponse } from "next/server";
import { prisma } from "@/superadmin/prisma/client";
import { getYoupiPayment } from "@/lib/youpiClient";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const orderId = (searchParams.get("orderId") || "").trim();

    if (!orderId) {
      return NextResponse.json({ error: "orderId is required" }, { status: 400 });
    }

    const rows: Array<{
      id: string;
      orderId: string;
      registrationNo: string;
      studentName: string;
      amountPaise: number;
      youpiPaymentId: string | null;
      status: string;
      settlementState: string;
      utrNumber: string | null;
      expiresAt: Date | null;
    }> = await prisma.$queryRawUnsafe(
      `SELECT "id", "orderId", "registrationNo", "studentName", "amountPaise",
              "youpiPaymentId", "status", "settlementState", "utrNumber", "expiresAt"
       FROM "PaymentOrder"
       WHERE "orderId" = $1
       LIMIT 1`,
      orderId
    );

    if (rows.length === 0) {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }

    const order = rows[0];

    // Auto-expire standalone PENDING orders once expiresAt passes
    if (order.status === "PENDING" && order.expiresAt && new Date(order.expiresAt) <= new Date()) {
      await prisma.$executeRawUnsafe(
        `UPDATE "PaymentOrder" SET "status" = 'EXPIRED', "updatedAt" = NOW() WHERE "id" = $1 AND "status" = 'PENDING'`,
        order.id
      );
      order.status = "EXPIRED";
    }

    // If still PENDING and linked to external YouPI-PG, optionally refresh status
    if (order.status === "PENDING" && order.youpiPaymentId) {
      try {
        const remote = await getYoupiPayment(order.youpiPaymentId);
        const remoteStatus = String(remote.status || "").toUpperCase();
        if (remoteStatus === "EXPIRED" || remoteStatus === "FAILED" || remoteStatus === "CANCELLED") {
          const mapped = remoteStatus === "EXPIRED" ? "EXPIRED" : "FAILED";
          await prisma.$executeRawUnsafe(
            `UPDATE "PaymentOrder" SET "status" = $1, "updatedAt" = NOW() WHERE "id" = $2 AND "status" = 'PENDING'`,
            mapped,
            order.id
          );
          order.status = mapped;
        }
      } catch {
        // Ignore transient gateway query errors; webhook remains primary
      }
    }

    return NextResponse.json(
      {
        orderId: order.orderId,
        registrationNo: order.registrationNo,
        studentName: order.studentName,
        amountPaise: order.amountPaise,
        status: order.status,
        settlementState: order.settlementState,
        utrNumber: order.utrNumber,
        expiresAt: order.expiresAt,
      },
      { headers: { "Cache-Control": "no-store, max-age=0" } }
    );
  } catch (error) {
    console.error("Order status check error:", error);
    return NextResponse.json({ error: "Failed to fetch order status" }, { status: 500 });
  }
}
