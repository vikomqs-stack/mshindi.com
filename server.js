import express from "express";
import cors from "cors";
import { createHash, timingSafeEqual } from "node:crypto";

const app = express();
app.use(express.json());
app.use(cors({ origin: true }));

// Move processed transaction IDs to a database for persistence across restarts and instances.
const processedTransactions = new Set();
const SIGNAL_ROUND_DURATION_MS = 12_000;

function getSignalMultiplier(roundId) {
  const seed = process.env.SIGNAL_SEED || "mshindi-default-seed";
  const digest = createHash("sha256").update(`${seed}:${roundId}`).digest();
  const normalized = digest.readUInt32BE(0) / 0xffffffff;
  return Number((1.1 + normalized * 8.9).toFixed(2));
}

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

app.get("/api/signals/current", (req, res) => {
  const serverNow = Date.now();
  const roundId = Math.floor(serverNow / SIGNAL_ROUND_DURATION_MS);
  res.json({
    roundId,
    roundDurationMs: SIGNAL_ROUND_DURATION_MS,
    roundStartedAt: roundId * SIGNAL_ROUND_DURATION_MS,
    serverNow,
    activeMultiplier: getSignalMultiplier(roundId),
    nextRounds: [getSignalMultiplier(roundId + 1), getSignalMultiplier(roundId + 2)],
  });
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
