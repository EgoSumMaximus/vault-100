// Shared by the live Vault and the history test: build the agents from a roster and
// trade one candle. Keeping one copy of this code means the history test measures
// exactly what goes live.
import * as g1 from "./gen1.js";
import * as g2 from "./gen2.js";

export const START = 50;          // fake dollars per agent
export const COST = 0.0015;       // 0.15% of each trade for fees and slippage
export const FUND = 0.0000029;    // per candle, on borrowed money or a short (~10% a year)
export const NEED = Math.max(g1.NEED, g2.NEED);

const r2 = x => Math.round(x * 100) / 100;

// A roster entry is either {kind:"g1", n} (Generation 1's Agent n, unchanged) or
// {kind:"g2", t:{...traits}}. Returns the agent definitions, benchmark first.
export function buildDefs(roster) {
  const defs = [{ id: "bnh", kind: "bnh", fam: "Benchmark", name: "Buy and Hold (benchmark)", s: "1x long", group: "Benchmark" }];
  for (const a of roster) {
    const t = a.kind === "g1" ? g1.traits(a.n - 1) : a.t;
    defs.push({ ...a, t });
  }
  return defs;
}

export function newBot(def) {
  const base = { id: def.id, cash: START, units: 0, frac: 0, equity: START, peak: START, dd: 0,
    status: "trapped", trades: 0, age: 0, doneAt: null };
  if (def.kind === "g1") return { ...base, ...g1.mind(def.t) };
  if (def.kind === "g2") return { ...base, ...g2.mind(def.t) };
  return base;
}

function rebalance(b, p, want, band) {
  const eq = b.cash + b.units * p, have = b.units * p / eq;
  const flip = Math.sign(want) !== Math.sign(have);
  if (!flip && Math.abs(want - have) < band) return;
  if (want === 0 && have === 0) return;
  const diff = want * eq - b.units * p;
  b.cash -= diff + Math.abs(diff) * COST;
  b.units += diff / p;
  b.trades++;
  if (flip || have === 0) { b.entry = p; b.entryEq = eq; b.best = p; b.held = 0; }
}

// Let an agent study a candle without trading (warm-up).
export function study(b, def, h, M, e) {
  if (def.kind === "g1") { g1.learn(b, def.t, h, e); g1.think(b, def.t, h, e); }
  else if (def.kind === "g2") { g2.learn(b, def.t, M, e); g2.think(b, def.t, M, e); }
}

// Trade one candle. h = closes, M = market(h, volumes), e = candles available (latest is h[e-1]).
export function stepBot(b, def, h, M, e, st) {
  if (b.status !== "trapped") return;
  b.age++;
  const p = h[e - 1], t = def.t;
  if (def.kind === "bnh") rebalance(b, p, 1, 0.02);
  else if (def.kind === "g1") {
    g1.learn(b, t, h, e);
    b.conv = r2(g1.think(b, t, h, e));
    rebalance(b, p, g1.decide(b, t, h, e, b.conv, st, START), t.band);
  } else {
    g2.learn(b, t, M, e);
    b.conv = r2(g2.think(b, t, M, e));
    rebalance(b, p, g2.decide(b, t, M, e, b.conv, st, START, COST), t.band);
  }
  const pos = b.units * p;
  const borrowed = pos < 0 ? -pos : Math.max(0, pos - (b.cash + pos));
  b.cash -= borrowed * FUND;
  const eq = b.cash + b.units * p;
  b.equity = eq; b.frac = eq > 0 ? b.units * p / eq : 0;
  b.peak = Math.max(b.peak, eq); b.dd = Math.min(b.dd, eq / b.peak - 1);
  if (def.kind === "bnh") return; // the benchmark never escapes or gets eliminated
  if (eq >= START * (1 + st.tgt / 100)) { b.status = "escaped"; b.cash = eq; b.units = 0; b.frac = 0; b.doneAt = st.liveCount; }
  else if (eq <= START * (1 - st.los / 100)) { b.status = "dead"; b.cash = Math.max(0, eq); b.units = 0; b.frac = 0; b.doneAt = st.liveCount; }
}
