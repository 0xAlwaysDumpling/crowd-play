/** Small JSON stores under the Host's data directory (0700 dir, 0600 files). */
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { OwnerIdentity } from "@phone-harness/adapter-contract";
import { DEFAULT_SETTINGS, type OwnershipMarker, type OwnershipMarkerStore, type PhonePlatform, type Settings } from "@phone-harness/core";
import { SHARING_PROVIDER_IDS } from "@phone-harness/sharing-contract";
import { AI_PROVIDERS, type AiProviderId } from "../ai/gateway.js";

async function writePrivate(path: string, data: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await chmod(dirname(path), 0o700);
  const tmp = `${path}.tmp`;
  await writeFile(tmp, data, { mode: 0o600 });
  await rename(tmp, path);
}

/** Ownership marker for crash detection. A marker that cannot be read throws, which fails closed. */
export class FileMarkerStore implements OwnershipMarkerStore {
  constructor(private readonly path: string) {}

  async load(): Promise<OwnershipMarker | null> {
    let text: string;
    try {
      text = await readFile(this.path, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
    const m = JSON.parse(text) as { owner?: OwnerIdentity; setAt?: number };
    if (!m.owner || typeof m.owner.id !== "string" || typeof m.setAt !== "number") throw new Error("corrupt marker");
    return { owner: m.owner, setAt: m.setAt };
  }

  save(marker: OwnershipMarker): Promise<void> {
    return writePrivate(this.path, JSON.stringify(marker));
  }

  async clear(): Promise<void> {
    await rm(this.path, { force: true });
  }
}

export interface DesktopSettings extends Settings {
  /** Which kind of phone is shared (Requirement 15.1). */
  readonly phonePlatform: PhonePlatform;
  /** Apple Developer Team ID used to sign the WDA runner. */
  readonly teamId: string;
  /** Bundle id for the runner, unique to this Host. */
  readonly runnerBundleId: string;
  /** Which ngrok token to use: a saved token's id, "config" for the Host's own ngrok config, or "" for the default. */
  readonly ngrokTokenId: string;
  readonly aiProvider: AiProviderId | null;
  readonly aiModel: string;
  /** Save each action's proof on this Mac. Off: kept in memory until the app quits. */
  readonly keepHistory: boolean;
  /** Save before/after screenshots with the proof. Off: only the text record is saved. */
  readonly keepScreenshots: boolean;
  /** Delete saved proof older than this many days. 0 keeps it until the Host deletes it. */
  readonly historyDays: number;
}

export const HISTORY_DAY_CHOICES = [0, 1, 7, 30, 90] as const;

export const DEFAULT_DESKTOP_SETTINGS: DesktopSettings = {
  ...DEFAULT_SETTINGS,
  phonePlatform: "ios",
  teamId: "",
  runnerBundleId: "",
  ngrokTokenId: "",
  aiProvider: null,
  aiModel: "",
  keepHistory: true,
  keepScreenshots: true,
  historyDays: 0,
};

const KINDS = new Set(["tap", "swipe", "text", "agent-task"]);

/**
 * Validates every field; anything invalid falls back to its default. An out-of-range turn length
 * keeps `previous.turnDurationMs`, the last valid value (Requirement 7.8).
 */
export function sanitizeSettings(raw: unknown, previous: DesktopSettings = DEFAULT_DESKTOP_SETTINGS): DesktopSettings {
  const r = (raw ?? {}) as Record<string, unknown>;
  const d = DEFAULT_DESKTOP_SETTINGS;
  const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);
  const str = (v: unknown, re: RegExp, fallback: string) => (typeof v === "string" && re.test(v) ? v : fallback);
  const allowed = Array.isArray(r.allowedActions) ? r.allowedActions.filter((k): k is Settings["allowedActions"][number] => KINDS.has(k as string)) : d.allowedActions;
  const turn = typeof r.turnDurationMs === "number" && r.turnDurationMs >= 5_000 && r.turnDurationMs <= 600_000 ? r.turnDurationMs : previous.turnDurationMs;
  return {
    allowedActions: [...new Set(allowed)],
    proofVisibility: r.proofVisibility === "full" || r.proofVisibility === "blurred" || r.proofVisibility === "result-only" ? r.proofVisibility : d.proofVisibility,
    turnDurationMs: turn,
    admissionMode: r.admissionMode === "anarchy" || r.admissionMode === "turn" ? r.admissionMode : d.admissionMode,
    aiEnabled: r.aiEnabled === true,
    selectedSharingProvider: SHARING_PROVIDER_IDS.includes(r.selectedSharingProvider as never) ? (r.selectedSharingProvider as DesktopSettings["selectedSharingProvider"]) : null,
    screenshotPermission: bool(r.screenshotPermission, d.screenshotPermission),
    chatMute: bool(r.chatMute, d.chatMute),
    roomTheme: r.roomTheme === "swipe-night" ? "swipe-night" : "default",
    phonePlatform: r.phonePlatform === "android" ? "android" : "ios",
    teamId: str(r.teamId, /^[A-Z0-9]{10}$/, d.teamId),
    runnerBundleId: str(r.runnerBundleId, /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/, d.runnerBundleId),
    ngrokTokenId: str(r.ngrokTokenId, /^(ngrok(-[0-9]{1,6})?|config)$/, d.ngrokTokenId),
    aiProvider: AI_PROVIDERS.includes(r.aiProvider as AiProviderId) ? (r.aiProvider as AiProviderId) : null,
    aiModel: str(r.aiModel, /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,199}$/, d.aiModel),
    keepHistory: typeof r.keepHistory === "boolean" ? r.keepHistory : d.keepHistory,
    keepScreenshots: typeof r.keepScreenshots === "boolean" ? r.keepScreenshots : d.keepScreenshots,
    historyDays: HISTORY_DAY_CHOICES.includes(r.historyDays as never) ? (r.historyDays as number) : d.historyDays,
  };
}

export class SettingsStore {
  private current: DesktopSettings = DEFAULT_DESKTOP_SETTINGS;

  constructor(private readonly path: string) {}

  async load(): Promise<DesktopSettings> {
    try {
      this.current = sanitizeSettings(JSON.parse(await readFile(this.path, "utf8")));
    } catch {
      this.current = DEFAULT_DESKTOP_SETTINGS;
    }
    return this.current;
  }

  get(): DesktopSettings {
    return this.current;
  }

  async update(patch: Partial<DesktopSettings>): Promise<DesktopSettings> {
    this.current = sanitizeSettings({ ...this.current, ...patch }, this.current);
    await writePrivate(this.path, JSON.stringify(this.current, null, 2));
    return this.current;
  }
}
