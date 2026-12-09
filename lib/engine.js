// The Vault 100 engine, version 2: 100 independent trading agents plus a Buy and Hold
// benchmark, paper trading real BTC-USD candles. All bot state is plain JSON so it can
// be saved between runs.
//
// Every agent runs the same loop on each closed 15-minute candle:
//   1. Four analysts (trend, momentum, breakout, reversion) each give a reading from -1 to +1.
//   2. A learner scores each analyst on whether its last call was right, and the agent
//      trusts the analysts that have been right lately.
//   3. A risk manager turns that combined conviction into a position: long or short,
//      sized by conviction, the agent's risk level and current volatility, up to
//      MAX_LEV times its money (all in). It also runs a stop-loss and a cool-down.
// No two agents are alike: each gets its own lookbacks, patience, stop distance and memory.

export const V = 2;               // stored with each run; a run from another version is replaced
export const START = 50;          // fake dollars per bot
export const COST = 0.0015;       // 0.15% of each trade for fees and slippage
export const FUND = 0.0000029;    // per candle, on borrowed money or a short (~10% a year)
export const MAX_LEV = +process.env.VAULT_MAX_LEVERAGE || 3; // "all in" = this many times the bot's money
export const MIN_LEV = +process.env.VAULT_MIN_LEVERAGE || 1.5; // the most the Timid level can hold
const STOP_ROOM = 0.6;            // one trade may risk at most this share of the room left above the floor
const GUARD = 1;                  // dollars above the floor where an agent closes everything and sits out
export const WARM = 300;          // real candles loaded before live trading starts
export const KEEP = 1500;         // candles of history kept for the chart
const MAX_CATCHUP = 2000;         // most candles processed in one run
const PRODUCT = "BTC-USD";
const GROUPS = 10, PER = 10;      // 10 risk levels x 10 agents

const last = h => h[h.length - 1];
const r2 = x => Math.round(x * 100) / 100;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// Deterministic random numbers, so every agent keeps the same traits across restarts.
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const between = (r, a, b) => a + r() * (b - a);
const int = (r, a, b) => Math.round(between(r, a, b));

// ---- Helpers that read the last n prices without copying the array. ----
function mean(h, n) { let s = 0; for (let i = h.length - n; i < h.length; i++) s += h[i]; return s / n; }
function sd(h, n, m) { let s = 0; for (let i = h.length - n; i < h.length; i++) s += (h[i] - m) ** 2; return Math.sqrt(s / n); }
function vol(h, n) { // typical size of one candle's move over the last n candles
  let s = 0; for (let i = h.length - n; i < h.length; i++) s += (h[i] / h[i - 1] - 1) ** 2;
  return Math.sqrt(s / n) || 1e-4;
}
function hiLo(h, n) { // highest and lowest of the n candles before the latest
  let hi = -Infinity, lo = Infinity;
  for (let i = h.length - 1 - n; i < h.length - 1; i++) { if (h[i] > hi) hi = h[i]; if (h[i] < lo) lo = h[i]; }
  return [hi, lo];
}

// ---- The four analysts. Each returns a reading from -1 (sell) to +1 (buy). ----
const ANALYSTS = ["Trend", "Momentum", "Breakout", "Reversion"];
function readings(h, t) {
  const p = last(h), v = vol(h, 48);
  const fa = mean(h, t.fast), sl = mean(h, t.slow);
  const trend = Math.tanh((fa / sl - 1) / (v * 2));
  const momentum = Math.tanh((p / h[h.length - 1 - t.look] - 1) / (v * Math.sqrt(t.look)));
  const [hi, lo] = hiLo(h, t.chan);
  const breakout = p > hi ? 1 : p < lo ? -1 : 0;
  const m = mean(h, t.win), z = (p - m) / (sd(h, t.win, m) || 1);
  const reversion = -Math.tanh(z / t.z);
  return [trend, momentum, breakout, reversion];
}
const NEED = 220; // candles of history an agent needs before it can read the market

// ---- The agents. Traits are fixed per agent; only the risk level is set by group. ----
function traits(i) {
  const r = prng(1000 + i * 7919), g = Math.floor(i / PER);
  const fast = int(r, 3, 20);
  return {
    risk: (MIN_LEV + g * (MAX_LEV - MIN_LEV) / (GROUPS - 1)) / MAX_LEV, // share of "all in" at full conviction
    fast, slow: Math.min(200, Math.round(fast * between(r, 2.5, 6))),
    look: int(r, 4, 48),                    // momentum lookback
    chan: int(r, 10, 100),                  // breakout channel
    win: int(r, 10, 60), z: between(r, 1, 2.5), // reversion window and stretch
    memory: between(r, 0.9, 0.995),         // how long the learner remembers (higher = longer)
    enter: between(r, 0.08, 0.3),           // conviction needed to open a trade (low = eager)
    band: between(r, 0.15, 0.4),            // smallest change in position worth paying fees for
    stop: between(r, 0.01, 0.05),           // stop-loss distance from entry
    cool: int(r, 2, 16),                    // candles to sit out after a stop
    bias: ANALYSTS.map(() => between(r, 0, 0.5)), // starting trust in each analyst
  };
}
const LEVELS = ["Timid", "Careful", "Cautious", "Steady", "Balanced", "Keen", "Bold", "Daring", "Reckless", "All-in"];

export const DEFS = [{ id: "bnh", fam: "Benchmark", name: "Buy and Hold (benchmark)", s: "1x long", size: 1 }];
for (let i = 0; i < GROUPS * PER; i++) {
  const t = traits(i), g = Math.floor(i / PER);
  DEFS.push({ id: "Agent " + (i + 1), fam: LEVELS[g], name: "Agent " + (i + 1), size: 1, t,
    s: "#" + (i + 1) + " · max " + r2(t.risk * MAX_LEV) + "x" });
}

// What the page needs to label bots.
export const publicDefs = () => DEFS.map(({ id, fam, name, s, size, t }) => ({ id, fam, name, s, size,
  t: t && { risk: t.risk, fast: t.fast, slow: t.slow, look: t.look, chan: t.chan, win: t.win, stop: r2(t.stop * 100), enter: r2(t.enter) } }));
export const famNames = () => LEVELS.slice();
export const analystNames = () => ANALYSTS.slice();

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

function newBot(def) {
  return { id: def.id, cash: START, units: 0, frac: 0, equity: START, peak: START, dd: 0,
    status: "trapped", trades: 0, age: 0, doneAt: null,
    trust: def.t ? def.t.bias.slice() : null, // learner's score for each analyst
    read: [0, 0, 0, 0],                       // analysts' last readings
    conv: 0, lead: null,                      // latest conviction and the analyst it trusts most
    entry: 0, entryEq: START, coolLeft: 0, stops: 0, saves: 0 };
}

// The learner: score each analyst on whether its last reading called this candle right.
function learn(b, t, h) {
  if (h.length < NEED + 1) return;
  const r = last(h) / h[h.length - 2] - 1, v = vol(h, 48);
  for (let k = 0; k < 4; k++) b.trust[k] = b.trust[k] * t.memory + b.read[k] * (r / v) * (1 - t.memory);
}

// Read the market and combine the analysts the agent currently trusts.
function think(b, t, h) {
  if (h.length < NEED) return 0;
  b.read = readings(h, t);
  let w = 0, c = 0, best = -1;
  for (let k = 0; k < 4; k++) {
    const tr = Math.max(0, b.trust[k]);
    w += tr; c += tr * b.read[k];
    if (best < 0 || b.trust[k] > b.trust[best]) best = k;
  }
  b.lead = ANALYSTS[best];
  return w > 0 ? clamp(c / w, -1, 1) : 0;
}

// The risk manager: decide what share of the bot's money to hold (negative = short).
// It knows the goal: escape at +tgt%, eliminated at -los%.
function decide(b, t, h, c, st) {
  const p = last(h), held = b.frac, dir = Math.sign(held);
  if (b.coolLeft > 0) { b.coolLeft--; return 0; }
  const floor = START * (1 - st.los / 100);
  // Safety rail: close to the floor, close everything and sit out. Elimination becomes a choice.
  if (dir !== 0 && b.equity <= floor + GUARD) { b.coolLeft = t.cool * 2; b.saves = (b.saves || 0) + 1; return 0; }
  // Stop-loss on the open trade, capped so it always fires well before the floor.
  if (dir !== 0) {
    const eq0 = b.entryEq || b.equity, room = Math.max(0, eq0 - floor) / eq0;
    const dist = Math.min(t.stop, room / Math.max(Math.abs(held), 0.01) * 0.9); // always before the floor
    if (dir > 0 && p < b.entry * (1 - dist) || dir < 0 && p > b.entry * (1 + dist)) {
      b.coolLeft = t.cool; b.stops++; return 0;
    }
  }
  // Open a trade only on enough conviction; once in, hold until the signal fades or turns
  // firmly the other way, so the agent doesn't pay fees stepping in and out.
  if (dir !== 0) {
    const same = Math.sign(c) === dir;
    if (same && Math.abs(c) < t.enter * 0.25) return 0;          // signal faded: close
    if (!same && Math.abs(c) < t.enter) return held;              // wobble: keep the trade as is
  } else if (Math.abs(c) < t.enter) return 0;
  const calm = clamp(vol(h, 200) / vol(h, 24), 0.4, 1); // shrink size when the market is wilder than usual
  let size = clamp(Math.abs(c) * 2, 0, 1) * t.risk * MAX_LEV * calm;
  const eq = b.equity, goal = START * (1 + st.tgt / 100);
  const room = (eq - floor) / (START * st.los / 100);   // 1 = at the start, 0 = eliminated
  const left = (goal - eq) / (START * st.tgt / 100);    // 1 = at the start, 0 = escaped
  if (room < 0.35) size *= clamp(room / 0.35, 0.3, 1);  // near the floor: protect what is left
  else if (left < 0.35 && Math.abs(c) >= t.enter) size = t.risk * MAX_LEV; // near the goal: press to finish
  // Risk of ruin: a full stop-out on this trade may cost at most STOP_ROOM of the room above the floor.
  const cap = STOP_ROOM * Math.max(0, eq - floor) / (eq * t.stop);
  size = Math.min(size, cap);
  // Close to the floor, only come back in on a strong signal.
  if (dir === 0 && eq <= floor + 2 * GUARD && Math.abs(c) < Math.max(0.6, 2 * t.enter)) return 0;
  return Math.sign(c) * size;
}

function rebalance(b, p, want, band) {
  const eq = b.cash + b.units * p, have = b.units * p / eq;
  const flip = Math.sign(want) !== Math.sign(have);
  if (!flip && Math.abs(want - have) < band) return;           // not worth the fees
  if (want === 0 && have === 0) return;
  const diff = want * eq - b.units * p;
  b.cash -= diff + Math.abs(diff) * COST;
  b.units += diff / p;
  b.trades++;
  if (flip || have === 0) { b.entry = p; b.entryEq = eq; }
}

const ret = b => (b.equity / START - 1) * 100;

function step(st, p) {
  st.liveCount++;
  const h = st.prices;
  st.bots.forEach((b, i) => {
    if (b.status !== "trapped") return;
    b.age++;
    if (i === 0) rebalance(b, p, 1, 0.02);
    else {
      const t = DEFS[i].t;
      learn(b, t, h);
      b.conv = r2(think(b, t, h));
      rebalance(b, p, decide(b, t, h, b.conv, st), t.band);
    }
    const pos = b.units * p;
    const borrowed = pos < 0 ? -pos : Math.max(0, pos - (b.cash + pos));
    b.cash -= borrowed * FUND;
    const eq = b.cash + b.units * p;
    b.equity = eq; b.frac = eq > 0 ? b.units * p / eq : 0;
    b.peak = Math.max(b.peak, eq); b.dd = Math.min(b.dd, eq / b.peak - 1);
    if (i === 0) return; // the benchmark never escapes or gets eliminated
    if (eq >= START * (1 + st.tgt / 100)) { b.status = "escaped"; b.cash = eq; b.units = 0; b.frac = 0; b.doneAt = st.liveCount; }
    else if (eq <= START * (1 - st.los / 100)) { b.status = "dead"; b.cash = Math.max(0, eq); b.units = 0; b.frac = 0; b.doneAt = st.liveCount; }
  });
  const R = st.bots.slice(1).map(ret).sort((a, b) => a - b);
  st.hist.push([last(st.times), r2(ret(st.bots[0])), r2(R[Math.floor(R.length / 2)]), r2(R[R.length - 1]), r2(R[0])]);
}

// Start a fresh run: load WARM real candles, create the agents, and let them study the
// warm-up candles (learning which analysts work) without trading.
export async function init(now, opts = {}) {
  const g = opts.gran || 900;
  const end = Math.floor(now / g) * g;
  const d = (await fetchCandles(g, end - WARM * g, end)).filter(c => c[0] + g <= now);
  if (d.length < NEED + 20) throw new Error("Coinbase returned only " + d.length + " candles");
  const prices = d.map(c => r2(c[4]));
  const bots = DEFS.map(newBot);
  for (let n = NEED; n <= prices.length; n++) {
    const h = prices.slice(0, n);
    bots.forEach((b, i) => { if (i) { learn(b, DEFS[i].t, h); think(b, DEFS[i].t, h); } });
  }
  return {
    v: V, gran: g, tgt: opts.tgt || 10, los: opts.los || 10, lev: MAX_LEV,
    startedAt: Math.floor(now), warmEnd: last(d)[0], liveCount: 0, lastRun: Math.floor(now),
    times: d.map(c => c[0]), prices, livePrice: last(d)[4], bots, hist: [],
  };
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
