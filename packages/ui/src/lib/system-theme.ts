// theme.css switches tokens on a "dark" class on <html>. Surfaces without a theme
// choice (the Viewer page) call followSystemTheme once at startup so the class tracks
// the OS preference. The Host sets the class itself from its Appearance setting.

export interface DarkQuery {
  readonly matches: boolean;
  addEventListener(type: "change", listener: (event: { matches: boolean }) => void): void;
  removeEventListener(type: "change", listener: (event: { matches: boolean }) => void): void;
}

export interface ClassTarget {
  readonly classList: { toggle(token: string, force?: boolean): boolean };
}

/** Keeps `dark` on `root` in step with `query`. Returns a function that stops following. */
export function followSystemTheme(
  root: ClassTarget = document.documentElement,
  query: DarkQuery = window.matchMedia("(prefers-color-scheme: dark)"),
): () => void {
  root.classList.toggle("dark", query.matches);
  const onChange = (event: { matches: boolean }) => { root.classList.toggle("dark", event.matches); };
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}
