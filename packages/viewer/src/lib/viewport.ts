import { type RefObject, useEffect, useState } from "react";

/** The on-screen keyboard is taken to be open when it hides more than this many CSS px. */
const KEYBOARD_PX = 120;

/**
 * Keeps a fixed, full-screen layout inside the part of the page the on-screen keyboard
 * leaves visible. Mobile browsers do not shrink the layout when the keyboard opens
 * (iOS Safari never does; Chrome only with interactive-widget=resizes-content), they
 * scroll it and cover the bottom. This follows window.visualViewport instead: it sets
 * --vv-top and --vv-height on the element (the .ph-app class reads them), so the live
 * screen shrinks to fit above the text box rather than sliding under the keyboard.
 *
 * Returns whether the keyboard is open, so the page can drop what it does not need then.
 */
export function useVisibleViewport(ref: RefObject<HTMLElement | null>): boolean {
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    let frame = 0;
    const apply = () => {
      frame = 0;
      const el = ref.current;
      // Ignore pinch zoom: only a keyboard changes the height at scale 1.
      if (vv.scale > 1.01) return;
      if (el) {
        el.style.setProperty("--vv-top", `${Math.max(0, vv.offsetTop)}px`);
        el.style.setProperty("--vv-height", `${vv.height}px`);
      }
      setKeyboardOpen(window.innerHeight - vv.height > KEYBOARD_PX);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(apply);
    };
    apply();
    vv.addEventListener("resize", schedule);
    vv.addEventListener("scroll", schedule);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      vv.removeEventListener("resize", schedule);
      vv.removeEventListener("scroll", schedule);
    };
  }, [ref]);
  return keyboardOpen;
}
