# The Vault 100: live

100 independent paper-trading agents plus a Buy and Hold benchmark, trading real BTC-USD prices from Coinbase on 15-minute candles. Fake money: $50 each, 0.15% cost per trade, about 10% a year on borrowed money and shorts.

## The agents

On every closed candle each agent:

1. asks four analysts (trend, momentum, breakout, reversion) for a reading from -1 (sell) to +1 (buy);
2. scores each analyst on whether its last call was right, and trusts the ones that have been right lately;
3. lets its risk manager turn that conviction into a position: long or short, sized by conviction, its risk level and current volatility, up to all in at the maximum leverage, with a stop-loss and a cool-down after a stop.

Every agent has its own random lookbacks, patience, stop distance and memory. The 100 are split into 10 risk levels of 10, from Timid (at most 1.5x its money) to All-in (3x). Each agent's stop-loss is capped so it fires well before the elimination line, and an agent that drops to within $1 of the line closes everything and sits out, so elimination only happens on a sudden jump. Before live trading, each agent studies the warm-up candles without trading. Code: `lib/engine.js`.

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
| `VAULT_ESCAPE_PCT` | 10 | Escape line, % gain |
| `VAULT_ELIMINATE_PCT` | 10 | Elimination line, % loss |
| `VAULT_MAX_LEVERAGE` | 3 | "All in": the most an All-in agent can hold, as a multiple of its money |
| `VAULT_MIN_LEVERAGE` | 1.5 | The most a Timid agent can hold; levels in between step up evenly |
| `RESET_KEY` | none | Set it to allow `POST /api/reset?key=...`, which wipes the run |

These only apply when a new run starts. Changing the engine's version number (`V` in `lib/engine.js`) also starts a new run.

Nothing here is financial advice. Past results don't predict future ones.
