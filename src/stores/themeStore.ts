import { create } from "zustand";
import type { ThemeMode } from "../lib/types";

export type ResolvedTheme = "light" | "dark";

const DARK_MEDIA_QUERY = "(prefers-color-scheme: dark)";

function getSystemTheme(): ResolvedTheme {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return "light";
  }
  return window.matchMedia(DARK_MEDIA_QUERY).matches ? "dark" : "light";
}

function resolveTheme(mode: ThemeMode): ResolvedTheme {
  if (mode === "system") {
    return getSystemTheme();
  }
  return mode;
}

function applyThemeToDom(resolved: ResolvedTheme): void {
  if (typeof document !== "undefined") {
    document.documentElement.dataset.theme = resolved;
  }
}

interface ThemeState {
  mode: ThemeMode;
  resolvedTheme: ResolvedTheme;
  setMode: (mode: ThemeMode) => void;
  hydrateFromConfig: (mode: ThemeMode) => void;
  initSystemListener: () => () => void;
}

const initialMode: ThemeMode = "system";
const initialResolved: ResolvedTheme = resolveTheme(initialMode);
applyThemeToDom(initialResolved);

export const useThemeStore = create<ThemeState>((set, get) => ({
  mode: initialMode,
  resolvedTheme: initialResolved,

  setMode(mode: ThemeMode) {
    const resolvedTheme = resolveTheme(mode);
    applyThemeToDom(resolvedTheme);
    set({ mode, resolvedTheme });
  },

  hydrateFromConfig(mode: ThemeMode) {
    const resolvedTheme = resolveTheme(mode);
    applyThemeToDom(resolvedTheme);
    set({ mode, resolvedTheme });
  },

  initSystemListener() {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return () => {};
    }

    const mediaQuery = window.matchMedia(DARK_MEDIA_QUERY);
    const handleChange = (event: MediaQueryListEvent) => {
      if (get().mode !== "system") return;
      const resolvedTheme: ResolvedTheme = event.matches ? "dark" : "light";
      applyThemeToDom(resolvedTheme);
      set({ resolvedTheme });
    };

    mediaQuery.addEventListener("change", handleChange);
    return () => {
      mediaQuery.removeEventListener("change", handleChange);
    };
  },
}));
