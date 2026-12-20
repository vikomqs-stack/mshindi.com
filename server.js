import express from "express";
import cors from "cors";
import { createHash, timingSafeEqual } from "node:crypto";

const app = express();
app.use(express.json());
app.use(cors({ origin: true }));

// Move payment records to a database or durable store before running multiple instances.
const paymentRecords = new Map();
const processedTransactions = new Set();
const SIGNAL_ROUND_DURATION_MS = 12000;
const SIGNAL_SEED = process.env.SIGNAL_SEED || "mshindi-default-seed";

function multiplierForRound(roundId) {
  const digest = createHash("sha256").update(`${SIGNAL_SEED}:${roundId}`).digest();
  const normalized = digest.readUInt32BE(0) / 0x100000000;
  return Number((1.05 + normalized * 4).toFixed(2));
}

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
  if (["accepted", "successful", "success", "completed", "complete", "paid"].includes(normalized)) {
    return "completed";
  }
  if (["cancelled", "canceled", "rejected", "failed", "failure", "error"].includes(normalized)) {
    return "failed";
  }
  return "pending";
}

app.get("/health", (req, res) => {
  res.json({ ok: true, service: "mshindi-backend" });
});

app.get("/api/signals/current", (req, res) => {
  const serverNow = Date.now();
  const roundId = Math.floor(serverNow / SIGNAL_ROUND_DURATION_MS);
  const roundStartedAt = roundId * SIGNAL_ROUND_DURATION_MS;

  res.json({
    roundId,
    roundDurationMs: SIGNAL_ROUND_DURATION_MS,
    roundStartedAt,
    serverNow,
    activeMultiplier: multiplierForRound(roundId),
    nextRounds: [multiplierForRound(roundId + 1), multiplierForRound(roundId + 2)],
  });
});

app.post("/api/payments/initiate", async (req, res) => {
  const apiKey = process.env.OPTIMAPAY_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ success: false, error: "Missing OPTIMAPAY_API_KEY" });
  }

  const initiateUrl = process.env.OPTIMAPAY_INITIATE_URL;
  if (!initiateUrl) {
    return res.status(503).json({ success: false, error: "Missing OPTIMAPAY_INITIATE_URL" });
  }
  if (String(req.body?.currency ?? "").toUpperCase() !== "TZS") {
    return res.status(400).json({ success: false, error: "Only TZS payments are supported" });
  }

  let gatewayResponse;
  try {
    gatewayResponse = await fetch(initiateUrl, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(req.body),
    });
  } catch (error) {
    console.error("OptimaPay initiation request failed:", error);
    return res.status(502).json({ success: false, error: "Unable to reach OptimaPay" });
  }

  const gatewayResponseText = (await gatewayResponse.text()).trim();
  let gatewayResult;
  try {
    gatewayResult = JSON.parse(gatewayResponseText);
  } catch {
    return res.status(502).json({
      success: false,
      error: gatewayResponseText.slice(0, 500) || "OptimaPay returned an unreadable response",
    });
  }

  const gatewayError = typeof gatewayResult?.error === "string"
    ? gatewayResult.error
    : typeof gatewayResult?.error?.message === "string"
      ? gatewayResult.error.message
      : typeof gatewayResult?.message === "string"
        ? gatewayResult.message
        : null;
  if (!gatewayResponse.ok || gatewayResult?.success === false) {
    return res.status(502).json({
      success: false,
      error: gatewayError || `OptimaPay initiation failed (${gatewayResponse.status})`,
    });
  }

  const transactionValue = gatewayResult?.transactionId ?? gatewayResult?.reference;
  const transactionId = transactionValue == null ? "" : String(transactionValue).trim();
  if (!transactionId) {
    return res.status(502).json({
      success: false,
      error: gatewayError || "OptimaPay did not return a transaction reference",
    });
  }

  const payment = {
    transactionId,
    status: gatewayResult.status ?? "pending",
    amount: req.body?.amount ?? null,
    currency: req.body?.currency ?? null,
  };
  paymentRecords.set(transactionId, payment);
  return res.json({ success: true, transactionId, status: payment.status });
});

app.get("/api/payments/status/:transactionId", (req, res) => {
  const payment = paymentRecords.get(req.params.transactionId);
  if (!payment) {
    return res.status(404).json({ error: "Payment not found" });
  }
  res.json(payment);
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

  const duplicate = transactionId ? processedTransactions.has(transactionId) : false;
  if (transactionId) {
    processedTransactions.add(transactionId);
    const existingPayment = paymentRecords.get(transactionId);
    paymentRecords.set(transactionId, {
      transactionId,
      status,
      amount: body.amount ?? existingPayment?.amount ?? null,
      currency: body.currency ?? existingPayment?.currency ?? null,
    });
  }
  console.log(JSON.stringify({ ...event, duplicate }));
  return res.status(200).json({ received: true, duplicate });
});

const port = process.env.PORT || 3000;
app.listen(port, () => {
  console.log(`Server running on port ${port}`);
});
