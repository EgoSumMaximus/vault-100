// The Vault 100 live engine, Generation 2: 100 agents plus a Buy and Hold benchmark,
// paper trading real BTC-USD 15-minute candles. All state is plain JSON, saved between runs.
//
// The roster (lib/roster.js) is written by tools/breed.mjs, which breeds the generation and
// tests it on two years of past prices before it goes live:
//   70 bred from Generation 1's winners, on the new Generation 2 rules (lib/gen2.js)
//   20 brand-new random agents on the same new rules
//   10 Generation 1 agents carried over unchanged, old rules included (lib/gen1.js)
import ROSTER from "./roster.js";
import { market } from "./market.js";
import { START, NEED, buildDefs, newBot, study, stepBot } from "./agents.js";
import { POOL } from "./gen2.js";

export const V = 3;               // stored with each run; a run from another version is archived and replaced
export const GEN = ROSTER.generation;
export const WARM = 1100;         // real candles loaded before live trading starts (Big Picture needs 10 days)
export const KEEP = 1500;         // candles of history kept
const MAX_CATCHUP = 2000;
const PRODUCT = "BTC-USD";
const last = h => h[h.length - 1];
const r2 = x => Math.round(x * 100) / 100;

export const DEFS = buildDefs(ROSTER.agents);

// What the page needs to label agents (traits trimmed to what's worth showing).
export const publicDefs = () => DEFS.map(d => ({
  id: d.id, name: d.name, fam: d.fam, group: d.group, s: d.s, parents: d.parents || null, kind: d.kind,
  t: d.kind === "g2" ? { analysts: d.t.an.map(k => POOL[k]), lev: d.t.lev, stop: r2(d.t.stop * 100), trail: r2(d.t.trail * 100), minHold: d.t.minHold }
    : d.kind === "g1" ? { analysts: ["Trend", "Momentum", "Breakout", "Reversion"], lev: r2(d.t.risk * 3), stop: r2(d.t.stop * 100), level: d.t.level } : null,
}));
export const famNames = () => [...new Set(DEFS.slice(1).map(d => d.fam))];
export const historyReport = () => ROSTER.report;

async function fetchCandles(g, start, end) {
  const iso = s => new Date(s * 1000).toISOString();
  const url = `https://api.exchange.coinbase.com/products/${PRODUCT}/candles?granularity=${g}&start=${iso(start)}&end=${iso(end)}`;
  const r = await fetch(url, { headers: { "User-Agent": "vault-100", Accept: "application/json" } });
  if (!r.ok) throw new Error("Coinbase HTTP " + r.status);
  const d = await r.json();
  if (!Array.isArray(d)) throw new Error("Coinbase sent an unexpected reply");
  return d.sort((a, b) => a[0] - b[0]);
}

// Start a fresh run: load WARM real candles, create the agents, let them study without trading.
export async function init(now, opts = {}) {
  const g = opts.gran || 900;
  const end = Math.floor(now / g) * g;
  const seen = new Map();
  for (let s = end - WARM * g; s < end; s += 300 * g) {
    for (const c of await fetchCandles(g, s, Math.min(s + 299 * g, end))) seen.set(c[0], c);
  }
  const d = [...seen.values()].sort((a, b) => a[0] - b[0]).filter(c => c[0] + g <= now);
  if (d.length < NEED + 20) throw new Error("Coinbase returned only " + d.length + " candles");
  const prices = d.map(c => r2(c[4])), vols = d.map(c => Math.round(c[5] * 1e4) / 1e4);
  const bots = DEFS.map(newBot);
  const M = market(prices, vols);
  for (let e = Math.max(NEED, prices.length - 300); e <= prices.length; e++) {
    bots.forEach((b, i) => { if (i) study(b, DEFS[i], prices, M, e); });
  }
  return {
    v: V, gen: GEN, gran: g, tgt: opts.tgt || 10, los: opts.los || 10,
    startedAt: Math.floor(now), warmEnd: last(d)[0], liveCount: 0, lastRun: Math.floor(now),
    times: d.map(c => c[0]), prices, vols, livePrice: last(d)[4], bots, hist: [],
  };
}

const ret = b => (b.equity / START - 1) * 100;

function step(st) {
  st.liveCount++;
  const h = st.prices, e = h.length, M = market(h, st.vols);
  st.bots.forEach((b, i) => stepBot(b, DEFS[i], h, M, e, st));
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
      st.times.push(c[0]); st.prices.push(r2(c[4])); st.vols.push(Math.round(c[5] * 1e4) / 1e4);
      step(st); added++;
    }
    if (!closed.length && to + g >= Math.floor(now / g) * g) break;
    from = to + g;
  }
  if (st.times.length > KEEP) {
    const cut = st.times.length - KEEP;
    st.times.splice(0, cut); st.prices.splice(0, cut); st.vols.splice(0, cut);
  }
  if (st.hist.length > KEEP) st.hist.splice(0, st.hist.length - KEEP);
  st.lastRun = Math.floor(now);
  return added;
}

export const isDue = (st, now) => last(st.times) + 2 * st.gran <= now;
