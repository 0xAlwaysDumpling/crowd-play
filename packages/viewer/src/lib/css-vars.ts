import { type RefObject, useLayoutEffect } from "react";

/**
 * Sets CSS custom properties on an element through the CSSOM. The page CSP
 * (style-src 'self') forbids inline style attributes, but CSSOM writes are allowed,
 * so dynamic sizes and positions go through here and stylesheet classes read them.
 */
export function useCssVars(ref: RefObject<HTMLElement | null>, vars: Record<`--${string}`, string | number | null>): void {
  const key = JSON.stringify(vars);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    for (const [k, v] of Object.entries(JSON.parse(key) as Record<string, string | number | null>)) {
      if (v === null) el.style.removeProperty(k);
      else el.style.setProperty(k, String(v));
    }
  }, [ref, key]);
}
