// Generation 1 rules, kept exactly as they ran live (Dec 8 to Dec 14, 2026), for the
// 10 carry-over agents. Every helper reads the first e prices of h, so the same code
// runs on the live price list and inside the history test.

export const MAX_LEV = 3, MIN_LEV = 1.5;
const STOP_ROOM = 0.6, GUARD = 1, GROUPS = 10, PER = 10;
export const NEED = 220;
export const ANALYSTS = ["Trend", "Momentum", "Breakout", "Reversion"];
export const LEVELS = ["Timid", "Careful", "Cautious", "Steady", "Balanced", "Keen", "Bold", "Daring", "Reckless", "All-in"];

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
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

function mean(h, e, n) { let s = 0; for (let i = e - n; i < e; i++) s += h[i]; return s / n; }
function sd(h, e, n, m) { let s = 0; for (let i = e - n; i < e; i++) s += (h[i] - m) ** 2; return Math.sqrt(s / n); }
function vol(h, e, n) { let s = 0; for (let i = e - n; i < e; i++) s += (h[i] / h[i - 1] - 1) ** 2; return Math.sqrt(s / n) || 1e-4; }
function hiLo(h, e, n) {
  let hi = -Infinity, lo = Infinity;
  for (let i = e - 1 - n; i < e - 1; i++) { if (h[i] > hi) hi = h[i]; if (h[i] < lo) lo = h[i]; }
  return [hi, lo];
}

function readings(h, e, t) {
  const p = h[e - 1], v = vol(h, e, 48);
  const fa = mean(h, e, t.fast), sl = mean(h, e, t.slow);
  const trend = Math.tanh((fa / sl - 1) / (v * 2));
  const momentum = Math.tanh((p / h[e - 1 - t.look] - 1) / (v * Math.sqrt(t.look)));
  const [hi, lo] = hiLo(h, e, t.chan);
  const breakout = p > hi ? 1 : p < lo ? -1 : 0;
  const m = mean(h, e, t.win), z = (p - m) / (sd(h, e, t.win, m) || 1);
  const reversion = -Math.tanh(z / t.z);
  return [trend, momentum, breakout, reversion];
}

// Agent i's traits (i = 0..99 for Agents 1..100), exactly as Generation 1 drew them.
export function traits(i) {
  const r = prng(1000 + i * 7919), g = Math.floor(i / PER);
  const fast = int(r, 3, 20);
  return {
    risk: (MIN_LEV + g * (MAX_LEV - MIN_LEV) / (GROUPS - 1)) / MAX_LEV,
    fast, slow: Math.min(200, Math.round(fast * between(r, 2.5, 6))),
    look: int(r, 4, 48), chan: int(r, 10, 100),
    win: int(r, 10, 60), z: between(r, 1, 2.5),
    memory: between(r, 0.9, 0.995), enter: between(r, 0.08, 0.3),
    band: between(r, 0.15, 0.4), stop: between(r, 0.01, 0.05),
    cool: int(r, 2, 16), bias: ANALYSTS.map(() => between(r, 0, 0.5)),
    level: LEVELS[g],
  };
}

export function mind(t) { return { trust: t.bias.slice(), read: [0, 0, 0, 0], conv: 0, lead: null, entry: 0, entryEq: 50, coolLeft: 0, stops: 0, saves: 0 }; }

export function learn(b, t, h, e) {
  if (e < NEED + 1) return;
  const r = h[e - 1] / h[e - 2] - 1, v = vol(h, e, 48);
  for (let k = 0; k < 4; k++) b.trust[k] = b.trust[k] * t.memory + b.read[k] * (r / v) * (1 - t.memory);
}

export function think(b, t, h, e) {
  if (e < NEED) return 0;
  b.read = readings(h, e, t);
  let w = 0, c = 0, best = -1;
  for (let k = 0; k < 4; k++) {
    const tr = Math.max(0, b.trust[k]);
    w += tr; c += tr * b.read[k];
    if (best < 0 || b.trust[k] > b.trust[best]) best = k;
  }
  b.lead = ANALYSTS[best];
  return w > 0 ? clamp(c / w, -1, 1) : 0;
}

export function decide(b, t, h, e, c, st, START) {
  const p = h[e - 1], held = b.frac, dir = Math.sign(held);
  if (b.coolLeft > 0) { b.coolLeft--; return 0; }
  const floor = START * (1 - st.los / 100);
  if (dir !== 0 && b.equity <= floor + GUARD) { b.coolLeft = t.cool * 2; b.saves = (b.saves || 0) + 1; return 0; }
  if (dir !== 0) {
    const eq0 = b.entryEq || b.equity, room = Math.max(0, eq0 - floor) / eq0;
    const dist = Math.min(t.stop, room / Math.max(Math.abs(held), 0.01) * 0.9);
    if (dir > 0 && p < b.entry * (1 - dist) || dir < 0 && p > b.entry * (1 + dist)) {
      b.coolLeft = t.cool; b.stops++; return 0;
    }
  }
  if (dir !== 0) {
    const same = Math.sign(c) === dir;
    if (same && Math.abs(c) < t.enter * 0.25) return 0;
    if (!same && Math.abs(c) < t.enter) return held;
  } else if (Math.abs(c) < t.enter) return 0;
  const calm = clamp(vol(h, e, 200) / vol(h, e, 24), 0.4, 1);
  let size = clamp(Math.abs(c) * 2, 0, 1) * t.risk * MAX_LEV * calm;
  const eq = b.equity, goal = START * (1 + st.tgt / 100);
  const room = (eq - floor) / (START * st.los / 100);
  const left = (goal - eq) / (START * st.tgt / 100);
  if (room < 0.35) size *= clamp(room / 0.35, 0.3, 1);
  else if (left < 0.35 && Math.abs(c) >= t.enter) size = t.risk * MAX_LEV;
  const cap = STOP_ROOM * Math.max(0, eq - floor) / (eq * t.stop);
  size = Math.min(size, cap);
  if (dir === 0 && eq <= floor + 2 * GUARD && Math.abs(c) < Math.max(0.6, 2 * t.enter)) return 0;
  return Math.sign(c) * size;
}
