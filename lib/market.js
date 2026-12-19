// Running totals over a price list, so Generation 2 analysts read any window in one step.
// c = closes, v = volumes. "e" everywhere means: use the first e candles; the latest is c[e-1].

export function market(c, v) {
  const n = c.length;
  const P = new Float64Array(n + 1), Q = new Float64Array(n + 1), S = new Float64Array(n + 1);
  const A = new Float64Array(n + 1), W = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    const x = c[i], prev = i ? c[i - 1] : x, r = x / prev - 1;
    P[i + 1] = P[i] + x; Q[i + 1] = Q[i] + x * x; S[i + 1] = S[i] + r * r;
    A[i + 1] = A[i] + Math.abs(x - prev); W[i + 1] = W[i] + ((v && v[i]) || 0);
  }
  // Sparse tables for the highest and lowest price in any range.
  const lg = new Uint8Array(n + 1); for (let i = 2; i <= n; i++) lg[i] = lg[i >> 1] + 1;
  const mx = [Float64Array.from(c)], mn = [Float64Array.from(c)];
  for (let k = 1; (1 << k) <= n; k++) {
    const a = mx[k - 1], b = mn[k - 1], h = 1 << (k - 1), m = n - (1 << k) + 1;
    const X = new Float64Array(m), N = new Float64Array(m);
    for (let i = 0; i < m; i++) { X[i] = a[i] > a[i + h] ? a[i] : a[i + h]; N[i] = b[i] < b[i + h] ? b[i] : b[i + h]; }
    mx.push(X); mn.push(N);
  }
  return { c, n, P, Q, S, A, W, lg, mx, mn };
}

export const mean = (M, e, n) => (M.P[e] - M.P[e - n]) / n;
export const sd = (M, e, n, m) => Math.sqrt(Math.max(0, (M.Q[e] - M.Q[e - n]) / n - m * m));
export const vol = (M, e, n) => Math.sqrt((M.S[e] - M.S[e - n]) / n) || 1e-4; // typical size of one candle's move
export const avgVolume = (M, e, n) => (M.W[e] - M.W[e - n]) / n;
// Efficiency ratio: 1 = price moved in a straight line over n candles, near 0 = chop.
export const er = (M, e, n) => { const path = M.A[e] - M.A[e - n]; return path > 0 ? Math.abs(M.c[e - 1] - M.c[e - 1 - n]) / path : 0; };
// Highest and lowest of the n candles before the latest one.
export function hiLo(M, e, n) {
  const l = e - 1 - n, r = e - 2, k = M.lg[r - l + 1], j = r - (1 << k) + 1;
  return [Math.max(M.mx[k][l], M.mx[k][j]), Math.min(M.mn[k][l], M.mn[k][j])];
}
