// src/lib/youpiClient.ts
// Server-only client for YouPI-PG REST API & HMAC-SHA256 webhook verification.
// Never import this file in client components.

import crypto from "crypto";

function getConfig() {
  const rawUrl = process.env.YOUPI_API_URL || "";
  const apiUrl = rawUrl.replace("://localhost:", "://127.0.0.1:").replace(/\/+$/, "");
  const merchantId = process.env.YOUPI_MERCHANT_ID || "";
  const apiKey = process.env.YOUPI_MERCHANT_API_KEY || "";
  const webhookSecret = process.env.YOUPI_WEBHOOK_SECRET || "";

  return { apiUrl, merchantId, apiKey, webhookSecret };
}

export function isYoupiConfigured(): boolean {
  const { apiUrl, merchantId, apiKey } = getConfig();
  return Boolean(apiUrl && merchantId && apiKey);
}

export interface CreateYoupiPaymentParams {
  orderId: string;
  amountRupees: string; // e.g. "2006.00"
  returnUrl: string;
  idempotencyKey: string;
  customer?: {
    phoneNumber?: string;
    fullName?: string;
  };
  metadata?: Record<string, unknown>;
}

export interface CreateYoupiPaymentResponse {
  paymentId: string;
  orderId: string;
  amount: string;
  amountPaise: string | number;
  currency: string;
  status: string;
  checkoutUrl: string;
  upiUri?: string;
  expiresAt?: string;
}

export async function createYoupiPayment(
  params: CreateYoupiPaymentParams
): Promise<CreateYoupiPaymentResponse> {
  const { apiUrl, merchantId, apiKey } = getConfig();
  if (!merchantId || !apiKey) {
    throw new Error("YOUPI_MERCHANT_ID or YOUPI_MERCHANT_API_KEY is not configured in server env.");
  }

  const sendCreate = async (method: "UPI" | "MANUAL_UPI", idemSuffix = "") => {
    return fetch(`${apiUrl}/api/v1/payments`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Merchant-Id": merchantId,
        "X-Merchant-Key": apiKey,
        "Idempotency-Key": `${params.idempotencyKey}${idemSuffix}`,
      },
      body: JSON.stringify({
        orderId: params.orderId,
        amount: params.amountRupees,
        currency: "INR",
        method,
        returnUrl: params.returnUrl,
        customer: params.customer,
        metadata: params.metadata,
      }),
    });
  };

  let res = await sendCreate("UPI");

  // If observers are offline (503 OBSERVERS_UNHEALTHY), fall back cleanly to MANUAL_UPI
  // so orders still register in YouPI-PG dashboard without auto-observing.
  if (res.status === 503) {
    const errBody = await res.text();
    if (errBody.includes("OBSERVERS_UNHEALTHY")) {
      res = await sendCreate("MANUAL_UPI", "_manual");
    } else {
      throw new Error(`YouPI-PG createPayment failed [HTTP 503]: ${errBody}`);
    }
  }

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`YouPI-PG createPayment failed [HTTP ${res.status}]: ${errText}`);
  }

  return res.json();
}

export async function getYoupiPayment(paymentId: string) {
  const { apiUrl, apiKey } = getConfig();
  const headers: Record<string, string> = {};
  if (apiKey) {
    headers["X-Merchant-Key"] = apiKey;
  }

  const res = await fetch(`${apiUrl}/api/v1/payments/${encodeURIComponent(paymentId)}`, {
    headers,
    cache: "no-store",
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`YouPI-PG getPayment failed [HTTP ${res.status}]: ${errText}`);
  }

  return res.json();
}

/**
 * Verifies raw-body HMAC-SHA256 signature from X-Gateway-Signature header ('sha256=<hex>').
 * Uses constant-time comparison to prevent timing attacks.
 */
export function verifyYoupiWebhookSignature(rawBody: string, signatureHeader: string | null): boolean {
  const { webhookSecret } = getConfig();
  if (!webhookSecret || !signatureHeader) return false;

  const providedHex = signatureHeader.startsWith("sha256=")
    ? signatureHeader.slice(7).trim().toLowerCase()
    : signatureHeader.trim().toLowerCase();

  if (!/^[0-9a-f]{64}$/.test(providedHex)) {
    return false;
  }

  const expectedHex = crypto
    .createHmac("sha256", webhookSecret)
    .update(rawBody, "utf8")
    .digest("hex");

  const providedBuf = Buffer.from(providedHex, "hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");
  if (providedBuf.length !== expectedBuf.length) return false;

  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}
