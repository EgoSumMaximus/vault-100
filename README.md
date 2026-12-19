# The Vault 100: Generation 2

100 paper-trading agents plus a Buy and Hold benchmark, trading real BTC-USD prices from Coinbase on 15-minute candles. Fake money: $50 each, 0.15% cost per trade, about 10% a year on borrowed money and shorts. Escape at +10%, eliminated at -10%.

## Generation 2

| Agents | Group | Rules |
|---|---|---|
| 70 | **Bred** from Generation 1's winners (parents: escapees 29, 42, 47, 61, 74, 92, 99 and Agent 66; 83 and 94 sat out because their escape came on the same candle as 92 and 99) | Generation 2 (`lib/gen2.js`) |
| 20 | **New**: brand-new random agents, the control group | Generation 2 |
| 10 | **Carry-over**: Agents 29, 42, 47, 61, 74, 83, 92, 94, 99, 66 unchanged | Generation 1 (`lib/gen1.js`) |

What changed from Generation 1:

1. **Market mood.** A trend-vs-chop detector decides which analysts get a vote.
2. **Trading costs them.** A trade opens only when the expected move clearly beats the fee; every agent has a minimum holding time.
3. **No parked agents.** Size shrinks gradually as an agent loses money, replacing the cliff near $46.
4. **Trailing stops** as a trait, to lock in gains.
5. **Parents picked on more than escapes**: history score, with same-candle escapes counted as one bet.
6. **Luck check**: every generation is replayed on shuffled prices before it goes live.
7. **Evolution picks the analysts.** Seven in the pool (Trend, Momentum, Breakout, Reversion, plus new Big Picture, Volume and Squeeze); each agent listens to 3 to 5, and which ones is passed on.

Bred agents keep the winners' traits: stops under 3%, breakout channels of 70+ candles, Trend or Momentum among their analysts.

### Breeding and the history test

`tools/breed.mjs` breeds a generation and tests it on two years of Bitstamp prices (Jan 2025 to Dec 2026), then writes `lib/roster.js`, which the live Vault reads:

    git clone --depth 1 https://github.com/ff137/bitstamp-btcusd-minute-data bitstamp
    python3 tools/make-candles.py bitstamp/data/updates/btcusd_bitstamp_1min_latest.csv data/btc15.json
    node tools/breed.mjs data/btc15.json

Agents are picked on the first 58 weeks and judged on the 40 later weeks, in one-week stretches. The results are on the live page under "History test".

When a new generation goes live, the previous run is archived in the database (key `vault100:archive:v2` holds Generation 1's final state).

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
| `RESET_KEY` | none | Set it to allow `POST /api/reset?key=...`, which wipes the run |

These only apply when a new run starts. Changing the engine's version number (`V` in `lib/engine.js`) starts a new run and archives the old one.

Nothing here is financial advice. Past results don't predict future ones.
