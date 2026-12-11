// hand-unlock.js — drop-in "unlock the app with your hand" lock screen, with PIN fallback.
//
// Usage (same origin as Hand Detector, so it can read the registered profiles):
//   import { mountHandUnlock } from "./js/hand-unlock.js";
//   const lock = mountHandUnlock({
//     root: document.getElementById("lock"),
//     onUnlock: (profile, how) => { /* show the app; how = "hand" | "pin" | "pin-set" */ },
//     autoLockSeconds: 60,
//   });
//   lock.lock();   // show the lock screen again
//
// SECURITY NOTE: this is a client-side gate (convenience / UX). Anyone who can edit the page can bypass it.
// Real access control needs server-side verification (e.g. WebAuthn passkeys).
import { startCamera, stopCamera } from "./camera.js";
import { createDetector, detect } from "./detector.js";
import { extract, isOpenPalm, handSize, median, bestMatch } from "./features.js";
import { loadProfiles, loadSettings } from "./store.js";
import { runReject } from "./actions.js";

const PIN_KEY = "hand-detector:pin";
const MIN_HAND_SIZE = 0.12;

const CSS = `
.hu-root{position:fixed;inset:0;z-index:9999;background:#0f172a;color:#e2e8f0;display:flex;flex-direction:column;
  align-items:center;justify-content:center;gap:12px;padding:16px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
.hu-root.hu-hidden{display:none}
.hu-root h2{margin:0;font-size:1.3rem}
.hu-video{width:min(86vw,420px);aspect-ratio:4/3;object-fit:cover;background:#000;border-radius:14px;transform:scaleX(-1)}
.hu-msg{min-height:1.4em;text-align:center}
.hu-msg.bad{color:#f87171}.hu-msg.ok{color:#4ade80}
.hu-row{display:flex;gap:8px;flex-wrap:wrap;justify-content:center}
.hu-root button{background:#1e293b;color:#e2e8f0;border:1px solid #334155;padding:10px 14px;border-radius:10px;font-size:1rem;cursor:pointer}
.hu-root button.hu-primary{background:#38bdf8;color:#082f49;border:none;font-weight:600}
.hu-root button:disabled{opacity:.5}
.hu-pin{display:none;flex-direction:column;gap:8px;align-items:center}
.hu-pin.show{display:flex}
.hu-pin input{padding:10px;border-radius:8px;border:1px solid #334155;background:#0b1220;color:#e2e8f0;font-size:1.2rem;text-align:center;width:10em}
.hu-root small{color:#94a3b8;text-align:center;max-width:32em}
`;

function injectCss() {
  if (document.getElementById("hu-css")) return;
  const s = document.createElement("style");
  s.id = "hu-css";
  s.textContent = CSS;
  document.head.appendChild(s);
}

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export const hasPin = () => !!localStorage.getItem(PIN_KEY);
export async function setPin(pin) {
  const salt = crypto.randomUUID();
  localStorage.setItem(PIN_KEY, JSON.stringify({ salt, hash: await sha256(salt + pin) }));
}
async function checkPin(pin) {
  try {
    const { salt, hash } = JSON.parse(localStorage.getItem(PIN_KEY));
    return (await sha256(salt + pin)) === hash;
  } catch { return false; }
}

export function mountHandUnlock({ root, onUnlock, onLock, title = "🔒 Приложение заблокировано", autoLockSeconds = 60 }) {
  injectCss();
  root.classList.add("hu-root");
  root.innerHTML = `
    <h2>${title}</h2>
    <video class="hu-video" playsinline muted></video>
    <div class="hu-msg">Нажми «Открыть ладонью» и покажи открытую ладонь</div>
    <div class="hu-row">
      <button class="hu-primary hu-start">Открыть ладонью</button>
      <button class="hu-pinbtn">Ввести PIN</button>
    </div>
    <div class="hu-pin">
      <small class="hu-pinhint"></small>
      <input class="hu-pin-input" type="password" inputmode="numeric" autocomplete="off" maxlength="8" />
      <button class="hu-pin-ok">OK</button>
    </div>
    <small>Клиентская защита для удобства. Настоящий контроль доступа должен проверяться на сервере.</small>`;

  const q = (s) => root.querySelector(s);
  const video = q(".hu-video"), msg = q(".hu-msg"), pinBox = q(".hu-pin"), pinInput = q(".hu-pin-input");

  let cfg = loadSettings();
  let landmarker = null, running = false, buffer = [], lastT = -1, cooldown = 0, fails = 0, hiddenAt = 0, locked = true;

  const setMsg = (t, cls = "") => { msg.textContent = t; msg.className = "hu-msg " + cls; };

  function showPin() {
    pinBox.classList.add("show");
    q(".hu-pinhint").textContent = hasPin() ? "Введи PIN" : "PIN ещё не задан — придумай PIN (4–8 цифр)";
    pinInput.focus();
  }

  function stopHand() {
    running = false;
    stopCamera(video);
    q(".hu-start").disabled = false;
  }

  function finish(profile, how) {
    stopHand();
    locked = false;
    fails = 0;
    pinInput.value = "";
    pinBox.classList.remove("show");
    root.classList.add("hu-hidden");
    onUnlock?.(profile, how);
  }

  function evaluate() {
    const vec = median(buffer);
    buffer = [];
    const { profile, score, second } = bestMatch(vec, loadProfiles());
    const ok = profile && score < cfg.threshold && (!isFinite(second) || second - score > cfg.threshold * 0.2);
    if (ok) { finish(profile, "hand"); return; }
    fails++;
    runReject(cfg);
    setMsg(`Не распознано (score ${score.toFixed(3)})` + (fails >= 3 ? " — используй PIN" : ""), "bad");
    cooldown = performance.now() + 2000;
    if (fails >= 3) showPin();
  }

  function loop() {
    if (!running) return;
    requestAnimationFrame(loop);
    if (video.currentTime === lastT || video.readyState < 2) return;
    lastT = video.currentTime;
    if (performance.now() < cooldown) return;
    const hand = detect(landmarker, video, performance.now());
    if (!hand) { buffer = []; setMsg("Покажи ладонь"); return; }
    if (!isOpenPalm(hand.landmarks)) { buffer = []; setMsg("Раскрой ладонь: пальцы прямо и вместе"); return; }
    if (handSize(hand.landmarks) < MIN_HAND_SIZE) { buffer = []; setMsg("Поднеси ладонь ближе"); return; }
    buffer.push(extract(hand.world));
    setMsg(`Сканирование… ${buffer.length}/${cfg.frames}`);
    if (buffer.length >= cfg.frames) evaluate();
  }

  async function startHand() {
    if (running) return;
    cfg = loadSettings();
    if (!loadProfiles().length) {
      setMsg("Нет зарегистрированных ладоней. Открой Hand Detector → «Регистрация».", "bad");
      showPin();
      return;
    }
    try {
      q(".hu-start").disabled = true;
      setMsg("Запуск камеры…");
      await startCamera(video);
      if (!landmarker) landmarker = await createDetector(cfg.delegate);
      running = true;
      buffer = [];
      setMsg("Покажи открытую ладонь");
      loop();
    } catch (e) {
      setMsg("Ошибка: " + (e.message || e), "bad");
      q(".hu-start").disabled = false;
    }
  }

  async function submitPin() {
    const v = pinInput.value.trim();
    if (!hasPin()) {
      if (!/^\d{4,8}$/.test(v)) return setMsg("PIN: 4–8 цифр", "bad");
      await setPin(v);
      return finish(null, "pin-set");
    }
    if (await checkPin(v)) return finish(null, "pin");
    pinInput.value = "";
    setMsg("Неверный PIN", "bad");
  }

  q(".hu-start").addEventListener("click", startHand);
  q(".hu-pinbtn").addEventListener("click", showPin);
  q(".hu-pin-ok").addEventListener("click", submitPin);
  pinInput.addEventListener("keydown", (e) => { if (e.key === "Enter") submitPin(); });

  // re-lock after the page has been in the background for a while
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) hiddenAt = Date.now();
    else if (!locked && autoLockSeconds > 0 && Date.now() - hiddenAt > autoLockSeconds * 1000) api.lock();
  });

  const api = {
    lock() {
      locked = true;
      stopHand();
      buffer = [];
      root.classList.remove("hu-hidden");
      setMsg("Нажми «Открыть ладонью» и покажи открытую ладонь");
      if (!hasPin() && !loadProfiles().length) showPin();
      onLock?.();
    },
    isLocked: () => locked,
  };
  if (!hasPin() && !loadProfiles().length) showPin();
  return api;
}
