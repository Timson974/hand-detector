// On-device storage (localStorage). For production: IndexedDB + WebCrypto (AES-GCM) with a passphrase-derived key.
const PROFILES_KEY = "hand-detector:profiles";
const SETTINGS_KEY = "hand-detector:settings";

const DEFAULT_SETTINGS = { threshold: 0.05, frames: 8, mirror: true, delegate: "CPU" };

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
