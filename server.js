import express from "express";
import cors from "cors";

const app = express();
app.use(express.json());
app.use(cors({ origin: true }));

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
  const body = req.body;
  const transactionValue = body?.transactionId ?? body?.reference;
  const transactionId = transactionValue == null ? "" : String(transactionValue).trim();
  const status = typeof body?.status === "string" ? body.status.trim() : "";
  const valid = Boolean(body && typeof body === "object" && !Array.isArray(body) && transactionId && status);

  console.log(JSON.stringify({
    event: "optimapay.webhook",
    valid,
    transactionId: transactionId || null,
    status: status || null,
  }));

  return res.status(200).json({ received: true, valid });
});

const port = process.env.PORT || 3000;
app.listen(port, () => {
  console.log(`Server running on port ${port}`);
});
