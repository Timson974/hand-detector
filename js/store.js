// On-device storage.
// Profiles + settings: localStorage. Song files (audio blobs): IndexedDB (too big for localStorage).
// For production: encrypt templates with WebCrypto (AES-GCM) using a passphrase-derived key.
const PROFILES_KEY = "hand-detector:profiles";
const SETTINGS_KEY = "hand-detector:settings";

const DEFAULT_SETTINGS = {
  threshold: 0.05,
  frames: 8,
  mirror: true,
  delegate: "CPU",
  reject: "vibrate", // what to do when the hand is NOT recognised: vibrate | sound | none
  songSeconds: 20, // how long a song plays after a match
};

export function loadProfiles() {
  try { return JSON.parse(localStorage.getItem(PROFILES_KEY)) ?? []; } catch { return []; }
}
export function saveProfiles(list) {
  localStorage.setItem(PROFILES_KEY, JSON.stringify(list));
}
export function addProfile(p) {
  const list = loadProfiles();
  list.push(p);
  saveProfiles(list);
}
export function updateProfile(id, patch) {
  saveProfiles(loadProfiles().map((p) => (p.id === id ? { ...p, ...patch } : p)));
}
export function removeProfile(id) {
  saveProfiles(loadProfiles().filter((p) => p.id !== id));
}
export function clearProfiles() {
  localStorage.removeItem(PROFILES_KEY);
}

export function loadSettings() {
  try { return { ...DEFAULT_SETTINGS, ...(JSON.parse(localStorage.getItem(SETTINGS_KEY)) ?? {}) }; }
  catch { return { ...DEFAULT_SETTINGS }; }
}
export function saveSettings(s) {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
}

// ---------- IndexedDB: audio blobs ----------
const DB_NAME = "hand-detector-db";
const STORE = "audio";

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function putAudio(id, blob) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(blob, id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getAudio(id) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const req = db.transaction(STORE, "readonly").objectStore(STORE).get(id);
    req.onsuccess = () => resolve(req.result ?? null);
    req.onerror = () => reject(req.error);
  });
}

export async function deleteAudio(id) {
  if (!id) return;
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
