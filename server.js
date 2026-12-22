import express from "express";
import cors from "cors";
import { timingSafeEqual } from "node:crypto";

const app = express();
app.use(express.json());
app.use(cors({ origin: true }));

// Move processed transaction IDs to a database for persistence across restarts and instances.
const processedTransactions = new Set();

function normalizeStatus(status) {
  const normalized = String(status ?? "").trim().toLowerCase();
  if (["accepted", "successful", "success", "completed", "complete", "paid"].includes(normalized)) {
    return "completed";
  }
  if (["cancelled", "canceled", "rejected", "failed", "failure", "error"].includes(normalized)) {
    return "failed";
  }
  return "pending";
}

function matchesSecret(provided, expected) {
  const providedBuffer = Buffer.from(provided);
  const expectedBuffer = Buffer.from(expected);
  return (
    providedBuffer.length === expectedBuffer.length &&
    timingSafeEqual(providedBuffer, expectedBuffer)
  );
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
    const authorization = req.get("authorization")?.replace(/^Bearer\\s+/i, "");
    const providedSecret =
      req.get("x-optimapay-signature") ??
      req.get("x-optimapay-token") ??
      req.get("x-webhook-token") ??
      authorization;

    if (!providedSecret || !matchesSecret(providedSecret.trim(), webhookSecret)) {
      return res.status(401).json({ error: "Invalid webhook signature" });
    }
  }

  const body = req.body;
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return res.status(400).json({ error: "Invalid webhook payload" });
  }

  const transactionValue = body.transactionId ?? body.reference;
  const transactionId = transactionValue == null ? "" : String(transactionValue).trim();
  if (!transactionId) {
    return res.status(400).json({ error: "Missing transactionId or reference" });
  }

  const status = normalizeStatus(body.status ?? body.paymentStatus);
  const duplicate = processedTransactions.has(transactionId);
  if (!duplicate) {
    processedTransactions.add(transactionId);
  }

  console.log(JSON.stringify({
    event: "optimapay.webhook",
    transactionId,
    status,
    amount: body.amount ?? null,
    currency: body.currency ?? null,
    duplicate,
  }));

  return res.status(200).json({ received: true, duplicate });
});

const port = process.env.PORT || 3000;
app.listen(port, () => {
  console.log(`Server running on port ${port}`);
});
