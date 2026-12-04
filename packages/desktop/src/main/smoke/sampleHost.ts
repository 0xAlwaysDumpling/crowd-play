/**
 * Sample data for the Smoke_Run screenshots (Requirement 19). Stands in for the
 * AppController behind the "ph:invoke" and "ph:latestFrame" IPC channels, so every
 * Setup_Flow screen, the Room_Screen and the Settings_Page can be shown without a phone,
 * Xcode or a sharing provider.
 *
 * Only main.ts's shots mode (PHONE_HARNESS_SMOKE=1 with PHONE_HARNESS_SMOKE_SHOTS set)
 * uses it; normal runs never create one. No Electron imports, so it can be unit tested.
 */
import { CHECK_LABELS } from "@phone-harness/sharing-contract";
import { IOS_SETUP_STEPS, type IosSetupStep, SETUP_STEP_INSTRUCTIONS, SETUP_STEP_LABELS } from "@phone-harness/core";
import type { HostState, LatestFrame } from "../../app/controller.js";
import { DEFAULT_DESKTOP_SETTINGS, type DesktopSettings } from "../../app/stores.js";

/**
 * The states the shots need, after the Reference_Images:
 * - platform: Step 1, Phone type (s1-device)
 * - signing: Step 1, Apple signing (s1-signing)
 * - connect: Step 1, Connect and check, waiting on Developer Mode (s1-connect, setup-*)
 * - online: Step 2, all checks passed (s2-online)
 * - start: Step 3, rules and start (s3-start*)
 * - live: a live room with three friends and chat (live-*, settings-*)
 * - swipe-night: a live room under the Swipe_Night_Preset on the made-up dating app
 *   "kindling", with swipe results and swipe-night reactions (swipe-night Req 10.1)
 */
export const SAMPLE_SCENARIOS = ["platform", "signing", "connect", "online", "start", "live", "swipe-night"] as const;
export type SampleScenario = (typeof SAMPLE_SCENARIOS)[number];

export const SAMPLE_PHONE = "Johnny's iPhone 15";
export const SAMPLE_LINK = "https://a1b2-c3d4.ngrok-free.app/r/k7Qp2";
export const SAMPLE_FRIENDS = [
  { id: "v-maya", name: "Maya" },
  { id: "v-leo", name: "Leo" },
  { id: "v-ava", name: "Ava" },
] as const;

/** The swipe-night room's friends, in join order (sampleRoom.ts SWIPE_NIGHT_FRIENDS). */
export const SWIPE_NIGHT_SAMPLE_FRIENDS = [
  { id: "v-maya", name: "Maya" },
  { id: "v-sam", name: "Sam" },
  { id: "v-leo", name: "Leo" },
  { id: "v-ava", name: "Ava" },
] as const;
/** The Swipe_Night_Preset values (renderer rules/presets.ts; smoke.test.ts checks they match). */
const SWIPE_NIGHT_RULES = {
  admissionMode: "turn",
  turnDurationMs: 20_000,
  allowedActions: ["swipe"],
  proofVisibility: "result-only",
  aiEnabled: false,
  screenshotPermission: false,
  chatMute: false,
  roomTheme: "swipe-night",
} as const satisfies Partial<DesktopSettings>;
const SIGNING: NonNullable<HostState["setup"]["signing"]> = {
  teamId: "",
  bundleId: "",
  teams: [
    { teamId: "A1B2C3D4E5", name: "Johnny (Personal Team)", expires: "2027-03-01" },
    { teamId: "Z9Y8X7W6V5", name: "Example Labs", expires: "2026-12-20" },
  ],
  suggestedBundleId: "com.phoneharness.wda.A1B2C3D4E5",
  bundleBase: "com.phoneharness.wda",
};

function iosSteps(done: number): HostState["setup"]["steps"] {
  return IOS_SETUP_STEPS.map((id, i) => ({ id, label: SETUP_STEP_LABELS[id], done: i < done, current: i === done }));
}

const CHECKS = Object.values(CHECK_LABELS).map((label) => ({ label, passed: true }));

export interface SampleHostOptions {
  /** Epoch ms "now" for start times and chat; defaults to Date.now(). */
  readonly now?: () => number;
  /** The Phone_Mirror image, a data: URL; null shows "waiting for the phone". */
  readonly frameDataUrl?: string | null;
  /** The Phone_Mirror image of the swipe-night scenario (the "kindling" screen); defaults to frameDataUrl. */
  readonly swipeNightFrameDataUrl?: string | null;
}

/** A stand-in AppController for the Host renderer, answering from the current scenario. */
export class SampleHost {
  private scenario: SampleScenario = "live";
  private settings: DesktopSettings;
  private readonly listeners = new Set<() => void>();
  private readonly now: () => number;
  private readonly frameDataUrl: string | null;
  private readonly swipeNightFrameDataUrl: string | null;
  private readonly startedAt: number;
  /** Every method the renderer called, for the smoke report. */
  readonly calls: string[] = [];

  constructor(options: SampleHostOptions = {}) {
    this.now = options.now ?? Date.now;
    this.frameDataUrl = options.frameDataUrl ?? null;
    this.swipeNightFrameDataUrl = options.swipeNightFrameDataUrl ?? this.frameDataUrl;
    this.startedAt = this.now() - 14 * 60_000;
    this.settings = {
      ...DEFAULT_DESKTOP_SETTINGS,
      phonePlatform: "ios",
      admissionMode: "turn",
      turnDurationMs: 30_000,
      allowedActions: ["tap", "swipe", "text"],
      proofVisibility: "blurred",
      screenshotPermission: true,
      selectedSharingProvider: "ngrok",
      teamId: "A1B2C3D4E5",
      runnerBundleId: "com.phoneharness.wda.A1B2C3D4E5",
    };
  }

  setScenario(scenario: SampleScenario): void {
    this.scenario = scenario;
    this.emit();
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Answers one allow-listed method. Actions that would touch the phone or the network do nothing. */
  async invoke(method: string, args: readonly unknown[]): Promise<unknown> {
    this.calls.push(method);
    switch (method) {
      case "state":
        return this.state();
      case "updateSettings":
        this.settings = { ...this.settings, ...(args[0] as Partial<DesktopSettings>) };
        this.emit();
        return this.settings;
      case "proofHistory":
        return this.history();
      case "historyUsage":
        return { count: 3, bytes: 1_843_200 };
      default:
        return null;
    }
  }

  async latestFrame(): Promise<LatestFrame> {
    const dataUrl = this.scenario === "live" ? this.frameDataUrl : this.scenario === "swipe-night" ? this.swipeNightFrameDataUrl : null;
    return dataUrl ? { dataUrl, capturedAt: this.now() - 1000 } : { dataUrl: null, capturedAt: null };
  }

  state(): HostState {
    const sc = this.scenario;
    const phoneReady = sc === "online" || sc === "start" || sc === "live" || sc === "swipe-night";
    const sharingReady = sc === "start" || sc === "live" || sc === "swipe-night";
    const swipeNight = sc === "swipe-night";
    const live = sc === "live" || swipeNight;
    const done = phoneReady ? IOS_SETUP_STEPS.length : sc === "platform" ? 0 : sc === "signing" ? 1 : 2;
    const currentStep: IosSetupStep | undefined = (IOS_SETUP_STEPS as readonly IosSetupStep[])[done];
    const now = this.now();
    return {
      platform: "ios",
      setup: {
        steps: iosSteps(done),
        ready: phoneReady,
        summary: phoneReady ? `Your phone is ready: ${SAMPLE_PHONE}, iOS 18.1.` : null,
        failure: null,
        // Phone type and Apple signing show while signing is missing (steps.ts phoneStageOf).
        needsSigningInfo: sc === "platform" || sc === "signing",
        instructions: currentStep && !phoneReady ? [...SETUP_STEP_INSTRUCTIONS[currentStep]] : [],
        autoChecking: false,
        signing: sc === "platform" || sc === "signing" ? SIGNING : null,
        screenAwake: null,
      },
      sharing: {
        offered: [
          { id: "ngrok", displayName: "ngrok" },
          { id: "cloudflare-tunnel", displayName: "Cloudflare Tunnel" },
        ],
        notValidated: [],
        selected: phoneReady ? "ngrok" : null,
        state: sharingReady ? "ready" : sc === "online" ? "checking" : "idle",
        ready: sharingReady,
        checks: phoneReady ? CHECKS : [],
        guidance: [],
        steps: [],
        autoSetup: null,
        canAutoSetup: true,
        checking: false,
        ngrok: {
          installed: true,
          tokens: [{ id: "t1", label: "Token ••••8f2a", source: "saved" }],
          activeTokenId: "t1",
        },
        toast: null,
      },
      room: swipeNight
        ? this.swipeNightRoom(now)
        : live
        ? {
            active: true,
            link: SAMPLE_LINK,
            viewers: SAMPLE_FRIENDS.length,
            startedAt: this.startedAt,
            people: SAMPLE_FRIENDS.map((f) => ({ ...f })),
            turn: { holder: "v-maya", queue: ["v-leo", "v-ava"], startedAt: now - 12_000 },
            chat: [
              { id: 1, name: "Leo", at: now - 70_000, kind: "text", text: "ok now open wifi and switch it off 😈" },
              { id: 2, name: "Maya", at: now - 60_000, kind: "text", text: "on it" },
              { id: 3, name: "Ava", at: now - 40_000, kind: "reaction", text: "😱" },
              { id: 4, name: "Ava", at: now - 30_000, kind: "notice", text: "Ava saved a screenshot" },
            ],
            lastSwipe: null,
            swipes: [],
          }
        : { active: false, link: null, viewers: 0, startedAt: null, people: [], turn: { holder: null, queue: [], startedAt: null }, chat: [], lastSwipe: null, swipes: [] },
      controls: { stop: false, takeover: false, crash: false, blocked: null, ownership: live ? "Friends in control" : "Nobody" },
      recovery: { causes: [], guidance: [] },
      settings: swipeNight ? { ...this.settings, ...SWIPE_NIGHT_RULES, allowedActions: [...SWIPE_NIGHT_RULES.allowedActions] } : this.settings,
      ai: {
        configured: false,
        subscriptions: [
          { provider: "claude", status: "disconnected", installed: true },
          { provider: "chatgpt", status: "disconnected", installed: true },
        ],
      },
      adapters: ["sidetap"],
      limits: [],
      version: "smoke",
      notices: [],
    };
  }

  /**
   * The swipe-night room, after the swipe-night prototype (prototype.html?app=dating): Maya swiped left, Leo
   * swiped right on the "kindling" sample profile, reactions from the swipe-night set, and
   * Maya holds the turn with Sam next.
   */
  private swipeNightRoom(now: number): HostState["room"] {
    const right = { from: { x: 0.25, y: 0.5 }, to: { x: 0.75, y: 0.5 } };
    const left = { from: { x: 0.75, y: 0.5 }, to: { x: 0.25, y: 0.5 } };
    const swipes = [
      { id: "s1", name: "Maya", result: "succeeded", at: now - 80_000, direction: "left", path: left },
      { id: "s2", name: "Leo", result: "succeeded", at: now - 2_000, direction: "right", path: right },
    ] as const satisfies HostState["room"]["swipes"];
    return {
      active: true,
      link: SAMPLE_LINK,
      viewers: SWIPE_NIGHT_SAMPLE_FRIENDS.length,
      startedAt: this.startedAt,
      people: SWIPE_NIGHT_SAMPLE_FRIENDS.map((f) => ({ ...f })),
      turn: { holder: "v-maya", queue: ["v-sam", "v-leo", "v-ava"], startedAt: now - 2_000 },
      chat: [
        { id: 1, name: "Ava", at: now - 70_000, kind: "text", text: "NO not that one, he had a sailboat" },
        { id: 2, name: "Leo", at: now - 50_000, kind: "text", text: "my turn. jordan climbs, johnny climbs. it's fate" },
        { id: 3, name: "Ava", at: now - 1_500, kind: "reaction", text: "\u2764\uFE0F" },
        { id: 4, name: "Maya", at: now - 1_000, kind: "text", text: '"will judge your coffee order" is a red flag' },
        { id: 5, name: "Maya", at: now - 500, kind: "reaction", text: "🚩" },
      ],
      lastSwipe: swipes[1],
      swipes: [...swipes],
    };
  }
  private history() {
    const now = this.now();
    return [
      { requestId: "r1", description: "Tap “Wi-Fi”", result: "succeeded", timestamp: now - 5_000, elapsedMs: 800, visibility: "full", actor: "Maya" },
      { requestId: "r2", description: "Swipe up", result: "uncertain", timestamp: now - 25_000, elapsedMs: 1400, visibility: "full", actor: "Leo" },
      { requestId: "r3", description: "Type “hello”", result: "failed", timestamp: now - 60_000, elapsedMs: 600, visibility: "full", actor: "Ava" },
    ];
  }

  private emit(): void {
    for (const l of [...this.listeners]) l();
  }
}
