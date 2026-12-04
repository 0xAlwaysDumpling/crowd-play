import { type RefObject, useLayoutEffect } from "react";

/**
 * Sets CSS custom properties on an element through the CSSOM. The page CSP
 * (style-src 'self') forbids inline style attributes, but CSSOM writes are allowed,
 * so dynamic sizes and positions go through here and stylesheet classes read them.
 */
export function useCssVars(ref: RefObject<HTMLElement | null>, vars: Record<`--${string}`, string | number | null>): void {
  // Runs after every render: the element may mount later than the values change
  // (for example when a bar appears), and setting an unchanged property is cheap.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    for (const [k, v] of Object.entries(vars)) {
      if (v === null) el.style.removeProperty(k);
      else if (el.style.getPropertyValue(k) !== String(v)) el.style.setProperty(k, String(v));
    }
  });
}
