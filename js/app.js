import { startCamera, stopCamera } from "./camera.js";
import { createDetector, detect, CONNECTIONS } from "./detector.js";
import { extract, isOpenPalm, handSize, median, bestMatch } from "./features.js";
import { loadProfiles, addProfile, removeProfile, clearProfiles, loadSettings, saveSettings } from "./store.js";
import { runAction } from "./actions.js";

const $ = (id) => document.getElementById(id);
const video = $("video");
const canvas = $("overlay");
const ctx = canvas.getContext("2d");

const ENROLL_SAMPLES = 12;
const MIN_HAND_SIZE = 0.12; // hand must fill enough of the frame
const COOLDOWN_MS = 3000;

let settings = loadSettings();
let landmarker = null;
let running = false;
let lastVideoTime = -1;
let mode = "verify"; // 'verify' | 'enroll'
let buffer = []; // feature vectors for current attempt
let enroll = null; // { name, action, samples: [] }
let cooldownUntil = 0;

// ---------- UI helpers ----------
function banner(text, cls = "") {
  const b = $("banner");
  b.textContent = text;
  b.className = "banner " + cls;
}
function setStatus(text, ok = false) {
  const s = $("status");
  s.textContent = text;
  s.className = "pill" + (ok ? " ok" : "");
}
function showHud(count, total) {
  $("hud").classList.remove("hidden");
  $("hudCount").textContent = `${count}/${total}`;
  $("hudBar").style.width = (count / total) * 100 + "%";
}
function hideHud() { $("hud").classList.add("hidden"); }
function updateDebug(hand) {
  const el = $("debug");
  if (!hand) { el.textContent = "рука: нет"; return; }
  const open = isOpenPalm(hand.landmarks);
  const big = handSize(hand.landmarks) >= MIN_HAND_SIZE;
  el.textContent = `рука: да · пальцы: ${open ? "ок" : "раскрой"} · расстояние: ${big ? "ок" : "ближе"}`;
}
function applyMirror() {
  video.classList.toggle("mirror", settings.mirror);
  canvas.classList.toggle("mirror", settings.mirror);
}

// ---------- Tabs ----------
document.querySelectorAll(".tabs button").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tabs button").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    btn.classList.add("active");
    $("tab-" + btn.dataset.tab).classList.add("active");
    if (btn.dataset.tab !== "enroll" && enroll) { enroll = null; mode = "verify"; hideHud(); }
    if (btn.dataset.tab === "profiles") renderProfiles();
    buffer = [];
  });
});

// ---------- Settings ----------
function initSettings() {
  $("thr").value = settings.threshold;
  $("thrVal").textContent = settings.threshold.toFixed(3);
  $("frames").value = settings.frames;
  $("framesVal").textContent = settings.frames;
  $("mirror").checked = settings.mirror;
  $("delegate").value = settings.delegate;
  applyMirror();
}
$("delegate").addEventListener("change", (e) => {
  settings.delegate = e.target.value;
  saveSettings(settings);
  // force re-creation of the detector with the new engine
  if (running) $("btnStop").click();
  landmarker?.close?.();
  landmarker = null;
  banner("Движок изменён — нажми «Старт камеры»");
});
$("thr").addEventListener("input", (e) => {
  settings.threshold = +e.target.value; $("thrVal").textContent = settings.threshold.toFixed(3); saveSettings(settings);
});
$("frames").addEventListener("input", (e) => {
  settings.frames = +e.target.value; $("framesVal").textContent = settings.frames; saveSettings(settings);
});
$("mirror").addEventListener("change", (e) => { settings.mirror = e.target.checked; applyMirror(); saveSettings(settings); });

// ---------- Profiles ----------
function renderProfiles() {
  const ul = $("profileList");
  const list = loadProfiles();
  ul.innerHTML = "";
  if (!list.length) { ul.innerHTML = "<li>Нет профилей</li>"; return; }
  for (const p of list) {
    const li = document.createElement("li");
    li.innerHTML = `<div><b>${escapeHtml(p.name)}</b><small>${p.action?.type ?? "none"} · ${new Date(p.created).toLocaleString()}</small></div>`;
    const del = document.createElement("button");
    del.textContent = "Удалить";
    del.className = "danger";
    del.onclick = () => { removeProfile(p.id); renderProfiles(); };
    li.appendChild(del);
    ul.appendChild(li);
  }
}
const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

$("btnClear").onclick = () => { if (confirm("Удалить все профили?")) { clearProfiles(); renderProfiles(); } };
$("btnExport").onclick = () => {
  const blob = new Blob([JSON.stringify(loadProfiles(), null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "hand-profiles.json";
  a.click();
  URL.revokeObjectURL(a.href);
};

// ---------- Enroll ----------
$("btnEnroll").onclick = () => {
  const name = $("enrollName").value.trim();
  if (!name) return banner("Введи имя профиля", "bad");
  if (!running) return banner("Сначала запусти камеру", "bad");
  enroll = {
    name,
    action: { type: $("actionType").value, value: $("actionValue").value.trim() },
    samples: [],
    startAt: performance.now() + 3000, // 3-second countdown to get the hand in position
  };
  mode = "enroll";
  buffer = [];
  $("enrollBar").style.width = "0%";
  showHud(0, ENROLL_SAMPLES);
  window.scrollTo({ top: 0, behavior: "smooth" }); // make sure the video + counter are visible
};

function finishEnroll() {
  const template = Array.from(median(enroll.samples));
  addProfile({ id: crypto.randomUUID(), name: enroll.name, action: enroll.action, template, created: Date.now() });
  const savedName = enroll.name;
  enroll = null;
  mode = "verify";
  buffer = [];
  cooldownUntil = performance.now() + 2500;
  navigator.vibrate?.(200);
  showHud(ENROLL_SAMPLES, ENROLL_SAMPLES);
  banner(`✅ Профиль «${savedName}» сохранён`, "ok");
  $("enrollText").textContent = `Профиль «${savedName}» сохранён. Теперь покажи ладонь снова для проверки.`;
  $("enrollName").value = "";
  setTimeout(hideHud, 2500);
  // switch to the Verify tab automatically
  document.querySelector('.tabs button[data-tab="verify"]').click();
}

// ---------- Verify ----------
function verifyBuffer() {
  const profiles = loadProfiles();
  if (!profiles.length) { banner("Нет профилей — зарегистрируй ладонь", "bad"); buffer = []; return; }
  const vec = median(buffer);
  const { profile, score, second } = bestMatch(vec, profiles);
  buffer = [];

  $("scoreText").textContent = `score: ${score.toFixed(4)} (порог ${settings.threshold.toFixed(3)})`;
  $("scoreBar").style.width = Math.min(100, (score / (settings.threshold * 2)) * 100) + "%";

  // Accept only if below threshold and clearly better than the 2nd-best profile.
  const unambiguous = !isFinite(second) || second - score > settings.threshold * 0.2;
  if (profile && score < settings.threshold && unambiguous) {
    $("result").textContent = `✅ ${profile.name}`;
    banner(`Привет, ${profile.name}!`, "ok");
    runAction(profile);
  } else {
    $("result").textContent = "❌ Не распознано";
    banner("Не распознано", "bad");
  }
  cooldownUntil = performance.now() + COOLDOWN_MS;
}

// ---------- Drawing ----------
function resizeCanvas() {
  if (canvas.width !== video.videoWidth) { canvas.width = video.videoWidth; canvas.height = video.videoHeight; }
}
function draw(hand) {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!hand) return;
  const { landmarks: lm } = hand;
  ctx.lineWidth = 3;
  ctx.strokeStyle = "rgba(56,189,248,.9)";
  for (const c of CONNECTIONS) {
    ctx.beginPath();
    ctx.moveTo(lm[c.start].x * canvas.width, lm[c.start].y * canvas.height);
    ctx.lineTo(lm[c.end].x * canvas.width, lm[c.end].y * canvas.height);
    ctx.stroke();
  }
  ctx.fillStyle = "#f8fafc";
  for (const p of lm) {
    ctx.beginPath();
    ctx.arc(p.x * canvas.width, p.y * canvas.height, 4, 0, Math.PI * 2);
    ctx.fill();
  }
}

// ---------- Main loop ----------
function loop() {
  if (!running) return;
  requestAnimationFrame(loop);
  if (video.currentTime === lastVideoTime || video.readyState < 2) return;
  lastVideoTime = video.currentTime;
  resizeCanvas();

  const hand = detect(landmarker, video, performance.now());
  draw(hand);
  updateDebug(hand);

  if (performance.now() < cooldownUntil) return;

  // Enrollment countdown: time to get the hand in front of the camera
  if (mode === "enroll" && enroll && performance.now() < enroll.startAt) {
    banner(`Приготовься… ${Math.ceil((enroll.startAt - performance.now()) / 1000)} — подними открытую ладонь к камере`);
    return;
  }

  const inEnroll = mode === "enroll" && enroll;
  if (!hand) { buffer = []; banner(inEnroll ? "Не вижу руку — подними ладонь в кадр" : "Покажи ладонь"); return; }
  if (!isOpenPalm(hand.landmarks)) { buffer = []; banner("Раскрой ладонь: пальцы прямо и вместе"); return; }
  if (handSize(hand.landmarks) < MIN_HAND_SIZE) { buffer = []; banner("Поднеси ладонь ближе к камере"); return; }

  const vec = extract(hand.world);

  if (inEnroll) {
    enroll.samples.push(vec);
    const n = enroll.samples.length;
    $("enrollBar").style.width = (n / ENROLL_SAMPLES) * 100 + "%";
    showHud(n, ENROLL_SAMPLES);
    banner(`Записываю ладонь… держи ровно (${n}/${ENROLL_SAMPLES})`);
    if (n >= ENROLL_SAMPLES) finishEnroll();
    return;
  }

  buffer.push(vec);
  banner(`Сканирование… ${buffer.length}/${settings.frames}`);
  if (buffer.length >= settings.frames) verifyBuffer();
}

// ---------- Start / Stop ----------
$("btnStart").onclick = async () => {
  try {
    $("btnStart").disabled = true;
    banner("Запуск камеры…");
    await startCamera(video);
    if (!landmarker) { setStatus("загрузка модели…"); landmarker = await createDetector(settings.delegate); }
    running = true;
    $("btnStop").disabled = false;
    setStatus(`работает · ${landmarker.usedDelegate}`, true);
    banner("Покажи ладонь");
    loop();
  } catch (e) {
    console.error(e);
    $("btnStart").disabled = false;
    banner("Ошибка: " + (e.message || e), "bad");
    setStatus("ошибка");
  }
};
$("btnStop").onclick = () => {
  running = false;
  stopCamera(video);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  $("btnStart").disabled = false;
  $("btnStop").disabled = true;
  setStatus("остановлено");
  banner("Нажми «Старт камеры»");
};

// ---------- Init ----------
initSettings();
renderProfiles();
setStatus("готово");
$("ver").textContent = "app.js v4";

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch((e) => console.warn("SW registration failed", e));
}
