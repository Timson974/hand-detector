// Experiment log: every verification attempt (genuine or impostor) is stored with its score,
// so FAR / FRR / EER can be computed for the MSc write-up and exported as CSV.
const KEY = "hand-detector:experiment";

export function loadLog() {
  try { return JSON.parse(localStorage.getItem(KEY)) ?? []; } catch { return []; }
}
export function logAttempt(row) {
  const rows = loadLog();
  rows.push(row);
  localStorage.setItem(KEY, JSON.stringify(rows));
}
export function clearLog() {
  localStorage.removeItem(KEY);
}

const COLUMNS = ["ts", "participant", "label", "lighting", "profile", "score", "second", "threshold", "frames", "delegate", "accepted"];

export function toCSV(rows) {
  const esc = (v) => {
    const s = String(v ?? "");
    return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return "﻿" + [COLUMNS.join(","), ...rows.map((r) => COLUMNS.map((c) => esc(r[c])).join(","))].join("\n");
}

const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);

// Score = distance to the best profile (lower = more similar).
// FRR = genuine attempts rejected (score >= thr); FAR = impostor attempts accepted (score < thr).
export function computeStats(rows, threshold) {
  const g = rows.filter((r) => r.label === "genuine").map((r) => +r.score);
  const im = rows.filter((r) => r.label === "impostor").map((r) => +r.score);
  const rates = (thr) => ({
    frr: g.length ? g.filter((s) => s >= thr).length / g.length : NaN,
    far: im.length ? im.filter((s) => s < thr).length / im.length : NaN,
  });
  const cur = rates(threshold);
  let eer = null;
  if (g.length && im.length) {
    for (let i = 0; i <= 120; i++) {
      const t = i * 0.0025; // integer steps avoid floating-point drift
      const { frr, far } = rates(t);
      const d = Math.abs(frr - far);
      if (!eer || d < eer.d) eer = { d, thr: t, value: (frr + far) / 2 };
    }
  }
  return { nGenuine: g.length, nImpostor: im.length, cur, eer, meanGenuine: mean(g), meanImpostor: mean(im) };
}

const pct = (x) => (Number.isFinite(x) ? (x * 100).toFixed(1) + "%" : "—");
const num = (x) => (Number.isFinite(x) ? x.toFixed(3) : "—");

export function statsText(rows, threshold) {
  if (!rows.length) return "Данных пока нет.";
  const s = computeStats(rows, threshold);
  const lines = [
    `Попыток: ${rows.length} (свои ${s.nGenuine}, чужие ${s.nImpostor})`,
    `Порог сейчас ${threshold.toFixed(3)}: FRR ${pct(s.cur.frr)} · FAR ${pct(s.cur.far)}`,
    s.eer ? `EER ≈ ${pct(s.eer.value)} при пороге ${s.eer.thr.toFixed(4)}` : "EER: нужны и свои, и чужие попытки",
    `Средний score: свои ${num(s.meanGenuine)} · чужие ${num(s.meanImpostor)}`,
  ];
  return lines.join("\n");
}
