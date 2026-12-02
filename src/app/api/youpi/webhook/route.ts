// src/app/api/youpi/webhook/route.ts
// Receives signed server-to-server webhooks from YouPI-PG.
// Enforces raw-body HMAC-SHA256 verification, delivery-id idempotency, amount matching,
// and strict separation between OBSERVED (not settled) and RECONCILED (statement verified).

import { NextResponse } from "next/server";
import { prisma } from "@/superadmin/prisma/client";
import { verifyYoupiWebhookSignature } from "@/lib/youpiClient";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const rawBody = await request.text();
    const signature = request.headers.get("x-gateway-signature");

    if (!verifyYoupiWebhookSignature(rawBody, signature)) {
      return NextResponse.json({ error: "Invalid webhook signature" }, { status: 401 });
    }

    const payload = JSON.parse(rawBody);
    const eventType = String(
      payload.event || request.headers.get("x-gateway-event") || ""
    ).toUpperCase();
    const deliveryId = String(
      request.headers.get("x-gateway-delivery-id") || payload.deliveryId || ""
    ).trim();
    const orderId = String(payload.orderId || "").trim();
    const paymentId = String(payload.paymentId || "").trim();
    const utr = String(payload.utr || payload.bankRef || "").trim();
    const settlementState = String(payload.settlementState || "NOT_RECONCILED").toUpperCase();

    if (!orderId && !paymentId) {
      return NextResponse.json({ error: "Missing orderId or paymentId" }, { status: 400 });
    }

    // 1. Idempotency check by deliveryId
    if (deliveryId) {
      const seen: Array<{ id: string }> = await prisma.$queryRawUnsafe(
        `SELECT "id" FROM "PaymentOrder" WHERE "webhookDeliveryId" = $1 LIMIT 1`,
        deliveryId
      );
      if (seen.length > 0) {
        return NextResponse.json({ received: true, duplicate: true });
      }
    }

    // 2. Find matching PaymentOrder
    const orders: Array<{
      id: string;
      orderId: string;
      amountPaise: number;
      status: string;
      settlementState: string;
    }> = await prisma.$queryRawUnsafe(
      `SELECT "id", "orderId", "amountPaise", "status", "settlementState"
       FROM "PaymentOrder"
       WHERE "orderId" = $1 OR "youpiPaymentId" = $2
       LIMIT 1`,
      orderId,
      paymentId
    );

    if (orders.length === 0) {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }

    const order = orders[0];

    // 3. Validate amount if provided
    if (payload.amountPaise !== undefined && Number(payload.amountPaise) !== order.amountPaise) {
      console.warn("Webhook amount mismatch:", {
        expected: order.amountPaise,
        received: payload.amountPaise,
        orderId: order.orderId,
      });
      return NextResponse.json({ error: "Amount mismatch" }, { status: 400 });
    }

    // 4. Never downgrade an already RECONCILED order
    if (order.status === "RECONCILED") {
      return NextResponse.json({ received: true, alreadyReconciled: true });
    }

    // 5. Map YouPI-PG event strictly to NEOS ASTRA statuses
    if (eventType === "OBSERVED_SUCCESS") {
      await prisma.$executeRawUnsafe(
        `UPDATE "PaymentOrder"
         SET "status" = 'OBSERVED',
             "settlementState" = 'NOT_RECONCILED',
             "utrNumber" = COALESCE(NULLIF($1, ''), "utrNumber"),
             "webhookDeliveryId" = COALESCE(NULLIF($2, ''), "webhookDeliveryId"),
             "observedAt" = COALESCE("observedAt", NOW()),
             "updatedAt" = NOW()
         WHERE "id" = $3`,
        utr,
        deliveryId,
        order.id
      );
    } else if (eventType === "RECONCILED" && settlementState === "RECONCILED") {
      await prisma.$executeRawUnsafe(
        `UPDATE "PaymentOrder"
         SET "status" = 'RECONCILED',
             "settlementState" = 'RECONCILED',
             "utrNumber" = COALESCE(NULLIF($1, ''), "utrNumber"),
             "webhookDeliveryId" = COALESCE(NULLIF($2, ''), "webhookDeliveryId"),
             "reconciledAt" = NOW(),
             "reconciledBy" = 'YouPI-Statement-Reconcile',
             "updatedAt" = NOW()
         WHERE "id" = $3`,
        utr,
        deliveryId,
        order.id
      );
    } else if (eventType === "FAILED" || eventType === "CANCELLED") {
      await prisma.$executeRawUnsafe(
        `UPDATE "PaymentOrder"
         SET "status" = 'FAILED',
             "webhookDeliveryId" = COALESCE(NULLIF($1, ''), "webhookDeliveryId"),
             "updatedAt" = NOW()
         WHERE "id" = $2 AND "status" = 'PENDING'`,
        deliveryId,
        order.id
      );
    } else if (eventType === "EXPIRED") {
      await prisma.$executeRawUnsafe(
        `UPDATE "PaymentOrder"
         SET "status" = 'EXPIRED',
             "webhookDeliveryId" = COALESCE(NULLIF($1, ''), "webhookDeliveryId"),
             "updatedAt" = NOW()
         WHERE "id" = $2 AND "status" = 'PENDING'`,
        deliveryId,
        order.id
      );
    }

    return NextResponse.json({ received: true, event: eventType, orderId: order.orderId });
  } catch (error: any) {
    console.error("YouPI webhook error:", error);
    return NextResponse.json({ error: "Webhook processing error" }, { status: 500 });
  }
}
