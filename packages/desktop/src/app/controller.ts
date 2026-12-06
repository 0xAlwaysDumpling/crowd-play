import { existsSync } from "node:fs";
/**
 * AppController: wires every component together (task 13.4). It has no Electron
 * imports, so it can be tested directly; the Electron main process only forwards IPC.
 */
import { join } from "node:path";
import { type DecodedImage, type Frame, type OwnerIdentity, type OwnershipState, systemClock } from "@phone-harness/adapter-contract";
import { type AdbExec, AndroidAdapter, AndroidSetup, createAdbExec, defaultAdbPath, type H264Decoder } from "@phone-harness/android-adapter";
import {
  AdmissionController,
  Coordinator,
  type CoordinatorEvent,
  FrameWatch,
  type ImageBlurrer,
  type PhonePlatform,
  PolicyEngine,
  type ProofRecord,
  ProofStore,
  RecoveryManager,
  type RecoveryState,
  RoomHolds,
  SETUP_STEPS_BY_PLATFORM,
  SETUP_STEP_INSTRUCTIONS,
  SETUP_STEP_LABELS,
  SetupGuide,
  type StepOutcome,
  foregroundApp,
  projectProof,
  readySummary,
} from "@phone-harness/core";
import { CredentialStore, Redactor, type SecretCipher, createRedactingLogger, type LogSink, type Logger } from "@phone-harness/credential-store";
import { RoomServer } from "@phone-harness/room-server";
import {
  CloudflareTunnelProvider,
  LocalhostRunProvider,
  NOT_VALIDATED_SHARING_OPTIONS,
  NgrokProvider,
  PublicPathProbe,
  SharingPathManager,
  TailscaleFunnelProvider,
  isAllowedSetupUrl,
} from "@phone-harness/sharing";
import { CHECK_LABELS, type ReachabilityProbe, type SharingGuidance, type SharingProviderId } from "@phone-harness/sharing-contract";
import { createSideTapAdapter } from "@phone-harness/sidetap-adapter";
import { type ArgentTools, ArgentControlAdapter, createSdkArgentTools } from "@phone-harness/argent-adapter";
import { type AiSubscriptionId, SUBSCRIPTION_LABEL } from "../ai/cli.js";
import { AiGateway, type AiProviderId, type SubscriptionRunners, isSubscription } from "../ai/gateway.js";
import {
  type AiConnectionState,
  AiConnections,
  type AiLoginFactory,
  type SubscriptionSecrets,
  createLocalAiLogin,
  credentialSecrets,
} from "../ai/subscription-login.js";
import { IosSetup, pickInstalledRunner } from "../setup/ios-setup.js";
import type { ProcessRunner } from "../setup/processes.js";
import { macUsbHasAndroid } from "../setup/usb-scan.js";
import { type SigningTeam, detectSigningTeams, suggestBundleId } from "../setup/signing.js";
import { userInfo } from "node:os";
import { ownershipLabel } from "./ownership.js";
import { type DesktopSettings, FileMarkerStore, type IosControl, SettingsStore } from "./stores.js";
import { type ManagedAdapter, SwitchableAdapter } from "./switchable-adapter.js";

/** Device_Adapter implementations in Phase 1 (Requirement 2.2). agent-device is not offered. */
export const PHASE1_ADAPTERS = ["SideTap (iPhone)", "Argent (iPhone taps, swipes, typing; experimental)", "adb (Android)"] as const;

export const ROOM_OWNER: OwnerIdentity = { kind: "room", id: "host-room" };
/**
 * Sharing providers shown to the Host, first one is the default. Cloudflare Tunnel is
 * still implemented but hidden: its free Quick Tunnels buffer streamed responses, and the
 * room streams events and the phone's screen.
 */
export const OFFERED_SHARING: readonly SharingProviderId[] = ["ngrok", "localhost-run", "tailscale-funnel"];
/** Credential ids for saved ngrok tokens: "ngrok" (the first one), then "ngrok-2", "ngrok-3", ... */
const NGROK_TOKEN_ID = /^ngrok(-[0-9]{1,6})?$/;
const NGROK_TOKEN = /^[A-Za-z0-9_-]{20,200}$/;
/**
 * The Tailscale app's own command line, which always matches the running app. A separately
 * installed `tailscale` (e.g. Homebrew) can be a different version than the app it talks to.
 */
const TAILSCALE_APP_CLI = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
function tailscaleCli(): string {
  return existsSync(TAILSCALE_APP_CLI) ? TAILSCALE_APP_CLI : "tailscale";
}
export const PORTS = { wda: 8100, mjpeg: 9100, room: 8780, spikeViewer: 8770 } as const;

/** Requirement 12.2 and 12.3: stated limits shown in the app. */
export const STATED_LIMITS = [
  "Exclusive control only protects against apps that use this app's phone connection. It does not block someone touching the phone, or other tools that talk to the phone's control runner directly.",
  "Phase 1 does not guarantee that a tap shows up on the phone within 200 ms. Each action records how long it took.",
  "Friends see the phone's current screen only. Past screenshots stay on this Mac as proof. When you let friends save screenshots, they can keep their own copies of the screen.",
  "On Android, friends see the screen as a series of screenshots, a few per second, instead of smooth video. Android typing supports plain English letters, digits, and symbols only.",
] as const;

export interface AppControllerOptions {
  readonly dataDir: string;
  readonly repoRoot: string;
  /** Build output of packages/viewer, served to friends as the room page. */
  readonly viewerDir?: string;
  readonly runner: ProcessRunner;
  readonly cipher?: SecretCipher;
  readonly blurrer?: ImageBlurrer | null;
  /** Scales a live-screen frame down before friends get it (see RoomServer shrinkFrame). */
  readonly shrinkFrame?: (frame: Frame) => Frame;
  /** Decodes a live-screen JPEG, so iPhone observations can take their picture from the stream. */
  readonly decodeFrame?: (jpeg: Uint8Array) => DecodedImage | null;
  /** Encodes a raw Android capture (RGBA) as a small live-screen JPEG. */
  readonly encodeRawFrame?: (frame: { readonly width: number; readonly height: number; readonly rgba: Buffer }) => Uint8Array | null;
  /** A small picture of a frame for the live-screen watch (see FrameWatch signature). */
  readonly frameSignature?: (data: Uint8Array) => Uint8Array | null;
  /** Live Android video through the bundled scrcpy server; screenshots without it. */
  readonly androidVideo?: { readonly serverJar: string; readonly decoder: () => H264Decoder };
  /** Scales a screenshot down before it is sent to the AI. */
  readonly aiImage?: (image: Uint8Array) => Uint8Array;
  readonly logSink?: LogSink;
  /** Defaults to PORTS.room. */
  readonly roomPort?: number;
  /** Opens an https page in the Host's browser. Only provider setup pages are allowed. */
  readonly openUrl?: (url: string) => Promise<void>;
  /** Opens a room link in the Host's browser, for "Join room" and "Open as viewer". */
  readonly openRoomUrl?: (url: string) => Promise<void>;
  readonly androidUsbScan?: () => Promise<boolean | null>;
  /** Polling intervals; defaults 2 s for Android setup and 3 s for sharing setup. */
  readonly androidPollMs?: number;
  readonly sharingPollMs?: number;
  /** Test seams. A given adapter is used for both platforms. */
  readonly adapter?: ManagedAdapter;
  readonly androidAdb?: AdbExec;
  /** Test seam: the Argent tool-server. */
  readonly argentTools?: ArgentTools;
  readonly probe?: ReachabilityProbe;
  readonly iosSetup?: IosSetup;
  readonly fetchImpl?: typeof fetch;
  /** AI subscription seams: the CLI login, installed check, and plan runners. */
  readonly aiLogin?: AiLoginFactory;
  readonly aiInstalled?: (p: AiSubscriptionId) => boolean;
  readonly aiRunners?: Pick<SubscriptionRunners, "claude" | "codex">;
}

export interface HostState {
  readonly platform: PhonePlatform;
  readonly setup: {
    readonly steps: readonly { id: string; label: string; done: boolean; current: boolean }[];
    readonly ready: boolean;
    readonly summary: string | null;
    readonly failure: { title: string; correctiveAction: string } | null;
    readonly needsSigningInfo: boolean;
    /** What to do for the current step, shown before any check runs. */
    readonly instructions: readonly string[];
    /** True when the app checks the steps by itself (Android). */
    readonly autoChecking: boolean;
    /** iPhone signing help: teams found on this Mac and a suggested bundle id. Null when not needed. */
    readonly signing: {
      readonly teamId: string;
      readonly bundleId: string;
      readonly teams: readonly SigningTeam[];
      readonly suggestedBundleId: string;
      /** Bundle id prefix without a team; the UI appends the chosen team. */
      readonly bundleBase: string;
    } | null;
    /** Android: whether the screen stays on while plugged in. Null when unknown or not Android. */
    readonly screenAwake: { readonly stayOn: boolean; readonly timeoutMs: number | null } | null;
  };
  readonly sharing: {
    readonly offered: readonly { id: SharingProviderId; displayName: string }[];
    readonly notValidated: readonly { id: string; label: string; note: string }[];
    readonly selected: SharingProviderId | null;
    readonly state: string;
    readonly ready: boolean;
    readonly checks: readonly { label: string; passed: boolean; detail?: string }[];
    readonly guidance: readonly SharingGuidance[];
    readonly steps: readonly { id: string; title: string; instructions: string; helpUrl?: string }[];
    readonly autoSetup: { readonly running: boolean; readonly message: string; readonly needsToken: boolean } | null;
    readonly canAutoSetup: boolean;
    /** True while the five checks are running. */
    readonly checking: boolean;
    /**
     * ngrok on this Mac. `installed` is null until known. Tokens are never sent to the
     * window, only a label with their last 4 characters. `activeTokenId` is the token the
     * checks and the room use, or null when there is none.
     */
    readonly ngrok: {
      readonly installed: boolean | null;
      readonly tokens: readonly { readonly id: string; readonly label: string; readonly source: "saved" | "config" }[];
      readonly activeTokenId: string | null;
    };
    /** The latest message from a check the app ran by itself, shown once as a toast. */
    readonly toast: { readonly at: number; readonly message: string } | null;
  };
  readonly room: {
    readonly active: boolean;
    readonly link: string | null;
    readonly viewers: number;
    /** When the current room started, or null. */
    readonly startedAt: number | null;
    /** Friends in the room, in join order, with who holds the turn and who is next. */
    readonly people: readonly { readonly id: string; readonly name: string; readonly turn: boolean; readonly next: boolean }[];
    /** Take-turns state: the holder's name and time left. Null in "anyone, any time" or with nobody holding. */
    readonly turn: { readonly name: string; readonly remainingMs: number; readonly durationMs: number } | null;
    /** This room's actions, newest first, with the friend who sent them. */
    readonly activity: readonly ActivityEntry[];
    /** Room chat, oldest first. */
    readonly chat: readonly HostChatEntry[];
  };
  /** The connected phone's model, or null before setup finds it. */
  readonly phoneName: string | null;
  /** The app on the phone's screen at the last look, when the phone says. */
  readonly phoneApp: string | null;
  readonly controls: {
    readonly stop: boolean;
    readonly takeover: boolean;
    readonly crash: boolean;
    readonly blocked: string | null;
    readonly ownership: string;
  };
  readonly recovery: RecoveryState;
  readonly settings: DesktopSettings;
  readonly ai: { readonly configured: boolean; readonly subscriptions: readonly AiConnectionState[] };
  readonly adapters: readonly string[];
  readonly limits: readonly string[];
  readonly notices: readonly { level: "info" | "warning"; message: string; at: number }[];
}

export interface ActivityEntry {
  readonly requestId: string;
  readonly actor: string;
  readonly description: string;
  readonly result: string;
  readonly elapsedMs: number | null;
  readonly at: number;
  /** From receipt: when the command reached the phone, and when the room could act again. */
  readonly sentMs?: number | null;
  readonly readyMs?: number | null;
  /** "frames" (live screen) or "ui" (the screen's UI was read). */
  readonly path?: "frames" | "ui";
}

export interface HostChatEntry {
  readonly id: string;
  readonly at: number;
  readonly kind: string;
  readonly name: string;
  readonly text: string;
  readonly viewerId?: string;
}

type AnyFrame = { data: Uint8Array; timestamp: number; mimeType?: "image/jpeg" | "image/png" };

export class AppController {
  private readonly settingsStore: SettingsStore;
  private readonly credentials: CredentialStore;
  private readonly redactor = new Redactor();
  readonly logger: Logger;
  private readonly adapter: SwitchableAdapter;
  private ios: IosSetup;
  private readonly android: AndroidSetup;
  private readonly adbExec: AdbExec;
  /**
   * The live screen during a room: tells the Coordinator when the phone stopped moving
   * and whether the last observation still shows what is on screen.
   */
  private readonly watch: FrameWatch;
  /** Created when an iPhone is first controlled through Argent. */
  private argentTools: ArgentTools | null = null;
  private guide!: SetupGuide;
  private readonly holds: RoomHolds;
  private readonly admission: AdmissionController;
  private readonly coordinator: Coordinator;
  private readonly proofs: ProofStore;
  /** Proof from this session while "Save history" is off. Newest first, never written to disk. */
  private sessionProofs: ProofRecord[] = [];
  private lastPrune = 0;
  private readonly sharing: SharingPathManager;
  private readonly room: RoomServer;
  private readonly recovery: RecoveryManager;
  private readonly ai: AiGateway;
  private readonly aiConnections: AiConnections;
  private lastCheck: Awaited<ReturnType<SharingPathManager["check"]>> | null = null;
  private ownership: OwnershipState | null = null;
  private lastSetupOutcome: StepOutcome | null = null;
  private roomActive = false;
  private roomStartedAt: number | null = null;
  private activity: ActivityEntry[] = [];
  /** While a room runs: one live subscription to the screen, and its newest frame. */
  private mirror: { unsubscribe: () => void; frame: AnyFrame | null } | null = null;
  private notices: { level: "info" | "warning"; message: string; at: number }[] = [];
  private lastSharingRecheck = 0;
  private androidTimer: NodeJS.Timeout | null = null;
  private setupBusy = false;
  private sharingAuto: { running: boolean; message: string; needsToken: boolean } | null = null;
  private sharingTimer: NodeJS.Timeout | null = null;
  private sharingPollUntil = 0;
  private readonly ngrok: NgrokProvider;
  /** `ngrok version` and the token in the Host's ngrok config, re-read at most every 30 s. */
  private ngrokInfo: { at: number; installed: boolean; configToken: string | null } | null = null;
  /** The five checks in flight; a second request joins it instead of starting ngrok twice. */
  private sharingChecking: Promise<void> | null = null;
  private sharingToast: { at: number; message: string } | null = null;
  private closed = false;
  private signingTeamsCache: { at: number; value: SigningTeam[] } | null = null;
  private installedRunnersCache: { at: number; value: string[] } | null = null;
  private screenAwakeCache: { at: number; value: Awaited<ReturnType<AndroidSetup["screenAwake"]>> } | null = null;
  private readonly listeners = new Set<() => void>();

  private constructor(private readonly o: AppControllerOptions) {
    this.settingsStore = new SettingsStore(join(o.dataDir, "settings.json"));
    this.credentials = new CredentialStore(join(o.dataDir, "credentials"), o.cipher);
    this.logger = createRedactingLogger(this.redactor, o.logSink ?? (() => {}));
    this.adbExec = o.androidAdb ?? createAdbExec(defaultAdbPath());
    this.android = new AndroidSetup(this.adbExec, undefined, o.androidUsbScan ?? macUsbHasAndroid(o.runner));
    // The platform is read from settings in init(); start on iPhone and switch there.
    this.adapter = new SwitchableAdapter(() => this.makeAdapter("ios"));
    this.ios = o.iosSetup ?? this.makeIosSetup();
    const clock = systemClock;
    const settings = () => this.settingsStore.get();
    this.holds = new RoomHolds(this.adapter, ROOM_OWNER, new FileMarkerStore(join(o.dataDir, "ownership-marker.json")), Date.now);
    this.admission = new AdmissionController(clock, settings().turnDurationMs);
    this.proofs = new ProofStore(join(o.dataDir, "proof"));
    this.watch = new FrameWatch(o.frameSignature ? { signature: o.frameSignature } : {});
    this.coordinator = new Coordinator({
      adapter: this.adapter,
      room: ROOM_OWNER,
      holds: this.holds,
      policy: new PolicyEngine(this.adapter, ROOM_OWNER, settings),
      admission: this.admission,
      proofs: { save: (r) => this.saveProof(r) },
      clock,
      onEvent: (e) => this.onCoordinatorEvent(e),
      watch: this.watch,
      // An iPhone UI read takes 0.2 s to several seconds and blocks touches meanwhile:
      // wait for a longer pause before reading, so quick touches in a row do not wait on it.
      backgroundLookMs: () => (this.settingsStore.get().phonePlatform === "ios" ? 1500 : 400),
    });
    const runner = o.runner;
    this.ngrok = new NgrokProvider(runner, { token: () => this.activeNgrokToken() });
    this.sharing = new SharingPathManager({
      providers: {
        "tailscale-funnel": new TailscaleFunnelProvider(runner, tailscaleCli(), o.roomPort ?? PORTS.room),
        "cloudflare-tunnel": new CloudflareTunnelProvider(runner),
        "localhost-run": new LocalhostRunProvider(runner),
        ngrok: this.ngrok,
      },
      probe: o.probe ?? new PublicPathProbe(),
      roomPort: o.roomPort ?? PORTS.room,
      otherLocalPorts: [PORTS.wda, PORTS.mjpeg, PORTS.spikeViewer],
      onExposureEnded: (_p, reason) => {
        if (reason === "switched" || reason === "checks-failed") this.room.invalidateLink();
        this.changed();
      },
    });
    this.room = new RoomServer({
      coordinator: this.coordinator,
      admission: this.admission,
      holds: this.holds,
      frames: async () => {
        const f = await this.adapter.frames();
        return f.ok ? f.value : null;
      },
      settings,
      exposure: this.sharing,
      clock,
      blurrer: o.blurrer ?? null,
      ...(o.shrinkFrame ? { shrinkFrame: o.shrinkFrame } : {}),
      port: o.roomPort ?? PORTS.room,
      ...(o.viewerDir ? { viewerDir: o.viewerDir } : {}),
      onWarning: (m) => this.notice("warning", m),
      onChat: () => this.changed(),
      phoneName: () => this.platformSetup().phoneIdentity()?.model ?? null,
    });
    this.recovery = new RecoveryManager(
      {
        usbConnected: () => this.platformSetup().isConnected(),
        phoneLocked: async () => (await this.adapter.health()).locked,
        runnerUp: async () => (await this.adapter.health()).wda,
        sharing: () => this.sharingRecheck(),
      },
      this.holds,
      clock,
      () => this.coordinator.refresh(),
    );
    const subscriptionSecrets: SubscriptionSecrets = {
      get: (id) => this.credentials.get("ai-subscription", id),
      set: async (id, value) => void (await this.credentials.set("ai-subscription", id, value)),
      delete: (id) => this.credentials.delete("ai-subscription", id),
    };
    // CLI sign-ins and plan calls run in private homes under the app's data folder.
    const aiTemp = join(o.dataDir, "ai-temporary");
    this.ai = new AiGateway(this.credentials, settings, o.fetchImpl, undefined, { secrets: subscriptionSecrets, root: aiTemp, ...o.aiRunners });
    this.ai.onFailure = (detail) => this.logger.log("warn", `AI plan failed: ${detail}`);
    if (o.aiImage) this.ai.prepareImage = o.aiImage;
    this.aiConnections = new AiConnections(
      subscriptionSecrets,
      o.aiLogin ?? createLocalAiLogin(aiTemp),
      // AiConnections only passes validated claude.ai/claude.com or auth.openai.com pages.
      async (url) => {
        if (url.startsWith("https://")) await this.o.openUrl?.(url);
      },
      () => this.changed(),
      o.aiInstalled,
      (provider, credential) => void this.onSubscriptionConnected(provider, credential),
    );
    this.holds.onChange((flags) => {
      this.changed();
      // "Waiting for a fresh look" must not wait for someone to press Look again: when it is
      // the only thing holding the room, take that look ourselves once the screen settles.
      if (flags.uncertain && !flags.stop && !flags.takeover && !flags.failure && !flags.crash) this.scheduleFreshLook();
    });
    this.admission.onTurnChange(() => this.changed());
    this.recovery.onChange(() => this.changed());
  }

  static async create(o: AppControllerOptions): Promise<AppController> {
    const c = new AppController(o);
    await c.init();
    return c;
  }

  private makeAdapter(platform: PhonePlatform): ManagedAdapter {
    if (this.o.adapter) return this.o.adapter;
    if (platform === "android") {
      return new AndroidAdapter({
        adb: this.adbExec,
        serial: () => this.android.serial(),
        stateDir: join(this.o.dataDir, "android-state"),
        ...(this.o.encodeRawFrame ? { encodeFrame: this.o.encodeRawFrame } : {}),
        ...(this.o.androidVideo
          ? { video: { ...this.o.androidVideo, adbPath: defaultAdbPath(), log: (line: string) => this.logger.log("warn", line) } }
          : {}),
      });
    }
    const sidetap = createSideTapAdapter({
      stateDir: join(this.o.dataDir, "sidetap-state"),
      wdaPort: PORTS.wda,
      mjpegPort: PORTS.mjpeg,
      python: join(this.o.repoRoot, ".spike/sidetap-venv/bin/python"),
      script: join(this.o.repoRoot, "packages/sidetap-adapter/bridge/sidetap_bridge.py"),
      onStderr: (line) => this.logger.log("debug", `bridge: ${line}`),
      ...(this.o.decodeFrame ? { decodeFrame: this.o.decodeFrame } : {}),
    });
    if (this.settingsStore.get().iosControl !== "argent") return sidetap;
    // SideTap keeps the screen, frames, ownership, and STOP; Argent sends the input.
    this.argentTools ??= this.o.argentTools ?? createSdkArgentTools();
    return new ArgentControlAdapter({ inner: sidetap, tools: this.argentTools, udid: () => this.ios.selectedUdid() });
  }

  private platform(): PhonePlatform {
    return this.settingsStore.get().phonePlatform;
  }

  private platformSetup(): IosSetup | AndroidSetup {
    return this.platform() === "android" ? this.android : this.ios;
  }

  private makeGuide(): SetupGuide {
    const p = this.platform();
    return new SetupGuide(this.platformSetup().verifiers(), SETUP_STEPS_BY_PLATFORM[p]);
  }

  private makeIosSetup(): IosSetup {
    const s = this.settingsStore.get();
    return new IosSetup({
      runner: this.o.runner,
      wda: {
        projectPath: join(this.o.repoRoot, ".spike/wda/WebDriverAgent.xcodeproj"),
        derivedDataPath: join(this.o.dataDir, "wda-derived-data"),
        teamId: s.teamId || "UNSET00000",
        bundleId: s.runnerBundleId || "com.example.phoneharness.wda",
        wdaPort: PORTS.wda,
        mjpegPort: PORTS.mjpeg,
      },
    });
  }

  private async init(): Promise<void> {
    const s = await this.settingsStore.load();
    // Rebuilt with the loaded settings: the platform and, for an iPhone, what sends input.
    if (s.phonePlatform !== "ios" || s.iosControl !== "sidetap") this.adapter.use(() => this.makeAdapter(s.phonePlatform));
    // The constructor built the iPhone setup before settings were loaded, so it had no
    // Team ID ("UNSET00000") until the Host pressed Save again. Rebuild it with the saved one.
    if (!this.o.iosSetup) this.ios = this.makeIosSetup();
    this.guide = this.makeGuide();
    this.admission.setMode(s.admissionMode);
    this.redactor.setSecrets(await this.credentials.secretValues());
    for (const id of ["claude", "chatgpt"] as const) {
      const c = await this.credentials.get("ai-subscription", id).catch(() => null);
      if (c) for (const v of credentialSecrets(id, c)) this.redactor.addSecret(v);
    }
    // ngrok is the default, and a saved provider that is no longer offered falls back to it.
    const provider = s.selectedSharingProvider && OFFERED_SHARING.includes(s.selectedSharingProvider) ? s.selectedSharingProvider : OFFERED_SHARING[0]!;
    await this.sharing.select(provider);
    if (provider !== s.selectedSharingProvider) await this.settingsStore.update({ selectedSharingProvider: provider });
    await this.applyAi();
    await this.pruneHistory(true);
    await this.room.listen();
    if (await this.holds.detectCrash()) {
      this.notice("warning", "The app restarted while it controlled the phone. Check the phone, then press Resume.");
    }
    this.scheduleAndroidPoll(0);
    // Sharing is checked by itself only once the phone step passes (verifySetupStep, the
    // Android poll), so no public tunnel opens while the Host is still on step 1.
    await this.autoCheckSharing();
  }

  // ---- Android auto-checking -----------------------------------------------------

  /** Requirement 15.3, checked automatically: no "Check this step" clicks on Android. */
  private scheduleAndroidPoll(delayMs = this.o.androidPollMs ?? 2_000): void {
    if (this.androidTimer || this.closed) return;
    if (this.platform() !== "android" || this.guide.isReady()) return;
    this.androidTimer = setTimeout(() => {
      this.androidTimer = null;
      void this.pollAndroidOnce().finally(() => this.scheduleAndroidPoll());
    }, delayMs);
    this.androidTimer.unref?.();
  }

  private stopAndroidPoll(): void {
    if (this.androidTimer) clearTimeout(this.androidTimer);
    this.androidTimer = null;
  }

  /** Advances through every step that passes now, then stops at the first that does not. */
  private async pollAndroidOnce(): Promise<void> {
    if (this.setupBusy || this.platform() !== "android") return;
    this.setupBusy = true;
    try {
      const before = JSON.stringify([this.guide.progress(), this.lastSetupOutcome?.guidance?.correctiveAction]);
      while (!this.guide.isReady()) {
        const r = await this.guide.verifyCurrent();
        this.lastSetupOutcome = r;
        if (!r.passed) break;
      }
      const after = JSON.stringify([this.guide.progress(), this.lastSetupOutcome?.guidance?.correctiveAction]);
      if (after !== before) this.changed();
    } finally {
      this.setupBusy = false;
    }
    await this.autoCheckSharing();
  }

  // ---- automatic sharing setup ---------------------------------------------------

  private async openSetupUrl(url: string): Promise<void> {
    if (!isAllowedSetupUrl(url)) {
      this.logger.log("warn", "refused to open a setup page that is not on an allowed provider host");
      return;
    }
    await this.o.openUrl?.(url);
  }

  /**
   * Installs and configures the selected provider as far as it can, opening the
   * provider's own pages for sign-in or consent. Then it keeps checking until setup is
   * complete and runs the five Reachability_Checks by itself.
   */
  async autoSetupSharing(): Promise<void> {
    if (this.roomActive) throw new Error("End the room before changing sharing setup.");
    if (!this.sharing.path()) throw new Error("Choose a sharing provider first.");
    this.stopSharingPoll();
    this.sharingAuto = { running: true, message: "Setting up…", needsToken: false };
    this.changed();
    const result = await this.sharing.autoSetup({
      openUrl: (url) => this.openSetupUrl(url),
      progress: (message) => {
        this.sharingAuto = { running: true, message, needsToken: false };
        this.changed();
      },
    });
    this.ngrokInfo = null;
    if (result.status === "failed") {
      this.sharingAuto = { running: false, message: result.message, needsToken: false };
      this.changed();
      return;
    }
    if (result.status === "waiting") {
      this.sharingAuto = { running: true, message: result.message, needsToken: result.needsToken === true };
      this.sharingPollUntil = Date.now() + 10 * 60_000;
      this.changed();
      this.scheduleSharingPoll();
      return;
    }
    await this.finishSharingSetup();
  }

  private scheduleSharingPoll(): void {
    if (this.sharingTimer || this.closed) return;
    this.sharingTimer = setTimeout(() => {
      this.sharingTimer = null;
      void this.pollSharingOnce();
    }, this.o.sharingPollMs ?? 3_000);
    this.sharingTimer.unref?.();
  }

  private stopSharingPoll(): void {
    if (this.sharingTimer) clearTimeout(this.sharingTimer);
    this.sharingTimer = null;
  }

  private async pollSharingOnce(): Promise<void> {
    if (!this.sharingAuto?.running || this.roomActive) return;
    this.ngrokInfo = null;
    if (await this.sharing.setupComplete()) {
      // Setup steps pass; finish any remaining automatic step (e.g. Tailscale's Funnel consent), then check.
      const again = await this.sharing.autoSetup({ openUrl: async () => {}, progress: () => {} });
      if (again.status === "done") return this.finishSharingSetup();
    }
    if (Date.now() > this.sharingPollUntil) {
      this.sharingAuto = { running: false, message: "Setup is still waiting. Press \"Set up for me\" to try again.", needsToken: this.sharingAuto.needsToken };
      this.changed();
      return;
    }
    this.scheduleSharingPoll();
  }

  private async finishSharingSetup(): Promise<void> {
    this.stopSharingPoll();
    this.sharingAuto = { running: true, message: "Setup done. Running the five checks…", needsToken: false };
    this.changed();
    try {
      await this.runSharingChecks();
      this.sharingAuto = {
        running: false,
        message: this.sharing.isReady() ? "Sharing is ready." : "Setup is done, but a check failed. See below.",
        needsToken: false,
      };
    } catch (e) {
      this.sharingAuto = { running: false, message: e instanceof Error ? this.redactor.redact(e.message) : "Checks failed.", needsToken: false };
    }
    this.changed();
  }

  // ---- state -------------------------------------------------------------------

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private changed(): void {
    for (const l of this.listeners) {
      try {
        l();
      } catch {
        // ignore listener errors
      }
    }
  }

  private notice(level: "info" | "warning", message: string): void {
    this.notices = [{ level, message: this.redactor.redact(message), at: Date.now() }, ...this.notices].slice(0, 20);
    this.logger.log(level === "warning" ? "warn" : "info", message);
    this.changed();
  }

  async state(): Promise<HostState> {
    const own = await this.adapter.getOwnership();
    this.ownership = own.ok ? own.value : null;
    const s = this.settingsStore.get();
    const flags = this.holds.snapshot();
    const progress = this.guide.progress();
    const path = this.sharing.path();
    const phone = this.platformSetup().phoneIdentity();
    const platform = this.platform();
    const failure = this.lastSetupOutcome && !this.lastSetupOutcome.passed ? this.lastSetupOutcome.guidance : null;
    return {
      platform,
      setup: {
        steps: this.guide.steps.map((id) => ({
          id,
          label: SETUP_STEP_LABELS[id],
          done: progress.verifiedSteps.includes(id),
          current: progress.currentStep === id,
        })),
        ready: this.guide.isReady(),
        summary: this.guide.isReady() && phone ? readySummary(phone) : null,
        failure: failure ? { title: failure.title, correctiveAction: failure.correctiveAction } : null,
        needsSigningInfo: platform === "ios" && (!s.teamId || !s.runnerBundleId),
        instructions: progress.currentStep ? SETUP_STEP_INSTRUCTIONS[progress.currentStep] : [],
        autoChecking: platform === "android" && !this.guide.isReady(),
        screenAwake: platform === "android" && this.guide.isReady() ? await this.readScreenAwake() : null,
        signing: platform === "ios" ? await this.signingInfo() : null,
      },
      sharing: {
        offered: this.sharing.offeredProviders().filter((p) => OFFERED_SHARING.includes(p.id)),
        notValidated: NOT_VALIDATED_SHARING_OPTIONS.map((x) => ({ ...x })),
        selected: path?.provider ?? null,
        state: path?.state ?? "unconfigured",
        ready: this.sharing.isReady(),
        checks: (path?.latestChecks ?? []).map((c) => ({
          label: CHECK_LABELS[c.check],
          passed: c.passed,
          ...(c.failureDetail ? { detail: this.redactor.redact(c.failureDetail) } : {}),
        })),
        guidance: this.lastCheck && this.lastCheck.provider === path?.provider ? this.lastCheck.guidance : [],
        steps: this.sharing.setupSteps().map((st) => ({
          id: st.id,
          title: st.title,
          instructions: st.instructions,
          ...(st.helpUrl ? { helpUrl: st.helpUrl } : {}),
        })),
        autoSetup: this.sharingAuto,
        canAutoSetup: !!path && !this.roomActive,
        checking: this.sharingChecking !== null,
        ngrok: await this.ngrokState(),
        toast: this.sharingToast,
      },
      room: {
        active: this.roomActive,
        link: this.room.currentLink(),
        viewers: this.room.viewerCount(),
        startedAt: this.roomStartedAt,
        ...this.roomPeople(s),
        activity: this.activity,
        chat: this.roomActive ? this.room.chat().map((c) => ({ id: c.id, at: c.at, kind: c.kind, name: c.name, text: c.text, viewerId: c.viewerId })) : [],
      },
      phoneName: phone?.model ?? null,
      phoneApp: this.phoneApp,
      controls: {
        stop: flags.stop,
        takeover: flags.takeover,
        crash: flags.crash,
        blocked: this.holds.blockedReason()?.message ?? null,
        ownership: ownershipLabel(this.ownership, flags.takeover),
      },
      recovery: this.recovery.state(),
      settings: s,
      ai: { configured: await this.ai.isConfigured(), subscriptions: await this.aiConnections.status() },
      adapters: PHASE1_ADAPTERS,
      limits: STATED_LIMITS,
      notices: this.notices,
    };
  }

  // ---- setup -------------------------------------------------------------------

  async setSigningInfo(teamId: string, runnerBundleId: string): Promise<void> {
    const s = await this.settingsStore.update({ teamId: teamId.trim().toUpperCase(), runnerBundleId: runnerBundleId.trim() });
    if (s.teamId !== teamId.trim().toUpperCase() || s.runnerBundleId !== runnerBundleId.trim()) {
      throw new Error("Team ID must be 10 letters or digits, and the bundle id must look like com.yourname.phoneharness");
    }
    if (!this.o.iosSetup) {
      await this.ios.stop();
      this.ios = this.makeIosSetup();
      if (this.platform() === "ios") this.guide = this.makeGuide();
    }
    this.changed();
  }

  /**
   * Checks every remaining setup step in order, stopping at the first one that fails
   * so the host sees what to fix. One click instead of one per step.
   */
  async verifySetupStep(): Promise<StepOutcome> {
    const needsSigning = () =>
      this.platform() === "ios" && this.guide.currentStep() === "wda-signed" && this.settingsStore.get().teamId === "";
    if (needsSigning()) throw new Error("Enter your Apple Team ID and a runner bundle id first.");
    if (this.setupBusy) throw new Error("A check is already running.");
    this.setupBusy = true;
    try {
      do {
        this.lastSetupOutcome = await this.guide.verifyCurrent();
        this.changed();
      } while (this.lastSetupOutcome.passed && !this.guide.isReady() && !needsSigning());
    } finally {
      this.setupBusy = false;
    }
    // The phone is ready, so Connectivity is next: check it now if a token is there.
    await this.autoCheckSharing();
    this.changed();
    return this.lastSetupOutcome;
  }

  private async signingInfo() {
    const s = this.settingsStore.get();
    if (!this.signingTeamsCache || Date.now() - this.signingTeamsCache.at > 60_000) {
      this.signingTeamsCache = { at: Date.now(), value: await detectSigningTeams(this.o.runner).catch(() => []) };
    }
    const teams = this.signingTeamsCache.value;
    // A runner already on the phone is reused: a new bundle id would add another copy.
    let installed: { bundleId: string; teamId: string } | null = null;
    if (!s.runnerBundleId && this.platform() === "ios") {
      if (!this.installedRunnersCache || Date.now() - this.installedRunnersCache.at > 60_000) {
        this.installedRunnersCache = { at: Date.now(), value: await this.ios.installedRunners().catch(() => []) };
      }
      installed = pickInstalledRunner(this.installedRunnersCache.value, teams.map((t) => t.teamId), s.teamId || null);
    }
    const team = s.teamId || installed?.teamId || teams[0]?.teamId || null;
    let user = "host";
    try {
      user = userInfo().username;
    } catch {
      // keep the default
    }
    return {
      teamId: s.teamId,
      bundleId: s.runnerBundleId,
      teams,
      suggestedBundleId: installed?.bundleId ?? suggestBundleId(user, team),
      suggestedTeamId: installed?.teamId ?? null,
      onPhone: installed !== null,
      bundleBase: suggestBundleId(user, null),
    };
  }

  /** Re-reads signing teams, e.g. after the Host signs in to Xcode. */
  async refreshSigningTeams(): Promise<void> {
    this.signingTeamsCache = null;
    this.installedRunnersCache = null;
    this.changed();
  }

  private async readScreenAwake() {
    if (this.screenAwakeCache && Date.now() - this.screenAwakeCache.at < 10_000) return this.screenAwakeCache.value;
    const value = await this.android.screenAwake().catch(() => null);
    this.screenAwakeCache = { at: Date.now(), value };
    return value;
  }

  /** Turns on Android's "Stay awake" setting. Runs only when the Host clicks it. */
  async keepScreenAwake(): Promise<void> {
    if (this.platform() !== "android") throw new Error("This setting is for Android phones.");
    const ok = await this.android.keepScreenAwake();
    this.screenAwakeCache = null;
    this.notice(ok ? "info" : "warning", ok ? "The phone's screen now stays on while it is plugged in." : "Could not change the setting. Turn on Developer options > Stay awake on the phone.");
  }

  /** Requirement 15.1: choose iPhone or Android. Setup starts over for the new platform. */
  async setPlatform(platform: PhonePlatform): Promise<void> {
    if (platform !== "ios" && platform !== "android") throw new Error("Choose iPhone or Android.");
    if (this.roomActive) throw new Error("End the room before switching phones.");
    if (platform === this.platform()) return;
    this.stopAndroidPoll();
    await this.platformSetup().stop();
    await this.settingsStore.update({ phonePlatform: platform });
    this.adapter.use(() => this.makeAdapter(platform));
    this.guide = this.makeGuide();
    this.lastSetupOutcome = null;
    this.scheduleAndroidPoll(0);
    this.changed();
  }

  /** iPhone input through SideTap or Argent. The screen and live view stay on SideTap. */
  async setIosControl(control: IosControl): Promise<void> {
    if (control !== "sidetap" && control !== "argent") throw new Error("Choose SideTap or Argent.");
    if (this.roomActive) throw new Error("End the room before changing how the iPhone is controlled.");
    if (control === this.settingsStore.get().iosControl) return;
    await this.settingsStore.update({ iosControl: control });
    // Same phone, same SideTap bridge ports: shut the old adapter down before the new one starts.
    if (this.platform() === "ios") await this.adapter.replace(() => this.makeAdapter("ios"));
    this.notice("info", control === "argent" ? "Taps, swipes, and typing now go through Argent (experimental). Switch back to SideTap if they misbehave." : "Taps, swipes, and typing now go through SideTap.");
  }

  // ---- sharing -------------------------------------------------------------------

  async selectProvider(id: SharingProviderId): Promise<void> {
    if (this.roomActive) throw new Error("End the room before changing how it is shared.");
    if (!OFFERED_SHARING.includes(id)) throw new Error("That sharing service is not available.");
    const warning = await this.sharing.select(id);
    if (warning) this.notice("warning", warning.message);
    this.lastCheck = null;
    this.stopSharingPoll();
    this.sharingAuto = null;
    await this.settingsStore.update({ selectedSharingProvider: id });
    this.changed();
    // A provider with nothing to set up (localhost.run) can be checked right away.
    await this.autoCheckSharing();
  }

  // ---- ngrok tokens ----
  /** Saved ngrok tokens in the order they were added. */
  private async savedNgrokTokens(): Promise<{ id: string; value: string }[]> {
    const out: { id: string; value: string }[] = [];
    for (const e of await this.credentials.list()) {
      if (e.kind !== "sharing-provider" || !NGROK_TOKEN_ID.test(e.providerId)) continue;
      const value = await this.credentials.get("sharing-provider", e.providerId);
      if (value) out.push({ id: e.providerId, value });
    }
    return out;
  }
  private async ngrokStatus(): Promise<{ installed: boolean; configToken: string | null }> {
    if (this.ngrokInfo && Date.now() - this.ngrokInfo.at < 30_000) return this.ngrokInfo;
    const installed = (await this.ngrok.check("installed").catch(() => ({ passed: false }))).passed;
    const configToken = installed ? await this.ngrok.configToken().catch(() => null) : null;
    if (configToken) this.redactor.addSecret(configToken);
    this.ngrokInfo = { at: Date.now(), installed, configToken };
    return this.ngrokInfo;
  }
  /** The id of the token in use: the chosen one, else the first saved one, else the ngrok config's. */
  private async activeNgrokTokenId(): Promise<string | null> {
    const chosen = this.settingsStore.get().ngrokTokenId;
    const saved = await this.savedNgrokTokens();
    if (chosen === "config") {
      if ((await this.ngrokStatus()).configToken) return "config";
    } else if (saved.some((t) => t.id === chosen)) {
      return chosen;
    }
    if (saved[0]) return saved[0].id;
    return (await this.ngrokStatus()).configToken ? "config" : null;
  }
  /** The token ngrok runs with. Null means ngrok uses the Host's own config. */
  private async activeNgrokToken(): Promise<string | null> {
    const id = await this.activeNgrokTokenId();
    if (!id || id === "config") return null;
    return (await this.savedNgrokTokens()).find((t) => t.id === id)?.value ?? null;
  }
  private async ngrokState(): Promise<HostState["sharing"]["ngrok"]> {
    const status = this.ngrokInfo ?? (await this.ngrokStatus().catch(() => null));
    const tokens: { id: string; label: string; source: "saved" | "config" }[] = (await this.savedNgrokTokens().catch(() => []))
      .map((t) => ({ id: t.id, label: `Token ending in ${t.value.slice(-4)}`, source: "saved" }));
    if (status?.configToken) tokens.push({ id: "config", label: `From your ngrok config · ending in ${status.configToken.slice(-4)}`, source: "config" });
    return { installed: status ? status.installed : null, tokens, activeTokenId: await this.activeNgrokTokenId().catch(() => null) };
  }
  private requireNoRoom(): void {
    if (this.roomActive) throw new Error("End the room before changing the ngrok token.");
  }
  /**
   * Saves a pasted ngrok token, makes it the one in use, and runs the checks with it.
   * A token that is already saved is just selected. Returns true once saved.
   */
  async saveProviderToken(id: SharingProviderId, token: string): Promise<boolean> {
    const value = token.trim();
    if (id !== "ngrok") throw new Error("Only ngrok uses a saved token.");
    if (!NGROK_TOKEN.test(value)) throw new Error("That does not look like an ngrok auth token.");
    this.requireNoRoom();
    const saved = await this.savedNgrokTokens();
    let tokenId = saved.find((t) => t.value === value)?.id;
    if (!tokenId) {
      if ((await this.ngrokStatus()).configToken === value) {
        tokenId = "config";
      } else {
        const used = new Set(saved.map((t) => t.id));
        tokenId = "ngrok";
        for (let n = 2; used.has(tokenId); n++) tokenId = `ngrok-${n}`;
        await this.credentials.set("sharing-provider", tokenId, value);
        this.redactor.addSecret(value);
      }
    }
    await this.useNgrokToken(tokenId);
    return true;
  }
  /** Chooses which ngrok token to use, then runs the checks with it. */
  async selectNgrokToken(tokenId: string): Promise<void> {
    this.requireNoRoom();
    const known = (await this.ngrokState()).tokens.some((t) => t.id === tokenId);
    if (typeof tokenId !== "string" || !known) throw new Error("That ngrok token is not saved.");
    await this.useNgrokToken(tokenId);
  }
  /** Deletes a saved ngrok token. If it was in use, the next one takes over and is checked. */
  async removeNgrokToken(tokenId: string): Promise<void> {
    this.requireNoRoom();
    if (typeof tokenId !== "string" || !NGROK_TOKEN_ID.test(tokenId)) throw new Error("That ngrok token is not saved.");
    const wasActive = (await this.activeNgrokTokenId()) === tokenId;
    await this.credentials.delete("sharing-provider", tokenId);
    if (this.settingsStore.get().ngrokTokenId === tokenId) await this.settingsStore.update({ ngrokTokenId: "" });
    if (wasActive) await this.ngrokTokenChanged();
    this.changed();
  }
  private async useNgrokToken(tokenId: string): Promise<void> {
    await this.settingsStore.update({ ngrokTokenId: tokenId });
    await this.ngrokTokenChanged();
  }
  /** Drops any tunnel opened with the old token, then checks again with the new one. */
  private async ngrokTokenChanged(): Promise<void> {
    await this.sharingChecking?.catch(() => undefined);
    const warning = await this.sharing.credentialChanged();
    if (warning) this.notice("warning", warning.message);
    this.lastCheck = null;
    if (this.sharingAuto?.needsToken) {
      // Automatic setup was waiting for this token: carry on right away.
      this.stopSharingPoll();
      void this.pollSharingOnce();
    } else {
      await this.autoCheckSharing();
    }
    this.changed();
  }
  /**
   * Starts the five checks when the phone step has passed and ngrok is installed and has
   * a token. Returns once they have started, not finished. A failure is shown as a toast.
   */
  private async autoCheckSharing(): Promise<void> {
    if (this.closed || this.roomActive || !this.guide.isReady()) return;
    const provider = this.sharing.path()?.provider;
    if ((provider !== "ngrok" && provider !== "localhost-run") || this.sharing.isReady() || this.sharingChecking) return;
    if (provider === "ngrok") {
      const status = await this.ngrokStatus().catch(() => null);
      if (!status?.installed || !(await this.activeNgrokTokenId())) return;
    }
    this.runSharingChecks().then(
      () => {
        if (this.sharing.isReady()) return;
        const g = this.lastCheck?.guidance[0];
        this.toast(g ? `${g.title}. ${g.correctiveAction}` : "The sharing checks did not pass.");
      },
      (e) => this.toast(e instanceof Error ? e.message : "The sharing checks could not run."),
    );
  }
  private toast(message: string): void {
    this.notice("warning", message);
    this.sharingToast = { at: Date.now(), message: this.redactor.redact(message) };
    this.changed();
  }
  async runSharingChecks(): Promise<void> {
    if (this.roomActive) throw new Error("The room is using this sharing path.");
    if (!this.sharingChecking) {
      this.sharingChecking = (async () => {
        try {
          this.lastCheck = await this.sharing.check();
        } finally {
          this.sharingChecking = null;
          this.changed();
        }
      })();
      this.changed();
    }
    return this.sharingChecking;
  }
  private async sharingRecheck() {
    if (!this.roomActive || Date.now() - this.lastSharingRecheck < 30_000) return null;
    this.lastSharingRecheck = Date.now();
    const r = await this.sharing.recheck();
    return { ready: r.ready, guidance: r.guidance };
  }

  // ---- room ----------------------------------------------------------------------

  async startRoom(): Promise<string> {
    if (this.roomActive) throw new Error("A room is already running.");
    if (!this.guide.isReady()) throw new Error("Finish phone setup first.");
    if (!this.sharing.isReady()) throw new Error("Run the sharing checks first.");
    const flags = this.holds.snapshot();
    if (flags.crash) throw new Error("Check the phone and press Resume first.");
    const publicUrl = this.sharing.startRoom();
    // The checks just passed for this path: a sharing failure from an earlier room is stale.
    this.holds.clearFailure("sharing-unreachable");
    const link = this.room.startRoom(publicUrl);
    if (!(await this.holds.acquire())) {
      await this.room.endRoom();
      throw new Error("Another tool is controlling the phone. Close it, then try again.");
    }
    this.roomActive = true;
    this.roomStartedAt = Date.now();
    this.activity = [];
    void this.startMirror();
    this.lastSharingRecheck = Date.now();
    this.recovery.start();
    await this.coordinator.refresh();
    this.changed();
    return link;
  }

  async endRoom(): Promise<void> {
    this.recovery.stop();
    await this.room.endRoom();
    await this.coordinator.idle();
    // Its tunnel closes with the room, so its sharing failure must not carry into the next one.
    this.holds.clearFailure("sharing-unreachable");
    await this.holds.release();
    this.roomActive = false;
    this.roomStartedAt = null;
    this.stopMirror();
    this.changed();
  }

  // ---- Host controls ---------------------------------------------------------------

  async stop(): Promise<void> {
    await this.holds.engageStop();
  }

  async clearStop(): Promise<void> {
    if (!(await this.holds.clearStop())) this.notice("warning", "Could not resume the room. Check the phone connection.");
  }

  async takeover(): Promise<{ ok: boolean; message?: string }> {
    const r = await this.holds.takeover();
    this.changed();
    return r.ok ? { ok: true } : { ok: false, message: r.message };
  }

  async releaseTakeover(): Promise<void> {
    if (!(await this.holds.releaseTakeover())) {
      this.notice("warning", "Could not give control back to the room. Another tool may be controlling the phone.");
      return;
    }
    await this.coordinator.refresh();
  }

  async resumeAfterCrash(): Promise<void> {
    await this.holds.resumeAfterCrash();
    this.notice("info", "Resumed. The room will take a fresh look at the screen before any action.");
  }

  async refreshScreen(): Promise<void> {
    await this.coordinator.refresh();
  }

  async restartRunner(): Promise<boolean> {
    const ok = await this.platformSetup().restartRunner();
    this.notice(ok ? "info" : "warning", ok ? "The phone control runner restarted." : "The runner did not restart. Run setup again.");
    return ok;
  }

  // ---- settings and AI ---------------------------------------------------------------

  async updateSettings(patch: Partial<DesktopSettings>): Promise<DesktopSettings> {
    // The ngrok token changes only through selectNgrokToken, which checks that no room is running.
    // iosControl changes only through setIosControl, which swaps the adapter.
    const { ngrokTokenId, iosControl, ...rest } = patch;
    void ngrokTokenId;
    void iosControl;
    const s = await this.settingsStore.update(rest);
    if (patch.admissionMode) this.admission.setMode(s.admissionMode);
    if (patch.turnDurationMs) this.admission.setTurnDuration(s.turnDurationMs);
    if (patch.historyDays !== undefined) await this.pruneHistory(true);
    this.room.rulesChanged();
    await this.applyAi();
    this.changed();
    return s;
  }

  async setAiKey(provider: AiProviderId, key: string): Promise<void> {
    if (provider !== "anthropic" && provider !== "openai") throw new Error("API keys are only for Anthropic or OpenAI. Connect subscriptions above.");
    const v = key.trim();
    if (v.length < 20 || v.length > 300 || /\s/.test(v)) throw new Error("That does not look like an API key.");
    await this.credentials.set("ai-provider", provider, v);
    this.redactor.addSecret(v);
    await this.applyAi();
    this.changed();
  }

  // "Connect your AI": sign in with a Claude or ChatGPT subscription through its CLI.
  async aiConnect(provider: unknown): Promise<void> {
    await this.aiConnections.start(provider);
  }
  aiSubmitCode(provider: unknown, code: unknown): void {
    this.aiConnections.submitCode(provider, code);
  }
  async aiReopen(): Promise<void> {
    await this.aiConnections.reopen();
  }
  async aiCancel(): Promise<void> {
    await this.aiConnections.cancel();
  }
  /** OpenCode Zen or OpenRouter API key, validated before it is saved. */
  aiSaveKey(provider: unknown, key: unknown): Promise<{ ok: boolean; message?: string }> {
    return this.aiConnections.saveKey(provider, key);
  }
  /** A model server on this Mac (Ollama, LM Studio, vLLM). */
  aiConnectLocal(url: unknown): Promise<{ ok: boolean; message?: string }> {
    return this.aiConnections.connectLocal(url);
  }
  /** "Check again" after installing a CLI: installs are looked up on every state read. */
  aiCheckAgain(): void {
    this.changed();
  }
  async aiDisconnect(provider: unknown): Promise<void> {
    await this.aiConnections.disconnect(provider);
    const s = this.settingsStore.get();
    if (s.aiProvider === provider) await this.settingsStore.update({ aiProvider: null, aiModel: "" });
    await this.applyAi();
    this.changed();
  }
  private async onSubscriptionConnected(provider: AiSubscriptionId, credential: string): Promise<void> {
    for (const v of credentialSecrets(provider, credential)) this.redactor.addSecret(v);
    // Use the account just connected, unless the Host already picked a working one.
    const s = this.settingsStore.get();
    if (!s.aiProvider || (isSubscription(s.aiProvider) && s.aiProvider !== provider) || !(await this.ai.isConfigured())) {
      await this.settingsStore.update({ aiProvider: provider, aiModel: s.aiProvider === provider ? s.aiModel : "" });
    }
    await this.applyAi();
    this.notice("info", `${SUBSCRIPTION_LABEL[provider].product} is connected. Allow "Ask the AI" in the room rules to let friends use it.`);
  }
  private async applyAi(): Promise<void> {
    const s = this.settingsStore.get();
    // Subscriptions may leave the model empty to use the CLI default; API keys need one.
    this.ai.configure(s.aiProvider && (s.aiModel || isSubscription(s.aiProvider)) ? { provider: s.aiProvider, model: s.aiModel } : null);
    this.coordinator.setPlanner(await this.ai.planner());
  }

  // ---- proof ---------------------------------------------------------------------

  /** Host view of proof history: always full, since it is the Host's own phone. */
  async proofHistory(limit = 50) {
    const n = Number.isInteger(limit) && limit > 0 && limit <= 500 ? limit : 50;
    const records = [...this.sessionProofs, ...(await this.proofs.list(n))].sort((a, b) => b.timestamp - a.timestamp).slice(0, n);
    return Promise.all(records.map((r) => projectProof(r, "full", null)));
  }

  /** What saved history takes on this Mac. */
  async historyUsage(): Promise<{ count: number; bytes: number }> {
    return this.proofs.usage();
  }

  /** Deletes all saved proof, and this session's unsaved proof too. */
  async clearHistory(): Promise<void> {
    await this.proofs.clear();
    this.sessionProofs = [];
    this.notice("info", "History deleted from this Mac.");
    this.changed();
  }

  /** The coordinator's proof sink: follows the Host's history settings. */
  private async saveProof(r: ProofRecord): Promise<void> {
    const s = this.settingsStore.get();
    const record = s.keepScreenshots ? r : { ...r, before: stripImage(r.before), after: stripImage(r.after) };
    if (!s.keepHistory) {
      this.sessionProofs = [record, ...this.sessionProofs].slice(0, 200);
      return;
    }
    await this.proofs.save(record);
    await this.pruneHistory(false);
  }

  /** Deletes saved proof past the retention window. Unforced runs happen at most once an hour. */
  private async pruneHistory(force: boolean): Promise<void> {
    const days = this.settingsStore.get().historyDays;
    if (!days || (!force && Date.now() - this.lastPrune < 3_600_000)) return;
    this.lastPrune = Date.now();
    await this.proofs.prune(Date.now() - days * 86_400_000).catch(() => 0);
  }

  /**
   * "Join room": opens someone's room link in the browser. Only links shaped like a
   * room link are opened: https anywhere, or http on this Mac.
   */
  async joinRoom(link: string): Promise<void> {
    const url = parseRoomLink(link);
    if (!url) throw new Error("That is not a room link. It looks like https://…/r/…");
    await this.o.openRoomUrl?.(url);
  }

  /** Removes stored secrets from text crossing to the UI. */
  redact(text: string): string {
    return this.redactor.redact(text);
  }

  // ---- events ----------------------------------------------------------------------

  private viewerName(id: string): string {
    return this.room.viewers().find((v) => v.id === id)?.name ?? "A friend";
  }

  /** Who is in the room, and the take-turns holder and time left. */
  private roomPeople(s: DesktopSettings): Pick<HostState["room"], "people" | "turn"> {
    const list = this.roomActive ? this.room.viewers() : [];
    const t = this.admission.turnState();
    const turns = s.admissionMode === "turn";
    const holder = turns ? t.holder : null;
    const next = turns ? (t.queue.find((id) => id !== holder) ?? null) : null;
    const people = list.map((v) => ({ id: v.id, name: v.name, turn: v.id === holder, next: v.id === next }));
    const turn =
      holder && t.turnStartedAt !== null
        ? {
            name: list.find((v) => v.id === holder)?.name ?? "A friend",
            durationMs: s.turnDurationMs,
            remainingMs: Math.max(0, t.turnStartedAt + s.turnDurationMs - Date.now()),
          }
        : null;
    return { people, turn };
  }

  /** Sends a chat message from the Host to the room. */
  async sendChat(text: unknown): Promise<void> {
    if (!this.roomActive) throw new Error("Start a room first.");
    if (typeof text !== "string" || !text.trim()) return;
    const r = this.room.hostChat(text.trim().slice(0, 300));
    if (!r.ok) throw new Error("error" in r ? String(r.error) : "Could not send that message.");
    this.changed();
  }

  /**
   * The newest frame of the live screen, for the Host's phone mirror. Never throws:
   * with no frame within a short wait it returns nulls.
   */
  async latestFrame(): Promise<{ dataUrl: string | null; capturedAt: number | null }> {
    const none = { dataUrl: null, capturedAt: null };
    try {
      if (this.roomActive && !this.mirror) await this.startMirror();
      let frame = this.mirror?.frame ?? null;
      if (!frame) {
        const src = await this.adapter.frames();
        if (!src.ok) return none;
        frame = await latestOf(src.value, 700);
      }
      if (!frame) return none;
      const mime = frame.mimeType ?? "image/jpeg";
      return { dataUrl: `data:${mime};base64,${Buffer.from(frame.data).toString("base64")}`, capturedAt: frame.timestamp };
    } catch {
      return none;
    }
  }

  private freshLookTimer: ReturnType<typeof setTimeout> | null = null;
  /** One fresh observation shortly after the room starts waiting for one; retried while it fails. */
  private scheduleFreshLook(delayMs = 800): void {
    if (this.freshLookTimer || this.closed || !this.roomActive) return;
    this.freshLookTimer = setTimeout(() => {
      this.freshLookTimer = null;
      if (this.closed || !this.roomActive) return;
      const f = this.holds.snapshot();
      if (!f.uncertain || f.stop || f.takeover || f.failure || f.crash) return;
      void this.coordinator.refresh().then(
        (obs) => {
          if (!obs) this.scheduleFreshLook(3000);
        },
        () => this.scheduleFreshLook(3000),
      );
    }, delayMs);
    this.freshLookTimer.unref?.();
  }

  private lookAgainTimer: ReturnType<typeof setTimeout> | null = null;
  /** One extra screen read ~1 s from now, when nothing holds the room. */
  private lookAgainSoon(): void {
    if (this.lookAgainTimer) clearTimeout(this.lookAgainTimer);
    this.lookAgainTimer = setTimeout(() => {
      this.lookAgainTimer = null;
      if (this.closed || !this.roomActive || this.holds.blockedReason()) return;
      void this.coordinator.refresh().catch(() => null);
    }, 1000);
    this.lookAgainTimer.unref?.();
  }

  private async startMirror(): Promise<void> {
    if (this.mirror) return;
    const src = await this.adapter.frames().catch(() => null);
    if (!src || !src.ok || this.mirror || !this.roomActive) return;
    const m: { unsubscribe: () => void; frame: AnyFrame | null } = { unsubscribe: () => {}, frame: null };
    this.mirror = m;
    m.unsubscribe = src.value.subscribe((f) => {
      if (!m.frame || f.timestamp >= m.frame.timestamp) m.frame = f;
    });
    this.watch.attach(src.value);
  }

  private stopMirror(): void {
    this.mirror?.unsubscribe();
    this.mirror = null;
    this.watch.detach();
  }

  private phoneApp: string | null = null;
  private onCoordinatorEvent(e: CoordinatorEvent): void {
    this.room.handleCoordinatorEvent(e);
    if (e.type === "observation" && e.app && e.app !== this.phoneApp) {
      this.phoneApp = e.app;
      this.changed();
    }
    if (e.type === "result") {
      const p = e.proof;
      // The AI is kept to one app; if one of its actions still ended elsewhere, say so. Its
      // next request is refused until the phone is back in that app.
      const aiApp = this.settingsStore.get().aiApp;
      if (aiApp && p.description.startsWith("Ask AI") && p.after) {
        const now = foregroundApp(p.after.uiSummary);
        if (now && now !== aiApp) this.room.postNotice(`The AI's action left ${aiApp} (now in ${now}). Bring the phone back to ${aiApp} before asking the AI again.`);
      }
      // A tap on a text field brings the keyboard up over ~0.3 s, often after the screen was
      // read. Look once more so friends' typing box turns on when the keyboard is there.
      if (p.description.startsWith("Tap") && p.after?.keyboardVisible === false) this.lookAgainSoon();
      const actor = e.viewerId === "host" ? "You" : this.viewerName(e.viewerId);
      this.activity = [
        {
          requestId: p.requestId,
          actor,
          description: p.description,
          result: p.result,
          elapsedMs: p.elapsedMs,
          at: p.timestamp,
          ...(p.timings ? { sentMs: p.timings.sentMs, readyMs: p.timings.settledMs ?? p.timings.sentMs, path: p.timings.path } : {}),
        },
        ...this.activity,
      ].slice(0, 50);
    }
    if (e.type === "uncertain") this.notice("warning", `An action's outcome is uncertain. ${e.message}`);
    if (e.type === "result") this.changed();
  }

  async shutdown(): Promise<void> {
    this.closed = true;
    this.coordinator.dispose();
    await this.aiConnections.close().catch(() => undefined);
    this.stopAndroidPoll();
    this.stopSharingPoll();
    // A check still starting the tunnel would leave it running after the stop below.
    await this.sharingChecking?.catch(() => undefined);
    if (this.roomActive) await this.endRoom().catch(() => undefined);
    // A path that passed its checks is already exposed even without a room: stop it too.
    if (this.sharing.path()) await this.sharing.endRoom().catch(() => undefined);
    await this.room.close();
    await this.ios.stop();
    await this.adapter.shutdown();
  }
}

/** Returns a normalized room link, or null when the text is not one. */
export function parseRoomLink(text: string): string | null {
  let u: URL;
  try {
    u = new URL(text.trim());
  } catch {
    return null;
  }
  const loopback = u.hostname === "127.0.0.1" || u.hostname === "localhost";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && loopback)) return null;
  if (u.username || u.password) return null;
  if (!/^\/r\/[A-Za-z0-9_-]{16,64}\/?$/.test(u.pathname)) return null;
  return `${u.origin}${u.pathname.replace(/\/$/, "")}`;
}

function stripImage<T extends { screenshot: Uint8Array } | null>(o: T): T {
  return o ? { ...o, screenshot: new Uint8Array() } : o;
}

/** Subscribes briefly and keeps the newest frame. Resolves null when none arrives in time. */
export function latestOf(source: { subscribe(fn: (f: AnyFrame) => void): () => void }, waitMs: number): Promise<AnyFrame | null> {
  return new Promise((resolve) => {
    let best: AnyFrame | null = null;
    let done = false;
    let unsub: (() => void) | null = null;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      unsub?.();
      resolve(best);
    };
    const timer = setTimeout(finish, waitMs);
    unsub = source.subscribe((f) => {
      if (!best || f.timestamp >= best.timestamp) best = f;
      // One frame is enough for a mirror; a short grace lets a newer one replace it.
      setTimeout(finish, 60);
    });
    if (done) unsub();
  });
}
