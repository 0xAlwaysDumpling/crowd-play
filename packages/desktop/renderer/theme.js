// Applies the theme before first paint: a "dark" class on <html>,
// stored choice in localStorage, "system" follows the OS setting.
"use strict";
(() => {
  const KEY = "phone-harness-theme";
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const read = () => {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  };
  const apply = (t) => document.documentElement.classList.toggle("dark", t === "dark" || (t === "system" && media.matches));
  apply(read());
  media.addEventListener("change", () => {
    if (read() === "system") apply("system");
  });
  window.phTheme = {
    get: read,
    set(t) {
      localStorage.setItem(KEY, t);
      apply(t);
    },
  };
})();
