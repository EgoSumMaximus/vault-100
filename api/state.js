// GET /api/state
// Returns the saved Vault. If a new 15-minute candle has closed since the last run,
// it first trades every missed candle and saves the result. Anything that calls this
// URL keeps the Vault up to date: the page, cron-job.org, or Vercel's daily cron.
import { getRedis, KEY, LOCK } from "../lib/db.js";
import { V, init, advance, isDue, publicDefs, famNames, analystNames } from "../lib/engine.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const redis = getRedis();
  if (!redis) {
    return res.status(500).json({ error: "No database connected. In Vercel, add Upstash Redis to this project (Storage tab), then redeploy." });
  }

  const now = Date.now() / 1000;
  let state = await redis.get(KEY);
  if (state && state.v !== V) state = null; // the rules changed: start a fresh run
  let note = null, added = 0;

  if (!state || isDue(state, now)) {
    // Only one run at a time, so two visitors can't trade the same candle twice.
    const gotLock = await redis.set(LOCK, "1", { nx: true, ex: 55 });
    if (gotLock) {
      try {
        if (!state) {
          state = await init(now, {
            tgt: +process.env.VAULT_ESCAPE_PCT || 10,
            los: +process.env.VAULT_ELIMINATE_PCT || 10,
            gran: +process.env.VAULT_CANDLE_SECONDS || 900,
          });
        }
        added = await advance(state, now);
        await redis.set(KEY, state);
      } catch (e) {
        note = "Update failed: " + e.message + ". It will retry on the next check.";
      } finally {
        await redis.del(LOCK);
      }
    }
  }

  if (!state) return res.status(503).json({ error: note || "The Vault is starting up. Try again in a minute." });
  res.status(200).json({ now: Math.floor(now), added, note, defs: publicDefs(), fams: famNames(), analysts: analystNames(), state });
}
