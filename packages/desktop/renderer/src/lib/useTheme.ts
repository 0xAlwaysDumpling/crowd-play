// The Host's Appearance choice. theme.js applies it before first paint; this hook reads and
// writes the same localStorage key and toggles the same "dark" class on <html>, so the two
// never disagree.
import { useCallback, useEffect, useState } from "react";

/** Must match KEY in renderer/theme.js. */
export const THEME_KEY = "phone-harness-theme";

export type ThemeChoice = "system" | "light" | "dark";

export interface ThemeStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** The stored choice; anything other than "light" or "dark" means "system" (as theme.js reads it). */
export function readTheme(storage: ThemeStorage): ThemeChoice {
  const v = storage.getItem(THEME_KEY);
  return v === "light" || v === "dark" ? v : "system";
}

export function isDark(choice: ThemeChoice, systemDark: boolean): boolean {
  return choice === "dark" || (choice === "system" && systemDark);
}

export function applyTheme(root: { classList: { toggle(token: string, force?: boolean): boolean } }, choice: ThemeChoice, systemDark: boolean): void {
  root.classList.toggle("dark", isDark(choice, systemDark));
}

/** Every mounted useTheme (the shell's toggle and Settings > Appearance), so a choice made in one shows in all. */
const choiceListeners = new Set<(choice: ThemeChoice) => void>();

/** The current choice, whether dark is showing, and a setter that stores and applies a choice. */
export function useTheme() {
  const [choice, setChoice] = useState<ThemeChoice>(() => readTheme(localStorage));
  const [systemDark, setSystemDark] = useState(() => window.matchMedia("(prefers-color-scheme: dark)").matches);
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);
  useEffect(() => {
    choiceListeners.add(setChoice);
    return () => {
      choiceListeners.delete(setChoice);
    };
  }, []);
  useEffect(() => {
    applyTheme(document.documentElement, choice, systemDark);
  }, [choice, systemDark]);
  const setTheme = useCallback((next: ThemeChoice) => {
    localStorage.setItem(THEME_KEY, next);
    for (const l of [...choiceListeners]) l(next);
    setChoice(next);
  }, []);
  return { theme: choice, dark: isDark(choice, systemDark), setTheme };
}
