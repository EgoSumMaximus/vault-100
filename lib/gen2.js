// Generation 2 rules. What changed from Generation 1 (see the Vault 100 Watch doc):
//  1. Read the market's mood: a trend-vs-chop detector decides which analysts get a vote.
//  2. Make trading cost them: a trade opens only when the expected move clearly beats the
//     fee, and every agent has a minimum holding time.
//  3. No more parked agents: trade size shrinks gradually as an agent loses money,
//     replacing Generation 1's cliff near $46.
//  4. Trailing stops, as a trait, to lock in gains on the way up.
//  5. Parents picked on more than escapes, and  6. a luck check: both happen in the
//     history test (tools/breed.mjs), before a generation goes live.
//  7. Evolution picks the analysts: seven in the pool, each agent listens to 3 to 5.
import { mean, sd, vol, avgVolume, er, hiLo } from "./market.js";

export const POOL = ["Trend", "Momentum", "Breakout", "Reversion", "Big Picture", "Volume", "Squeeze"];
const BIG = 4, VOLU = 5, SQZ = 6, REV = 3;
export const NEED = 1000;          // candles needed before an agent can read every analyst (Big Picture looks back 10 days)
const STOP_ROOM = 0.6;             // a full stop-out may cost at most this share of the room above the floor
const MIN_SIZE = 0.15;             // the smallest share of normal size an agent keeps as it loses money

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

function reading(M, e, t, k, v) {
  const c = M.c, p = c[e - 1];
  switch (k) {
    case 0: return Math.tanh((mean(M, e, t.fast) / mean(M, e, t.slow) - 1) / (v * 2));
    case 1: return Math.tanh((p / c[e - 1 - t.look] - 1) / (v * Math.sqrt(t.look)));
    case 2: { const [hi, lo] = hiLo(M, e, t.chan); return p > hi ? 1 : p < lo ? -1 : 0; }
    case 3: { const m = mean(M, e, t.win); return -Math.tanh((p - m) / (sd(M, e, t.win, m) || 1) / t.z); }
    case 4: { // Big Picture: do the 4-hour and daily trends agree?
      const four = Math.tanh((mean(M, e, 96) / mean(M, e, 384) - 1) / (v * 6));
      const day = Math.tanh((p / mean(M, e, 960) - 1) / (v * 12));
      return (four + day) / 2;
    }
    case 5: { // Volume: trust a move only when it comes with more volume than usual
      const base = avgVolume(M, e, 96);
      if (!(base > 0)) return 0;
      const ratio = avgVolume(M, e, 4) / base;
      return Math.tanh((p / c[e - 5] - 1) / (v * 2)) * clamp(ratio - 1, -1, 1);
    }
    case 6: { // Squeeze: stand aside while volatility is coiled; follow the break when it releases
      const coiledBefore = vol(M, e - 24, 48) / vol(M, e - 24, 200) < t.sq;
      const now = vol(M, e, 8) / vol(M, e, 200);
      if (coiledBefore && now > 1.2) return Math.sign(p - mean(M, e, 20));
      return 0;
    }
  }
  return 0;
}

export function mind(t) {
  return { trust: t.bias.slice(), read: [0, 0, 0, 0, 0, 0, 0], conv: 0, lead: null, mood: 0, aside: false,
    entry: 0, entryEq: 50, best: 0, held: 0, coolLeft: 0, stops: 0, trails: 0 };
}

// Score each analyst on whether its last reading called this candle right.
export function learn(b, t, M, e) {
  if (e < NEED + 1) return;
  const r = M.c[e - 1] / M.c[e - 2] - 1, v = vol(M, e, 48);
  for (const k of t.an) b.trust[k] = b.trust[k] * t.memory + b.read[k] * (r / v) * (1 - t.memory);
}

export function think(b, t, M, e) {
  if (e < NEED) return 0;
  const v = vol(M, e, 48);
  // 1. Market mood: 1 = trending, 0 = choppy.
  const mood = clamp((er(M, e, t.rw) - t.rth) / 0.15 + 0.5, 0, 1);
  b.mood = Math.round(mood * 100) / 100;
  let num = 0, den = 0, best = -1, bestW = -1;
  b.aside = false;
  for (const k of t.an) {
    const x = reading(M, e, t, k, v);
    b.read[k] = x;
    if (k === SQZ && x === 0 && vol(M, e, 48) / vol(M, e, 200) < t.sq) b.aside = true;
    const gate = k === REV ? 1 - mood : k === SQZ ? 1 : mood;
    const w = gate * clamp(0.5 + b.trust[k], 0, 1.5);
    num += w * x; den += w;
    const pull = w * (Math.abs(x) + 0.01); // the analyst pulling hardest right now
    if (pull > bestW) { bestW = pull; best = k; }
  }
  b.lead = POOL[best];
  let c = den > 0 ? clamp(num / den, -1, 1) : 0;
  // Big Picture also vetoes trades that fight the bigger trend.
  if (t.an.includes(BIG) && Math.sign(c) === -Math.sign(b.read[BIG])) c *= 1 - 0.7 * Math.abs(b.read[BIG]);
  return c;
}

export function decide(b, t, M, e, c, st, START, COST) {
  const p = M.c[e - 1], held = b.frac, dir = Math.sign(held), eq = b.equity;
  const floor = START * (1 - st.los / 100);
  if (b.coolLeft > 0) { b.coolLeft--; return 0; }
  if (dir !== 0) {
    b.held++;
    // 4. Trailing stop: once a trade is up by the trail distance, it may give back at most that much.
    if (t.trail > 0) {
      b.best = dir > 0 ? Math.max(b.best, p) : Math.min(b.best, p);
      const gain = dir > 0 ? b.best / b.entry - 1 : 1 - b.best / b.entry;
      if (gain >= t.trail && (dir > 0 ? p < b.best * (1 - t.trail) : p > b.best * (1 + t.trail))) {
        b.coolLeft = t.cool; b.trails++; return 0;
      }
    }
    // Stop-loss, capped so it always fires before the elimination line.
    const eq0 = b.entryEq || eq, room = Math.max(0, eq0 - floor) / eq0;
    const dist = Math.min(t.stop, room / Math.max(Math.abs(held), 0.01) * 0.9);
    if (dir > 0 && p < b.entry * (1 - dist) || dir < 0 && p > b.entry * (1 + dist)) {
      b.coolLeft = t.cool; b.stops++; return 0;
    }
    if (b.held < t.minHold) return held; // 2. minimum holding time
    const same = Math.sign(c) === dir;
    if (same && Math.abs(c) < t.enter * 0.25) return 0;
    if (!same && Math.abs(c) < t.enter) return held;
  } else {
    if (Math.abs(c) < t.enter || b.aside) return 0;
  }
  // 2. Fee hurdle for a new trade: the move it expects must clearly beat a round trip's fees.
  if (dir === 0 || Math.sign(c) !== dir) {
    const expected = Math.abs(c) * vol(M, e, 48) * Math.sqrt(Math.max(t.minHold, 1));
    if (expected < t.hurdle * 2 * COST) return 0;
  }
  const calm = clamp(vol(M, e, 200) / vol(M, e, 24), 0.4, 1);
  let size = clamp(Math.abs(c) * 2, 0, 1) * t.lev * calm;
  // 3. Gradual size cut as the agent loses money, instead of parking it.
  const room = clamp((eq - floor) / (START - floor), 0, 1);
  const shrink = Math.max(MIN_SIZE, room);
  size *= shrink;
  const left = (START * (1 + st.tgt / 100) - eq) / (START * st.tgt / 100);
  if (left < 0.35 && Math.abs(c) >= t.enter) size = t.lev * shrink; // near the escape line: press to finish
  size = Math.min(size, STOP_ROOM * Math.max(0, eq - floor) / (eq * t.stop));
  return Math.sign(c) * size;
}
