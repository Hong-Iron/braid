import type { AppSettings } from "../types";
import { configureNumberFormatting } from "./format";

const STORAGE_KEY = "braid_ui_settings_v1";

export const DEFAULT_APP_SETTINGS: AppSettings = {
  language: "en",
  themeMode: "dark",
  themeRamp: "graphite",
  themeAccent: "emerald",
  density: "default",
  fontScale: "md",
  useCommas: true,
  compactTokens: true,
  defaultHarness: "auto",
  defaultPermissionMode: "acceptEdits",
  defaultEffort: "medium",
  autoCompressHandoffWithHermes: true,
  defaultRenewalMinutes: 302,
  defaultActiveStart: "07:00",
  defaultActiveEnd: "23:00",
  checkForUpdates: true,
};

export function loadCachedSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_APP_SETTINGS;
    return { ...DEFAULT_APP_SETTINGS, ...(JSON.parse(raw) as Partial<AppSettings>) };
  } catch {
    return DEFAULT_APP_SETTINGS;
  }
}

export function resolveEffectiveMode(mode: AppSettings["themeMode"]): "dark" | "light" {
  if (mode === "light" || mode === "dark") return mode;
  if (typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: light)").matches) {
    return "light";
  }
  return "dark";
}

export function applyAppSettings(settings: AppSettings): void {
  const mode = resolveEffectiveMode(settings.themeMode);
  const root = document.documentElement;
  root.setAttribute("data-theme", `${mode}-${settings.themeRamp}`);
  root.setAttribute("data-accent", settings.themeAccent);
  root.setAttribute("data-density", settings.density);
  root.setAttribute("data-font-scale", settings.fontScale);
  root.lang = settings.language || "en";
  root.classList.toggle("dark", mode === "dark");

  configureNumberFormatting({
    useCommas: settings.useCommas,
    compactTokens: settings.compactTokens,
    language: settings.language,
  });

  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage quota errors
  }
}
