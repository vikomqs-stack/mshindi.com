import express from "express";
import cors from "cors";
import { timingSafeEqual } from "node:crypto";

const app = express();
app.use(express.json());
app.use(cors({ origin: true }));

// Move this to a database or durable store before running multiple instances.
const processedTransactions = new Set();

function matchesSecret(provided, expected) {
  const providedBuffer = Buffer.from(provided);
  const expectedBuffer = Buffer.from(expected);
  return (
    providedBuffer.length === expectedBuffer.length &&
    timingSafeEqual(providedBuffer, expectedBuffer)
  );
}

function normalizeStatus(status) {
  const normalized = String(status ?? "").trim().toLowerCase();
  if (["successful", "success", "completed", "complete", "paid"].includes(normalized)) {
    return "successful";
  }
  if (["failed", "failure", "error"].includes(normalized)) {
    return "failed";
  }
  if (["cancelled", "canceled"].includes(normalized)) {
    return "cancelled";
  }
  return "pending";
}

app.get("/health", (req, res) => {
  res.json({ ok: true, service: "mshindi-backend" });
});

app.post("/api/payments/initiate", async (req, res) => {
  const apiKey = process.env.OPTIMAPAY_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: "Missing OPTIMAPAY_API_KEY" });
  }
  res.json({ status: "pending" });
});

app.post("/api/webhooks/optimapay", (req, res) => {
  const webhookSecret = process.env.OPTIMAPAY_WEBHOOK_SECRET;
  if (webhookSecret) {
    const authorization = req.get("authorization")?.replace(/^Bearer\s+/i, "");
    const providedSecret =
      req.get("x-optimapay-signature") ??
      req.get("x-optimapay-token") ??
      req.get("x-webhook-token") ??
      authorization;

    if (!providedSecret || !matchesSecret(providedSecret.trim(), webhookSecret)) {
      return res.status(401).json({ error: "Invalid webhook signature" });
    }
  }

  const body = req.body ?? {};
  const transactionValue = body.transactionId ?? body.reference;
  const transactionId = transactionValue == null ? null : String(transactionValue).trim();
  const status = normalizeStatus(body.status ?? body.paymentStatus);
  const event = {
    event: "optimapay.webhook",
    transactionId: transactionId || null,
    status,
    amount: body.amount ?? null,
    currency: body.currency ?? null,
  };

  if (transactionId && processedTransactions.has(transactionId)) {
    console.log(JSON.stringify({ ...event, duplicate: true }));
    return res.status(200).json({ received: true, duplicate: true });
  }

  if (transactionId) {
    processedTransactions.add(transactionId);
  }
  console.log(JSON.stringify({ ...event, duplicate: false }));
  return res.status(200).json({ received: true, duplicate: false });
});

const port = process.env.PORT || 3000;
app.listen(port, () => {
  console.log(`Server running on port ${port}`);
});
