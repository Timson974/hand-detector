// Actions triggered after successful identification.
// Browsers allow audio/speech only after a user gesture — the "Старт камеры" click covers that.

let audioEl = null;

function jingle() {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const notes = [523.25, 659.25, 783.99, 1046.5];
  notes.forEach((f, i) => {
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = "sine";
    o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, ctx.currentTime + i * 0.18);
    g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + i * 0.18 + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.18 + 0.17);
    o.connect(g).connect(ctx.destination);
    o.start(ctx.currentTime + i * 0.18);
    o.stop(ctx.currentTime + i * 0.18 + 0.2);
  });
}

export async function runAction(profile) {
  const { type, value } = profile.action ?? { type: "none" };
  try {
    switch (type) {
      case "speak": {
        const text = value || `Привет, ${profile.name}`;
        const u = new SpeechSynthesisUtterance(text);
        u.lang = "ru-RU";
        speechSynthesis.cancel();
        speechSynthesis.speak(u);
        break;
      }
      case "music": {
        if (value) {
          if (!audioEl) audioEl = new Audio();
          audioEl.src = value;
          await audioEl.play();
        } else {
          jingle();
        }
        break;
      }
      case "webhook": {
        if (!value) break;
        await fetch(value, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ event: "palm_match", profile: profile.name, ts: Date.now() }),
        });
        break;
      }
      default:
        break;
    }
  } catch (e) {
    console.warn("Action failed:", e);
  }
}
