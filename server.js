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

const port = process.env.PORT || 3000;
app.listen(port, () => {
  console.log(`Server running on port ${port}`);
});
