/** Parses `uiautomator dump` XML into a fingerprint and a text summary. */
import { createHash } from "node:crypto";

export interface UiNode {
  readonly cls: string;
  readonly pkg: string;
  readonly text: string;
  readonly desc: string;
  readonly id: string;
  readonly bounds: string;
  /** Changes on its own (status bar, clock, battery): left out of fingerprints and summaries. */
  readonly volatile: boolean;
}

const ATTR = /([a-z-]+)="([^"]*)"/g;

function unescapeXml(s: string): string {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_m, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&");
}

/**
 * System UI elements that change by themselves. The whole subtree under a status bar
 * container is volatile; clock, date, and battery readouts are volatile anywhere in
 * system UI (lock screen clock, shade clock). Everything else system UI draws, such as
 * the notification shade, the lock screen, and dialogs, stays in the fingerprint, so
 * opening or closing them counts as a screen change.
 */
const VOLATILE_SUBTREE = /:id\/(status_bar[a-z_]*|statusBar[A-Za-z]*|status_bar_container|system_icons)$/;
/**
 * Readouts that change by themselves wherever system UI draws them: clock and date,
 * battery, and status icons such as mobile signal and Wi-Fi strength (seen live on a
 * Samsung shade: the signal icon's description changed between two dumps).
 */
const VOLATILE_ID = /:id\/[a-z_]*(clock|hour|minute|colon|date|time|battery|percentage|signal|wifi|network|carrier|operator|mobile|data_activity|status_icon|notification_icon)[a-z_]*$/i;

export function parseUiNodes(xml: string): UiNode[] {
  const nodes: UiNode[] = [];
  // Depth of the innermost open volatile subtree, or -1.
  let volatileDepth = -1;
  let depth = 0;
  for (const m of xml.matchAll(/<node\b([^>]*?)(\/?)>|<\/node>/g)) {
    if (m[0] === "</node>") {
      depth--;
      if (volatileDepth >= 0 && depth <= volatileDepth) volatileDepth = -1;
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const a of (m[1] ?? "").matchAll(ATTR)) attrs[a[1]!] = unescapeXml(a[2]!);
    const pkg = attrs.package ?? "";
    const id = attrs["resource-id"] ?? "";
    const systemUi = pkg === "com.android.systemui";
    const startsSubtree = systemUi && VOLATILE_SUBTREE.test(id);
    const selfClosing = m[2] === "/";
    nodes.push({
      cls: attrs.class ?? "",
      pkg,
      text: attrs.text ?? "",
      desc: attrs["content-desc"] ?? "",
      id,
      bounds: attrs.bounds ?? "",
      volatile: volatileDepth >= 0 || startsSubtree || (systemUi && VOLATILE_ID.test(id)),
    });
    if (!selfClosing) {
      if (startsSubtree && volatileDepth < 0) volatileDepth = depth;
      depth++;
    }
  }
  return nodes;
}

export function stableNodes(nodes: readonly UiNode[]): UiNode[] {
  return nodes.filter((n) => !n.volatile);
}

export function fingerprintNodes(nodes: readonly UiNode[]): string {
  const key = stableNodes(nodes).map((n) => [n.cls, n.text, n.desc, n.id, n.bounds]);
  return createHash("sha256").update(JSON.stringify(key)).digest("hex");
}

const SUMMARY_LIMIT = 4000;

export function summarizeNodes(nodes: readonly UiNode[]): string {
  const parts: string[] = [];
  let size = 0;
  for (const n of stableNodes(nodes)) {
    const text = n.text || n.desc;
    if (!text) continue;
    const item = `${n.cls.split(".").pop() ?? n.cls}:${text}`;
    size += item.length + 1;
    if (size > SUMMARY_LIMIT) {
      parts.push("…");
      break;
    }
    parts.push(item);
  }
  return parts.join("\n");
}

/** Parses `wm size`; an override size (set by the user) wins over the physical size. */
export function parseWmSize(text: string): { width: number; height: number } | null {
  const pick = (label: string) => new RegExp(`${label} size:\\s*(\\d+)x(\\d+)`).exec(text);
  const m = pick("Override") ?? pick("Physical");
  if (!m) return null;
  const width = Number(m[1]);
  const height = Number(m[2]);
  return width > 0 && height > 0 ? { width, height } : null;
}

/** True when the keyguard is showing or the screen is off, from `dumpsys window` and `dumpsys power`. */
export function parseLocked(windowDump: string, powerDump: string): boolean | null {
  const keyguard = /(mShowingLockscreen|mDreamingLockscreen|isKeyguardShowing|mKeyguardShowing|KeyguardShowing)=true/.test(windowDump);
  const asleep = /mWakefulness=(Asleep|Dozing)/.test(powerDump) || /Display Power: state=OFF/.test(powerDump);
  const known = /mShowingLockscreen|mDreamingLockscreen|isKeyguardShowing|mKeyguardShowing|KeyguardShowing/.test(windowDump) || /mWakefulness=/.test(powerDump);
  return known ? keyguard || asleep : null;
}

/**
 * Whether the on-screen keyboard is showing, from `dumpsys input_method`. Android reports
 * mInputShown=true only while the keyboard is up (checked on Android 13, Samsung); the
 * input view stays "shown" in the background, so mIsInputViewShown is not used.
 */
export function parseKeyboardShown(dumpsys: string): boolean | null {
  const m = /\bmInputShown=(true|false)\b/.exec(dumpsys);
  return m ? m[1] === "true" : null;
}
