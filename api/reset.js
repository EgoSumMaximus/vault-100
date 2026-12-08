// POST /api/reset?key=YOUR_RESET_KEY
// Wipes the saved Vault so the next check starts a fresh run.
// Only works if you set a RESET_KEY environment variable in Vercel.
import { getRedis, KEY } from "../lib/db.js";

export default async function handler(req, res) {
  const key = process.env.RESET_KEY;
  if (req.method !== "POST") return res.status(405).json({ error: "Use POST" });
  if (!key || req.query.key !== key) return res.status(403).json({ error: "Wrong or missing key" });
  const redis = getRedis();
  if (!redis) return res.status(500).json({ error: "No database connected" });
  await redis.del(KEY);
  res.status(200).json({ ok: true, message: "Vault wiped. The next visit starts a fresh run." });
}
