// Feature extraction + matching.
// Feature vector = all 210 pairwise 3D distances between the 21 hand world-landmarks,
// divided by a reference length (wrist -> middle-finger MCP) => scale/distance invariant.
// NOTE: this is hand GEOMETRY (shape/proportions), a weak biometric. Real palm-vein needs NIR hardware.

const N = 21;
const PAIRS = [];
for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) PAIRS.push([i, j]);
export const FEATURE_LEN = PAIRS.length;

const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

export function extract(world) {
  const ref = dist(world[0], world[9]) || 1e-6;
  const v = new Float32Array(FEATURE_LEN);
  for (let k = 0; k < FEATURE_LEN; k++) v[k] = dist(world[PAIRS[k][0]], world[PAIRS[k][1]]) / ref;
  return v;
}

// Open palm check on normalized image landmarks: fingertips farther from wrist than their PIP joints.
export function isOpenPalm(lm) {
  const tips = [8, 12, 16, 20];
  const pips = [6, 10, 14, 18];
  const d2 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const wrist = lm[0];
  return tips.every((t, i) => d2(lm[t], wrist) > d2(lm[pips[i]], wrist) * 1.15);
}

// Hand must be big enough in frame (not too far) — reference length in normalized image units.
export function handSize(lm) {
  return Math.hypot(lm[0].x - lm[9].x, lm[0].y - lm[9].y);
}

export function average(vectors) {
  const out = new Float32Array(FEATURE_LEN);
  for (const v of vectors) for (let k = 0; k < FEATURE_LEN; k++) out[k] += v[k];
  for (let k = 0; k < FEATURE_LEN; k++) out[k] /= vectors.length;
  return out;
}

// Per-feature median (robust to outlier frames)
export function median(vectors) {
  const out = new Float32Array(FEATURE_LEN);
  const col = new Array(vectors.length);
  for (let k = 0; k < FEATURE_LEN; k++) {
    for (let i = 0; i < vectors.length; i++) col[i] = vectors[i][k];
    col.sort((a, b) => a - b);
    const m = col.length >> 1;
    out[k] = col.length % 2 ? col[m] : (col[m - 1] + col[m]) / 2;
  }
  return out;
}

// Mean absolute difference between two feature vectors (lower = more similar).
export function distance(a, b) {
  let s = 0;
  for (let k = 0; k < FEATURE_LEN; k++) s += Math.abs(a[k] - b[k]);
  return s / FEATURE_LEN;
}

// Find best profile. Returns { profile, score, second } where score is distance to best.
export function bestMatch(vec, profiles) {
  let best = null, bestD = Infinity, secondD = Infinity;
  for (const p of profiles) {
    const d = distance(vec, Float32Array.from(p.template));
    if (d < bestD) { secondD = bestD; bestD = d; best = p; }
    else if (d < secondD) secondD = d;
  }
  return { profile: best, score: bestD, second: secondD };
}
