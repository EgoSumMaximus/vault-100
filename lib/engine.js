// The Vault 100 engine: 101 paper-trading bots on real BTC-USD candles.
// All bot state is plain JSON so it can be saved between runs.

export const START = 50;          // fake dollars per bot
export const COST = 0.0015;       // 0.15% per trade for fees and slippage
export const WARM = 300;          // real candles loaded before live trading starts
export const KEEP = 1500;         // candles of history kept for the chart
const MAX_CATCHUP = 2000;         // most candles processed in one run
const PRODUCT = "BTC-USD";

const avg = a => a.reduce((x, y) => x + y, 0) / a.length;
const last = h => h[h.length - 1];
const r2 = x => Math.round(x * 100) / 100;

// Seeded random numbers whose state lives on the bot, so a restart continues the same sequence.
function rnd(b) {
  let a = b.rs >>> 0;
  a = (a + 0x6D2B79F5) | 0;
  b.rs = a;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

// ---- Strategies. Each returns the fraction of the bot's money it wants in Bitcoin. ----
const tf = (a, s, buf = 0, size = 1, stop = 0) => (h, b) => {
  if (h.length < s) return b.frac;
  const fa = avg(h.slice(-a)), sl = avg(h.slice(-s)), up = fa > sl * (1 + buf);
  if (!up) { b.stopped = false; b.hi = 0; return 0; }
  if (b.stopped) return 0;
  if (stop) {
    const p = last(h);
    b.hi = Math.max(b.hi || 0, p);
    if (p < b.hi * (1 - stop)) { b.stopped = true; return 0; }
  }
  return size;
};
const mom = (L, t) => (h, b) => h.length < L + 2 ? b.frac : (last(h) > h[h.length - 1 - L] * (1 + t) ? 1 : 0);
const brk = N => (h, b) => {
  if (h.length < N + 1) return b.frac;
  const pr = h.slice(-N - 1, -1), ex = Math.max(2, Math.round(N / 2));
  return last(h) > Math.max(...pr) ? 1 : last(h) < Math.min(...pr.slice(-ex)) ? 0 : b.frac;
};
const rev = (W, Z) => (h, b) => {
  if (h.length < W) return b.frac;
  const w = h.slice(-W), m = avg(w), sd = Math.sqrt(avg(w.map(x => (x - m) ** 2))) || 1, z = (last(h) - m) / sd;
  return z < -Z ? 1 : z > 0 ? 0 : b.frac;
};
const flip = () => (h, b) => rnd(b) < 0.1 ? (rnd(b) < 0.5 ? 1 : 0) : b.frac;

export const FAMS = [
  { k: "Buy and Hold", mk: p => ({ n: "Buy and Hold, wait " + p, s: "wait " + p, f: (h, b) => b.age > p ? 1 : 0 }), ps: [0, 2, 4, 8, 12, 16, 24, 32, 48, 64] },
  { k: "Trend", mk: p => ({ n: "Trend " + p[0] + "/" + p[1], s: p[0] + "/" + p[1], f: tf(p[0], p[1]) }), ps: [[5, 15], [5, 20], [8, 21], [10, 30], [10, 40], [15, 45], [20, 60], [25, 75], [30, 90], [50, 150]] },
  { k: "Strict Trend", mk: p => ({ n: "Strict gap " + (p * 100).toFixed(2) + "%", s: (p * 100).toFixed(2) + "%", f: tf(5, 20, p) }), ps: [.0005, .001, .0015, .002, .003, .004, .005, .0075, .01, .015] },
  { k: "Trend + Stop", mk: p => ({ n: "Stop " + (p * 100).toFixed(1) + "%", s: (p * 100).toFixed(1) + "%", f: tf(5, 20, 0, 1, p) }), ps: [.005, .01, .015, .02, .03, .04, .05, .07, .1, .15] },
  { k: "Momentum", mk: p => ({ n: "Momentum " + p[0] + " candles >" + (p[1] * 100).toFixed(1) + "%", s: p[0] + " · " + (p[1] * 100).toFixed(1) + "%", f: mom(p[0], p[1]) }), ps: [[4, .001], [6, .001], [8, .002], [10, .002], [12, .004], [16, .003], [24, .004], [32, .006], [48, .008], [64, .01]] },
  { k: "Breakout", mk: p => ({ n: "Breakout " + p + "-candle", s: p + " candles", f: brk(p) }), ps: [8, 12, 16, 20, 30, 40, 60, 80, 100, 150] },
  { k: "Fast Trend", mk: p => ({ n: "Fast " + p[0] + "/" + p[1], s: p[0] + "/" + p[1], f: tf(p[0], p[1]) }), ps: [[2, 5], [2, 8], [2, 10], [3, 6], [3, 8], [3, 10], [3, 12], [4, 10], [4, 12], [6, 12]] },
  { k: "Sized Trend", mk: p => ({ n: "Size " + Math.round(p * 100) + "%", s: Math.round(p * 100) + "%", f: tf(5, 20, 0, p), size: p }), ps: [.1, .2, .3, .4, .5, .6, .7, .8, .9, 1] },
  { k: "Mean Reverter", mk: p => ({ n: "Revert " + p[0] + " / z" + p[1], s: p[0] + " · z" + p[1], f: rev(p[0], p[1]) }), ps: [[10, 1], [10, 1.5], [20, 1], [20, 1.5], [20, 2], [30, 1], [30, 1.5], [40, 1.5], [40, 2], [60, 2]] },
  { k: "Coin Flipper", mk: (p, i) => ({ n: "Coin Flip #" + (i + 1), s: "#" + (i + 1), f: flip() }), ps: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] },
];

export const DEFS = [{ id: "bnh", fam: "Benchmark", name: "Buy and Hold (benchmark)", s: "", size: 1, f: () => 1 }];
FAMS.forEach(F => F.ps.forEach((p, i) => {
  const d = F.mk(p, i);
  DEFS.push({ id: F.k + " " + i, fam: F.k, name: d.n, s: d.s, size: d.size || 1, f: d.f });
}));

// What the page needs to label bots (no functions).
export const publicDefs = () => DEFS.map(({ id, fam, name, s, size }) => ({ id, fam, name, s, size }));
export const famNames = () => FAMS.map(F => F.k);

// ---- Coinbase candles: [time, low, high, open, close, volume], time = candle start (seconds). ----
async function fetchCandles(g, start, end) {
  const iso = s => new Date(s * 1000).toISOString();
  const url = `https://api.exchange.coinbase.com/products/${PRODUCT}/candles?granularity=${g}&start=${iso(start)}&end=${iso(end)}`;
  const r = await fetch(url, { headers: { "User-Agent": "vault-100", Accept: "application/json" } });
  if (!r.ok) throw new Error("Coinbase HTTP " + r.status);
  const d = await r.json();
  if (!Array.isArray(d)) throw new Error("Coinbase sent an unexpected reply");
  return d.sort((a, b) => a[0] - b[0]);
}

function newBot(def, i, seed) {
  return { id: def.id, cash: START, units: 0, frac: 0, equity: START, peak: START, dd: 0,
    status: "trapped", trades: 0, age: 0, rs: (seed * 1000 + i * 7919) >>> 0, stopped: false, hi: 0, doneAt: null };
}

// Start a fresh run: load WARM real candles, create the bots. No trades happen on warm-up candles.
export async function init(now, opts = {}) {
  const g = opts.gran || 900;
  const end = Math.floor(now / g) * g;
  const d = (await fetchCandles(g, end - WARM * g, end)).filter(c => c[0] + g <= now);
  if (d.length < 160) throw new Error("Coinbase returned only " + d.length + " candles");
  const seed = (opts.seed || 7) + 99;
  return {
    v: 1, gran: g, seed, tgt: opts.tgt || 20, los: opts.los || 30,
    startedAt: Math.floor(now), warmEnd: last(d)[0], liveCount: 0, lastRun: Math.floor(now),
    times: d.map(c => c[0]), prices: d.map(c => r2(c[4])), livePrice: last(d)[4],
    bots: DEFS.map((def, i) => newBot(def, i, seed)), hist: [],
  };
}

function rebalance(b, p, want) {
  const eq = b.cash + b.units * p, diff = want * eq - b.units * p;
  if (Math.abs(diff) < eq * 0.02) return;
  b.cash -= diff + Math.abs(diff) * COST;
  b.units += diff / p;
  b.trades++;
}

const ret = b => (b.equity / START - 1) * 100;

function step(st, p) {
  st.liveCount++;
  st.bots.forEach((b, i) => {
    if (b.status !== "trapped") return;
    b.age++;
    rebalance(b, p, DEFS[i].f(st.prices, b));
    const eq = b.cash + b.units * p;
    b.equity = eq; b.frac = b.units * p / eq;
    b.peak = Math.max(b.peak, eq); b.dd = Math.min(b.dd, eq / b.peak - 1);
    if (i === 0) return; // the benchmark never escapes or gets eliminated
    if (eq >= START * (1 + st.tgt / 100)) { b.status = "escaped"; b.cash = eq; b.units = 0; b.frac = 0; b.doneAt = st.liveCount; }
    else if (eq <= START * (1 - st.los / 100)) { b.status = "dead"; b.cash = eq; b.units = 0; b.frac = 0; b.doneAt = st.liveCount; }
  });
  const R = st.bots.slice(1).map(ret).sort((a, b) => a - b);
  st.hist.push([last(st.times), r2(ret(st.bots[0])), r2(R[Math.floor(R.length / 2)]), r2(R[R.length - 1]), r2(R[0])]);
}

// Process every candle that has closed since the last one processed. Safe to call any number of times.
export async function advance(st, now) {
  const g = st.gran;
  let from = last(st.times) + g, added = 0;
  while (from + g <= now && added < MAX_CATCHUP) {
    const to = Math.min(from + 299 * g, Math.floor(now / g) * g);
    const d = await fetchCandles(g, from, to + g);
    const closed = d.filter(c => c[0] > last(st.times) && c[0] + g <= now);
    if (d.length) st.livePrice = last(d)[4];
    for (const c of closed) {
      st.times.push(c[0]); st.prices.push(r2(c[4]));
      step(st, c[4]); added++;
    }
    if (!closed.length && to + g >= Math.floor(now / g) * g) break; // nothing new (Coinbase can lag a little)
    from = to + g;
  }
  if (st.times.length > KEEP) { const cut = st.times.length - KEEP; st.times.splice(0, cut); st.prices.splice(0, cut); }
  if (st.hist.length > KEEP) st.hist.splice(0, st.hist.length - KEEP);
  st.lastRun = Math.floor(now);
  return added;
}

// True when at least one new candle should have closed since the last one processed.
export const isDue = (st, now) => last(st.times) + 2 * st.gran <= now;
