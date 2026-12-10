// Actions: what happens after a match (my hand) or a mismatch (not my hand).
// Browsers allow audio/speech/vibration only after a user gesture — tapping "Старт камеры" covers that.
import { getAudio } from "./store.js";

let audioEl = null;
let audioUrl = null;
let stopTimer = null;
let fadeTimer = null;

// ---------- Speech ----------
function pickVoice(lang) {
  const voices = speechSynthesis.getVoices();
  return voices.find((v) => v.lang === lang) || voices.find((v) => v.lang.startsWith(lang.slice(0, 2)));
}
if ("speechSynthesis" in window) {
  speechSynthesis.getVoices(); // warm up the voice list (Chrome loads it lazily)
  speechSynthesis.addEventListener?.("voiceschanged", () => speechSynthesis.getVoices());
}

export function speak(text) {
  if (!("speechSynthesis" in window)) return;
  const lang = /[а-яёәіңғүұқөһ]/i.test(text) ? "ru-RU" : "en-US"; // pick the voice by the text's language
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang;
  u.volume = 1;
  u.rate = 1;
  u.pitch = 1;
  const v = pickVoice(lang);
  if (v) u.voice = v;
  speechSynthesis.cancel();
  // Chrome bug: speak() right after cancel() is often silent — wait a moment.
  setTimeout(() => {
    speechSynthesis.resume();
    speechSynthesis.speak(u);
  }, 120);
}

// ---------- Sounds ----------
function tones(freqs, step = 0.18, type = "sine", vol = 0.3) {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  freqs.forEach((f, i) => {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    const t = ctx.currentTime + i * step;
    o.type = type;
    o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, t + step - 0.01);
    o.connect(g).connect(ctx.destination);
    o.start(t);
    o.stop(t + step);
  });
}
const jingle = () => tones([523.25, 659.25, 783.99, 1046.5]);
const buzz = () => tones([180, 150, 180], 0.22, "sawtooth", 0.35);

// ---------- Songs ----------
export function stopSong() {
  clearTimeout(stopTimer);
  clearInterval(fadeTimer);
  if (audioEl) { audioEl.pause(); audioEl.currentTime = 0; audioEl.volume = 1; }
  if (audioUrl) { URL.revokeObjectURL(audioUrl); audioUrl = null; }
}

async function playSong(src, seconds, isBlobUrl) {
  stopSong();
  if (!audioEl) audioEl = new Audio();
  if (isBlobUrl) audioUrl = src;
  audioEl.src = src;
  audioEl.volume = 1;
  await audioEl.play();
  if (seconds > 0) {
    stopTimer = setTimeout(() => {
      // fade out over ~1 s, then stop
      fadeTimer = setInterval(() => {
        if (!audioEl || audioEl.volume <= 0.12) { stopSong(); return; }
        audioEl.volume = Math.max(0, audioEl.volume - 0.1);
      }, 100);
    }, seconds * 1000);
  }
}

// ---------- Public API ----------
export async function runAction(profile, settings) {
  const { type, value, fileId } = profile.action ?? { type: "none" };
  try {
    switch (type) {
      case "speak":
        speak(value || `Привет, ${profile.name}`);
        break;
      case "file": {
        const blob = fileId ? await getAudio(fileId) : null;
        if (!blob) { speak("Файл песни не найден"); break; }
        await playSong(URL.createObjectURL(blob), settings?.songSeconds ?? 20, true);
        break;
      }
      case "music":
        if (value) await playSong(value, settings?.songSeconds ?? 20, false);
        else jingle();
        break;
      case "webhook":
        if (value) {
          await fetch(value, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ event: "palm_match", profile: profile.name, ts: Date.now() }),
          });
        }
        break;
      default:
        break;
    }
  } catch (e) {
    console.warn("Action failed:", e);
  }
}

// Not my hand: vibrate (Android) / beep / nothing
export function runReject(settings) {
  const mode = settings?.reject ?? "vibrate";
  if (mode === "vibrate") {
    if (navigator.vibrate) navigator.vibrate([250, 100, 250, 100, 500]);
    else buzz(); // iOS Safari has no Vibration API — fall back to a buzz sound
  } else if (mode === "sound") {
    buzz();
  }
}
