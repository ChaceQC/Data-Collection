const THEME_STORAGE_KEY = "lmw-theme-preference";
const THEME_CHANGE_EVENT = "lmw-theme-change";
export const THEME_MODES = Object.freeze(["system", "light", "dark"]);

export function readThemePreference() {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return THEME_MODES.includes(stored) ? stored : "system";
  } catch {
    return "system";
  }
}

export function saveThemePreference(mode) {
  const normalized = THEME_MODES.includes(mode) ? mode : "system";
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, normalized);
  } catch {
    // Storage may be unavailable in restricted contexts.
  }
  applyThemePreference(normalized);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(THEME_CHANGE_EVENT, { detail: normalized }));
  }
  return normalized;
}

export function applyThemePreference(mode) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (mode === "light" || mode === "dark") {
    root.dataset.theme = mode;
  } else {
    delete root.dataset.theme;
  }
}

export function subscribeThemePreference(onChange) {
  if (typeof window === "undefined") return () => {};
  function handleStorage(event) {
    if (event.key !== THEME_STORAGE_KEY) return;
    const next = readThemePreference();
    applyThemePreference(next);
    onChange?.(next);
  }
  function handleCustom(event) {
    const next = THEME_MODES.includes(event.detail) ? event.detail : readThemePreference();
    onChange?.(next);
  }
  window.addEventListener("storage", handleStorage);
  window.addEventListener(THEME_CHANGE_EVENT, handleCustom);
  return () => {
    window.removeEventListener("storage", handleStorage);
    window.removeEventListener(THEME_CHANGE_EVENT, handleCustom);
  };
}

export function getNextThemeMode(current) {
  const index = THEME_MODES.indexOf(current);
  return THEME_MODES[(index + 1) % THEME_MODES.length];
}

export function getThemeModeLabel(mode) {
  return {
    system: "跟随系统",
    light: "浅色模式",
    dark: "深色模式",
  }[mode] || "跟随系统";
}
