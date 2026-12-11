import { startCamera, stopCamera } from "./camera.js";
import { createDetector, detect, CONNECTIONS } from "./detector.js";
import { extract, isOpenPalm, handSize, median, bestMatch } from "./features.js";
import {
  loadProfiles, addProfile, updateProfile, removeProfile, clearProfiles,
  loadSettings, saveSettings, putAudio, deleteAudio,
} from "./store.js";
import { runAction, runReject, stopSong } from "./actions.js";
import { logAttempt, loadLog, clearLog, toCSV, statsText } from "./experiment.js";

const $ = (id) => document.getElementById(id);
const video = $("video");
const canvas = $("overlay");
const ctx = canvas.getContext("2d");

const ENROLL_SAMPLES = 12;
const MIN_HAND_SIZE = 0.12; // hand must fill enough of the frame
const COOLDOWN_MS = 3000;
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;

let settings = loadSettings();
let landmarker = null;
let running = false;
let lastVideoTime = -1;
let mode = "verify"; // 'verify' | 'enroll'
let buffer = []; // feature vectors for current attempt
let enroll = null; // { name, action, file, samples: [], startAt }
let cooldownUntil = 0;
let experiment = null; // { remaining, total, meta: {who,label,light}, waitRelease, miss }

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
const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ---------- Tabs ----------
document.querySelectorAll(".tabs button").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tabs button").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    btn.classList.add("active");
    $("tab-" + btn.dataset.tab).classList.add("active");
    if (btn.dataset.tab !== "enroll" && enroll) { enroll = null; mode = "verify"; hideHud(); }
    if (btn.dataset.tab !== "exp" && experiment) stopExperiment("Серия остановлена");
    if (btn.dataset.tab === "profiles") renderProfiles();
    if (btn.dataset.tab === "exp") renderExperiment();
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
  $("reject").value = settings.reject;
  $("songSec").value = settings.songSeconds;
  $("songSecVal").textContent = settings.songSeconds;
  applyMirror();
}
$("thr").addEventListener("input", (e) => {
  settings.threshold = +e.target.value; $("thrVal").textContent = settings.threshold.toFixed(3); saveSettings(settings);
  if (typeof renderExperiment === "function") renderExperiment();
});
$("frames").addEventListener("input", (e) => {
  settings.frames = +e.target.value; $("framesVal").textContent = settings.frames; saveSettings(settings);
});
$("songSec").addEventListener("input", (e) => {
  settings.songSeconds = +e.target.value; $("songSecVal").textContent = settings.songSeconds; saveSettings(settings);
});
$("reject").addEventListener("change", (e) => { settings.reject = e.target.value; saveSettings(settings); runReject(settings); });
$("btnTestReject").onclick = () => runReject(settings);
$("mirror").addEventListener("change", (e) => { settings.mirror = e.target.checked; applyMirror(); saveSettings(settings); });
$("delegate").addEventListener("change", (e) => {
  settings.delegate = e.target.value;
  saveSettings(settings);
  if (running) $("btnStop").click();
  landmarker?.close?.();
  landmarker = null;
  banner("Движок изменён — нажми «Старт камеры»");
});

// ---------- Action form ----------
function syncActionFields() {
  const type = $("actionType").value;
  $("rowFile").classList.toggle("hidden", type !== "file");
  $("rowValue").classList.toggle("hidden", type === "file" || type === "none");
  const input = $("actionValue");
  input.placeholder =
    type === "speak" ? "Привет! Доступ разрешён" :
    type === "music" ? "URL аудио (пусто = встроенная мелодия)" :
    type === "webhook" ? "https://…" : "";
}
$("actionType").addEventListener("change", syncActionFields);

function readActionForm() {
  return {
    action: { type: $("actionType").value, value: $("actionValue").value.trim() },
    file: $("actionFile").files[0] ?? null,
  };
}
function checkAudioFile(file) {
  if (!file) return "Выбери аудиофайл (песню)";
  if (file.size > MAX_AUDIO_BYTES) return "Файл слишком большой (максимум 25 МБ)";
  return null;
}

// ---------- Profiles ----------
async function deleteProfileData(p) {
  if (p.action?.fileId) { try { await deleteAudio(p.action.fileId); } catch { /* ignore */ } }
  removeProfile(p.id);
}

function actionLabel(a) {
  if (!a) return "нет действия";
  if (a.type === "file") return `песня: ${a.value ?? "файл"}`;
  if (a.type === "speak") return `бот: ${a.value || "приветствие"}`;
  if (a.type === "music") return a.value ? "музыка (URL)" : "мелодия";
  return a.type;
}

function renderProfiles() {
  const ul = $("profileList");
  const list = loadProfiles();
  $("profCount").textContent = list.length
    ? `Профилей на этом устройстве: ${list.length} (${list.map((p) => p.name).join(", ")})`
    : "⚠️ Профилей нет — сначала зарегистрируй ладонь на вкладке «Регистрация».";
  ul.innerHTML = "";
  if (!list.length) { ul.innerHTML = "<li>Нет профилей</li>"; return; }
  for (const p of list) {
    const li = document.createElement("li");
    li.innerHTML = `<div><b>${escapeHtml(p.name)}</b><small>${escapeHtml(actionLabel(p.action))} · ${new Date(p.created).toLocaleString()}</small></div>`;
    const btns = document.createElement("div");
    btns.className = "btns";
    const test = document.createElement("button");
    test.textContent = "Тест";
    test.onclick = () => runAction(p, settings);
    const del = document.createElement("button");
    del.textContent = "Удалить";
    del.className = "danger";
    del.onclick = async () => { await deleteProfileData(p); renderProfiles(); };
    btns.append(test, del);
    li.appendChild(btns);
    ul.appendChild(li);
  }
}

$("btnClear").onclick = async () => {
  if (!confirm("Удалить все профили?")) return;
  for (const p of loadProfiles()) await deleteProfileData(p);
  clearProfiles();
  renderProfiles();
};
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
  const { action, file } = readActionForm();
  if (action.type === "file") {
    const err = checkAudioFile(file);
    if (err) return banner(err, "bad");
  }
  enroll = { name, action, file, samples: [], startAt: performance.now() + 3000 }; // 3-second countdown
  mode = "enroll";
  buffer = [];
  $("enrollBar").style.width = "0%";
  showHud(0, ENROLL_SAMPLES);
  window.scrollTo({ top: 0, behavior: "smooth" });
};

// Change only the action of an existing profile (no re-scan)
$("btnUpdateAction").onclick = async () => {
  const name = $("enrollName").value.trim();
  const p = loadProfiles().find((x) => x.name.toLowerCase() === name.toLowerCase());
  if (!p) return banner("Профиль с таким именем не найден", "bad");
  const { action, file } = readActionForm();
  try {
    if (action.type === "file") {
      if (file) {
        const err = checkAudioFile(file);
        if (err) return banner(err, "bad");
        if (p.action?.fileId) await deleteAudio(p.action.fileId);
        const id = crypto.randomUUID();
        await putAudio(id, file);
        action.fileId = id;
        action.value = file.name;
      } else if (p.action?.type === "file" && p.action.fileId) {
        action.fileId = p.action.fileId; // keep the current song
        action.value = p.action.value;
      } else {
        return banner("Выбери аудиофайл (песню)", "bad");
      }
    } else if (p.action?.fileId) {
      await deleteAudio(p.action.fileId);
    }
    updateProfile(p.id, { action });
    banner(`Действие профиля «${p.name}» обновлено`, "ok");
    $("enrollText").textContent = `Действие профиля «${p.name}» обновлено. Нажми «Тест» во вкладке «Профили».`;
  } catch (e) {
    banner("Ошибка: " + (e.message || e), "bad");
  }
};

async function finishEnroll() {
  const e = enroll;
  enroll = null;
  mode = "verify";
  buffer = [];
  cooldownUntil = performance.now() + 2500;
  navigator.vibrate?.(200);
  showHud(ENROLL_SAMPLES, ENROLL_SAMPLES);
  setTimeout(hideHud, 2500);

  // replace an existing profile with the same name
  for (const old of loadProfiles().filter((x) => x.name.toLowerCase() === e.name.toLowerCase())) await deleteProfileData(old);

  const action = { ...e.action };
  try {
    if (action.type === "file" && e.file) {
      const id = crypto.randomUUID();
      await putAudio(id, e.file);
      action.fileId = id;
      action.value = e.file.name;
    }
  } catch (err) {
    console.warn("Saving song failed", err);
    action.type = "speak";
    action.value = "";
  }
  const template = Array.from(median(e.samples));
  addProfile({ id: crypto.randomUUID(), name: e.name, action, template, created: Date.now() });

  banner(`✅ Профиль «${e.name}» сохранён`, "ok");
  $("enrollText").textContent = `Профиль «${e.name}» сохранён. Теперь покажи ладонь снова для проверки.`;
  $("enrollName").value = "";
  renderProfiles();
  document.querySelector('.tabs button[data-tab="verify"]').click();
}

// ---------- Experiment (FAR / FRR / EER) ----------
function renderExperiment() {
  $("expStatus").textContent = experiment
    ? `Серия идёт: осталось ${experiment.remaining} из ${experiment.total} (${experiment.meta.who || "без кода"}, ${experiment.meta.label === "genuine" ? "своя" : "чужая"} рука)`
    : "Серия не запущена";
  $("expStats").textContent = statsText(loadLog(), settings.threshold);
}

function stopExperiment(text) {
  experiment = null;
  buffer = [];
  if (text) banner(text);
  renderExperiment();
}

$("btnExpStart").onclick = () => {
  if (!running) return banner("Сначала запусти камеру", "bad");
  if (!loadProfiles().length) return banner("Сначала зарегистрируй ладонь", "bad");
  const total = Math.max(1, Math.min(100, parseInt($("expN").value, 10) || 10));
  experiment = {
    remaining: total,
    total,
    meta: { who: $("expWho").value.trim(), label: $("expLabel").value, light: $("expLight").value },
    waitRelease: false,
    miss: 0,
  };
  buffer = [];
  window.scrollTo({ top: 0, behavior: "smooth" });
  banner("Серия началась — покажи ладонь");
  renderExperiment();
};
$("btnExpStop").onclick = () => stopExperiment("Серия остановлена");
$("btnExpCsv").onclick = () => {
  const rows = loadLog();
  if (!rows.length) return banner("Журнал пуст", "bad");
  const blob = new Blob([toCSV(rows)], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "hand-experiment.csv";
  a.click();
  URL.revokeObjectURL(a.href);
};
$("btnExpClear").onclick = () => {
  if (confirm("Очистить весь журнал эксперимента?")) { clearLog(); renderExperiment(); }
};

// ---------- Verify ----------
function verifyBuffer() {
  const profiles = loadProfiles();
  if (!profiles.length) {
    banner("Нет профилей — зарегистрируй ладонь", "bad");
    buffer = [];
    if (experiment) stopExperiment();
    return;
  }
  const vec = median(buffer);
  const { profile, score, second } = bestMatch(vec, profiles);
  buffer = [];

  if (experiment) {
    // log the attempt, no actions; the hand must leave the frame before the next attempt
    const accepted = !!profile && score < settings.threshold;
    logAttempt({
      ts: new Date().toISOString(),
      participant: experiment.meta.who,
      label: experiment.meta.label,
      lighting: experiment.meta.light,
      profile: profile?.name ?? "",
      score: +score.toFixed(5),
      second: isFinite(second) ? +second.toFixed(5) : "",
      threshold: settings.threshold,
      frames: settings.frames,
      delegate: landmarker?.usedDelegate ?? "",
      accepted,
    });
    experiment.remaining--;
    experiment.waitRelease = true;
    experiment.miss = 0;
    navigator.vibrate?.(60);
    if (experiment.remaining <= 0) {
      stopExperiment(`Серия завершена · последний score ${score.toFixed(4)}`);
    } else {
      banner(`Записано: score ${score.toFixed(4)} · осталось ${experiment.remaining}`, accepted ? "ok" : "bad");
      renderExperiment();
    }
    return;
  }

  $("scoreText").textContent = `score: ${score.toFixed(4)} (порог ${settings.threshold.toFixed(3)})`;
  $("scoreBar").style.width = Math.min(100, (score / (settings.threshold * 2)) * 100) + "%";

  // Accept only if below threshold and clearly better than the 2nd-best profile.
  const unambiguous = !isFinite(second) || second - score > settings.threshold * 0.2;
  if (profile && score < settings.threshold && unambiguous) {
    $("result").textContent = `✅ ${profile.name}`;
    banner(`Привет, ${profile.name}!`, "ok");
    runAction(profile, settings);
  } else {
    $("result").textContent = "❌ Не распознано";
    banner("Не распознано — чужая рука", "bad");
    stopSong();
    runReject(settings);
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

  // Experiment: between attempts the hand must leave the frame (keeps attempts independent)
  if (experiment?.waitRelease) {
    if (hand) { experiment.miss = 0; banner("Опусти руку из кадра, затем покажи снова"); return; }
    if (++experiment.miss < 8) { banner("Опусти руку из кадра, затем покажи снова"); return; }
    experiment.waitRelease = false;
    experiment.miss = 0;
    buffer = [];
  }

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
syncActionFields();
renderProfiles();
setStatus("готово");
$("ver").textContent = "app.js v7";
renderExperiment();
// Ask the browser not to evict our localStorage/IndexedDB (profiles, songs) under storage pressure.
navigator.storage?.persist?.().catch(() => {});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch((e) => console.warn("SW registration failed", e));
}
