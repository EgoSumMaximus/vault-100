// Breeds a Vault 100 generation and tests it on past prices before it goes live.
//
//   node tools/breed.mjs <candles.json>
//
// candles.json: {"t0": first candle time (s), "g": 900, "c": [closes], "v": [volumes]}
// (Generation 2 used Bitstamp BTC/USD 1-minute data, Jan 2025 to Dec 2026, rolled up to 15 minutes,
//  from github.com/ff137/bitstamp-btcusd-minute-data.)
//
// What it does, following the plan in the Vault 100 Watch doc:
//  1. Score every Generation 1 agent on one-week stretches of the TRAINING years:
//     return vs Buy and Hold, minus a penalty for big drawdowns.
//  2. Parents: Generation 1's 9 escapees plus Agent 66. Escapes 83, 92, 94 and 99 came on the
//     same candle with nearly the same trade, so only the best two of those four breed.
//     Better history scores give a parent more children.
//  3. Breed a pool of children (traits mixed from two parents, small random changes, the
//     winners' traits kept: stop under 3%, breakout channel of 70+ candles, Trend or Momentum
//     in every agent's analysts). Keep the best 70 on training history, at most 6 per parent pair,
//     among children that trade 8 to 40 times a week. (Without that bar the breeder picks agents
//     that barely trade: on falling history, sitting in cash "beats" Buy and Hold.)
//  4. Add 20 brand-new random agents (not filtered: they are the control) and the 10 carry-overs.
//  5. Judge everyone on the LATER stretches none of them were picked on, and on the same
//     stretches with the price moves shuffled (the luck check: no real trends to find).
//  6. Write lib/roster.js, which the live Vault reads.
import fs from "node:fs";
import { market } from "../lib/market.js";
import { START, buildDefs, newBot, study, stepBot } from "../lib/agents.js";
import { POOL } from "../lib/gen2.js";
import * as g1 from "../lib/gen1.js";

const GENERATION = 2;
const SEED = 20261219;
const L = 672;                // one stretch = one week of 15-minute candles
const STUDY = 300;            // candles an agent studies before each stretch, as it does live
const FIRST = 1400;           // first stretch start (Big Picture needs 10 days of history behind it)
const TRAIN = 0.6;            // first 60% of the years for picking, the rest unseen
const POOL_SIZE = 600;
const MIN_TRADES = 8, MAX_TRADES = 40;  // per week to be picked: Gen 1's escapees made 15-32; sitting in cash isn't a strategy
const DD_PENALTY = 0.5;
const PARENTS = [29, 42, 47, 61, 74, 83, 92, 94, 99, 66];
const SAME_CANDLE = [83, 92, 94, 99];

const data = JSON.parse(fs.readFileSync(process.argv[2] || "data/btc15.json", "utf8"));
const C = data.c, VOL = data.v, N = C.length;

function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const R = prng(SEED);
const between = (a, b) => a + R() * (b - a);
const int = (a, b) => Math.round(between(a, b));
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const r4 = x => Math.round(x * 1e4) / 1e4;
const avg = a => a.reduce((x, y) => x + y, 0) / (a.length || 1);

// ---- Stretches ----
const split = Math.floor(N * TRAIN);
const starts = (a, b) => { const s = []; for (let x = a; x + L <= b; x += L) s.push(x); return s; };
const trainStarts = starts(FIRST, split), testStarts = starts(split, N);

// ---- Run agents on a set of stretches ----
function run(defs, c, v, list) {
  const M = market(c, v);
  return defs.map(def => {
    const out = { rets: [], vs: [], dds: [], esc: 0, elim: 0, trades: 0, trust: [0, 0, 0, 0, 0, 0, 0] };
    for (const s of list) {
      const b = newBot(def);
      if (def.kind !== "bnh") for (let e = s - STUDY + 1; e <= s; e++) study(b, def, c, M, e);
      const st = { tgt: 10, los: 10, liveCount: 0 };
      let end = s + L;
      for (let e = s + 1; e <= s + L; e++) {
        st.liveCount = e - s;
        stepBot(b, def, c, M, e, st);
        if (b.status !== "trapped") { end = e; break; }
      }
      const ret = (b.equity / START - 1) * 100, bh = (c[end - 1] / c[s - 1] - 1) * 100;
      out.rets.push(ret); out.vs.push(ret - bh); out.dds.push(-b.dd * 100); out.trades += b.trades;
      if (b.status === "escaped") out.esc++; if (b.status === "dead") out.elim++;
      if (b.trust) b.trust.forEach((x, k) => out.trust[k] += x);
    }
    const n = list.length;
    out.score = avg(out.vs) - DD_PENALTY * avg(out.dds);
    out.ret = avg(out.rets); out.vsBH = avg(out.vs); out.dd = avg(out.dds);
    out.escRate = out.esc / n; out.elimRate = out.elim / n; out.tradesPer = out.trades / n;
    return out;
  });
}

const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s]`, ...a);
log(`${N} candles; ${trainStarts.length} training weeks, ${testStarts.length} unseen weeks`);

// ---- 1. Score Generation 1 on training history ----
const gen1Roster = Array.from({ length: 100 }, (_, i) => ({ kind: "g1", n: i + 1 }));
const gen1Defs = buildDefs(gen1Roster).slice(1);
const gen1 = run(gen1Defs, C, VOL, trainStarts);
const g1Score = n => gen1[n - 1].score;
log("Generation 1 scored on training history");

// ---- 2. Parents ----
const cluster = SAME_CANDLE.slice().sort((a, b) => g1Score(b) - g1Score(a));
const parents = PARENTS.filter(n => !SAME_CANDLE.includes(n) || cluster.slice(0, 2).includes(n))
  .sort((a, b) => g1Score(b) - g1Score(a));
const pw = parents.map((_, i) => parents.length - i); // best history score gets the most children
const pick = () => { let x = R() * pw.reduce((a, b) => a + b, 0); for (let i = 0; i < parents.length; i++) { x -= pw[i]; if (x <= 0) return parents[i]; } return parents[0]; };
const lead = n => (gen1[n - 1].trust[0] >= gen1[n - 1].trust[1] ? 0 : 1); // Trend (0) or Momentum (1)

// ---- 3. Genomes ----
function analysts(must, bigChance) {
  const an = [must];
  if (R() < bigChance) an.push(4);
  const want = int(3, 5);
  while (an.length < want) { const k = Math.floor(R() * POOL.length); if (!an.includes(k)) an.push(k); }
  return an.sort((a, b) => a - b);
}
function fresh() { // traits that are new in Generation 2 (no parent has them yet)
  return {
    rw: int(16, 96), rth: r4(between(0.15, 0.45)), hurdle: r4(between(1, 3)), minHold: int(2, 16),
    trail: R() < 0.3 ? 0 : r4(between(0.01, 0.04)), sq: r4(between(0.5, 0.8)),
  };
}
const mut = (x, f = 0.15) => x * (1 + (R() * 2 - 1) * f);
function child(a, b) {
  const A = g1.traits(a - 1), B = g1.traits(b - 1), from = () => (R() < 0.5 ? A : B);
  const fast = clamp(Math.round(mut(from().fast)), 3, 20);
  const t = {
    fast, slow: clamp(Math.round(mut(from().slow)), Math.ceil(fast * 2.5), 200),
    look: clamp(Math.round(mut(from().look)), 4, 48),
    chan: clamp(Math.round(mut(from().chan)), 70, 150),
    win: clamp(Math.round(mut(from().win)), 10, 60), z: r4(clamp(mut(from().z), 1, 2.5)),
    memory: r4(clamp(mut(from().memory, 0.02), 0.9, 0.995)), enter: r4(clamp(mut(from().enter), 0.08, 0.3)),
    band: r4(clamp(mut(from().band), 0.15, 0.4)), stop: r4(clamp(mut(from().stop), 0.01, 0.029)),
    cool: clamp(Math.round(mut(from().cool)), 2, 16),
    lev: r4(clamp(mut(from().risk * 3, 0.1), 1.5, 3)),
    an: analysts(lead(a), 0.7),
    ...fresh(),
  };
  t.bias = [0, 1, 2, 3].map(k => r4(from().bias[k])).concat([r4(between(0, 0.5)), r4(between(0, 0.5)), r4(between(0, 0.5))]);
  return t;
}
function random() {
  const fast = int(3, 20);
  return {
    fast, slow: Math.min(200, Math.round(fast * between(2.5, 6))), look: int(4, 48), chan: int(10, 150),
    win: int(10, 60), z: r4(between(1, 2.5)), memory: r4(between(0.9, 0.995)), enter: r4(between(0.08, 0.3)),
    band: r4(between(0.15, 0.4)), stop: r4(between(0.01, 0.05)), cool: int(2, 16), lev: r4(between(1.5, 3)),
    an: analysts(Math.floor(R() * POOL.length), 0.3), ...fresh(),
    bias: POOL.map(() => r4(between(0, 0.5))),
  };
}

const pool = [];
for (let i = 0; i < POOL_SIZE; i++) {
  const a = pick(); let b = pick(); while (b === a) b = pick();
  pool.push({ kind: "g2", t: child(a, b), parents: [a, b].sort((x, y) => x - y) });
}
const poolRes = run(buildDefs(pool).slice(1), C, VOL, trainStarts);
log(`Bred pool of ${POOL_SIZE} scored on training history`);
const active = r => r.tradesPer >= MIN_TRADES && r.tradesPer <= MAX_TRADES;
const order = pool.map((p, i) => [p, poolRes[i]]).sort((x, y) => (active(y[1]) - active(x[1])) || (y[1].score - x[1].score));
const perPair = {}, bred = [];
for (const [p, r] of order) {
  const k = p.parents.join("x");
  if ((perPair[k] || 0) >= 6) continue;
  perPair[k] = (perPair[k] || 0) + 1;
  bred.push({ ...p, train: r });
  if (bred.length === 70) break;
}

// ---- 4. The generation ----
const newcomers = Array.from({ length: 20 }, () => ({ kind: "g2", t: random() }));
const roster = [
  ...bred.map((p, i) => ({ id: "B" + (i + 1), name: "Bred " + (i + 1), group: "Bred", fam: "Bred " + (Math.floor(i / 10) * 10 + 1) + "–" + (Math.floor(i / 10) * 10 + 10),
    s: p.parents.join(" × "), parents: p.parents, kind: "g2", t: p.t })),
  ...newcomers.map((p, i) => ({ id: "N" + (i + 1), name: "New " + (i + 1), group: "New", fam: i < 10 ? "New 1–10" : "New 11–20",
    s: "random", kind: "g2", t: p.t })),
  ...PARENTS.map(n => ({ id: "G1-" + n, name: "Agent " + n + " (Gen 1)", group: "Carry-over", fam: "Carry-over",
    s: n === 66 ? "Gen 1 best timed-out" : "Gen 1 escapee", kind: "g1", n })),
];
const defs = buildDefs(roster);

// ---- 5. Judge on unseen history and on shuffled prices ----
function shuffled() { // same test-period moves in random order: no real trends to find
  const r = prng(SEED + 1), c = C.slice(), v = VOL.slice();
  const idx = []; for (let i = split; i < N; i++) idx.push(i);
  for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
  for (let k = 0; k < idx.length; k++) { const i = idx[k]; c[split + k] = c[split + k - 1] * (C[i] / C[i - 1]); v[split + k] = VOL[i]; }
  return [c, v];
}
const test = run(defs, C, VOL, testStarts);
log("Generation 2 judged on unseen history");
const [SC, SV] = shuffled();
const luck = run(defs, SC, SV, testStarts);
log("Luck check done");
const train = run(defs, C, VOL, trainStarts);

const summary = (res, idxs) => {
  const g = idxs.map(i => res[i]);
  return { agents: g.length, score: +avg(g.map(x => x.score)).toFixed(2), ret: +avg(g.map(x => x.ret)).toFixed(2),
    vsBH: +avg(g.map(x => x.vsBH)).toFixed(2), dd: +avg(g.map(x => x.dd)).toFixed(2),
    escapes: +(100 * avg(g.map(x => x.escRate))).toFixed(1), eliminations: +(100 * avg(g.map(x => x.elimRate))).toFixed(1),
    trades: +avg(g.map(x => x.tradesPer)).toFixed(1) };
};
const groups = { Bred: [], New: [], "Carry-over": [] };
defs.forEach((d, i) => { if (i) groups[d.group].push(i); });
const table = which => Object.fromEntries([["Buy and Hold", summary(which, [0])], ...Object.entries(groups).map(([k, v]) => [k, summary(which, v)])]);
const report = {
  generation: GENERATION, bredOn: new Date().toISOString().slice(0, 10),
  data: `Bitstamp BTC/USD, ${new Date(data.t0 * 1000).toISOString().slice(0, 10)} to ${new Date((data.t0 + (N - 1) * data.g) * 1000).toISOString().slice(0, 10)}, 15-minute candles`,
  weeks: { training: trainStarts.length, unseen: testStarts.length },
  unseenFrom: new Date((data.t0 + split * data.g) * 1000).toISOString().slice(0, 10),
  scoring: `average over one-week stretches of (return minus Buy and Hold) minus ${DD_PENALTY} x worst drawdown, in points`,
  activeBar: `${MIN_TRADES}-${MAX_TRADES} trades a week`, activeInPool: poolRes.filter(active).length, poolSize: POOL_SIZE,
  bredBeatLuck: bred.filter((b, i) => test[i + 1].score > luck[i + 1].score).length,
  parents: parents.map(n => ({ agent: n, historyScore: +g1Score(n).toFixed(2), children: bred.filter(b => b.parents.includes(n)).length })),
  droppedSameCandle: SAME_CANDLE.filter(n => !parents.includes(n)),
  gen1Top: gen1.map((r, i) => [i + 1, r.score]).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([n, s]) => ({ agent: n, historyScore: +s.toFixed(2) })),
  training: table(train), unseen: table(test), luck: table(luck),
  perAgent: Object.fromEntries(defs.slice(1).map((d, j) => [d.id, { unseen: +test[j + 1].score.toFixed(2), luck: +luck[j + 1].score.toFixed(2), training: +train[j + 1].score.toFixed(2) }])),
};
fs.writeFileSync(new URL("../lib/roster.js", import.meta.url),
  "// Written by tools/breed.mjs. Do not edit by hand: re-run the breeder instead.\n" +
  "export default " + JSON.stringify({ generation: GENERATION, report, agents: roster.map(({ ...a }) => a) }) + ";\n");
console.log(JSON.stringify({ activeInPool: report.activeInPool, bredBeatLuck: report.bredBeatLuck, parents: report.parents, dropped: report.droppedSameCandle, gen1Top: report.gen1Top, training: report.training, unseen: report.unseen, luck: report.luck }, null, 1));
log("Wrote lib/roster.js");
