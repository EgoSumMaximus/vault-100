# The Vault 100: live

101 paper-trading bots (10 strategies × 10 versions + a Buy and Hold benchmark) trading real BTC-USD prices from Coinbase on 15-minute candles, around the clock. Fake money: $50 each, 0.15% cost per trade.

## How it runs

- `api/state.js`: the only moving part. Each time it is called, it trades every 15-minute candle that has closed since the last run, saves everything to Upstash Redis, and returns the result. Missed runs are caught up later, so no candle is skipped.
- `index.html`: the page. It reads `/api/state` every minute.
- Something has to call `/api/state` every 15 minutes when nobody has the page open. Vercel's free plan only allows a daily cron (set in `vercel.json` as a backup), so a free cron-job.org job does the 15-minute calls.

## Deploy on Vercel (free)

1. Vercel → **Add New → Project** → import this GitHub repo → **Deploy** (no settings to change).
2. Project → **Storage** → **Create Database** → **Upstash for Redis** (free plan) → connect it to this project.
3. **Deployments** → latest → **⋯ → Redeploy**, so the database settings take effect.
4. Open `https://YOUR-PROJECT.vercel.app`. The first visit starts the run.
5. cron-job.org (free account) → **Create cronjob** → URL `https://YOUR-PROJECT.vercel.app/api/state` → every 15 minutes → save.
6. Optional: Project → **Settings → Domains** to add your own domain.

## Optional settings (Vercel → Settings → Environment Variables)

| Variable | Default | What it does |
|---|---|---|
| `VAULT_ESCAPE_PCT` | 20 | Escape line, % gain |
| `VAULT_ELIMINATE_PCT` | 30 | Elimination line, % loss |
| `VAULT_SEED` | 7 | Seed for the Coin Flippers |
| `RESET_KEY` | none | Set it to allow `POST /api/reset?key=...`, which wipes the run |

These only apply when a new run starts.

Nothing here is financial advice. Past results don't predict future ones.
