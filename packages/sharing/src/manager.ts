/**
 * Sharing_Path manager (Requirements 4.1 to 4.9, 4.12, 4.13). Owns which provider is
 * selected, its exposure lifecycle, and the readiness decision. It reaches providers
 * only through the SharingProvider interface.
 *
 * The "tunnel active", "only the Room port exposed", and "reachable from outside"
 * checks need a running tunnel, so checking a path starts it with the Room-only
 * exposure plan. If the checks fail, the exposure is stopped again.
 */
import { randomBytes } from "node:crypto";
import {
  type AutoSetupContext,
  type AutoSetupResult,
  type CheckResult,
  type ExposurePlan,
  type ProviderSetupStep,
  type ReachabilityProbe,
  SHARING_PROVIDER_IDS,
  type SharingGuidance,
  type SharingPath,
  type SharingPathState,
  type SharingProvider,
  type SharingProviderId,
  buildExposurePlan,
  runReachabilityChecks,
  sharingGuidance,
} from "@phone-harness/sharing-contract";

/** Shown in the UI but not offered as validated Sharing_Paths (Requirement 4.12). */
export const NOT_VALIDATED_SHARING_OPTIONS = [
  { id: "local-access", label: "Local network access", note: "Not validated in Phase 1" },
  { id: "group-chat", label: "Group chat", note: "Not validated in Phase 1" },
] as const;

export interface SharingPathManagerOptions {
  readonly providers: Readonly<Record<SharingProviderId, SharingProvider>>;
  readonly probe: ReachabilityProbe;
  readonly roomPort: number;
  /** WDA, the raw stream, the local viewer: everything that must never be exposed. */
  readonly otherLocalPorts: readonly number[];
  readonly now?: () => number;
  readonly newToken?: () => string;
  /** Called when the previous exposure ended, so the Room can invalidate its link. */
  readonly onExposureEnded?: (provider: SharingProviderId, reason: "room-ended" | "switched" | "checks-failed") => void;
}

export interface CheckReport {
  readonly provider: SharingProviderId;
  readonly results: readonly CheckResult[];
  readonly ready: boolean;
  readonly guidance: readonly SharingGuidance[];
}

/** A stop that failed: the exposure may still be up, and the Host must be told. */
export interface StopWarning {
  readonly provider: SharingProviderId;
  readonly message: string;
}

export class SharingPathManager {
  private selected: SharingProviderId | null = null;
  private state: SharingPathState = "unconfigured";
  private latest: readonly CheckResult[] = [];
  private publicUrl: string | null = null;
  private exposed = false;
  private token: string;
  private readonly plan: ExposurePlan;
  private readonly now: () => number;
  private readonly newToken: () => string;

  constructor(private readonly o: SharingPathManagerOptions) {
    const ids = Object.keys(o.providers).sort();
    if (ids.join() !== [...SHARING_PROVIDER_IDS].sort().join()) {
      throw new Error("exactly the three Phase 1 sharing providers must be configured");
    }
    const built = buildExposurePlan({ roomPort: o.roomPort, otherLocalPorts: o.otherLocalPorts });
    if (!built.ok) throw new Error(`invalid exposure: ${built.reason}`);
    this.plan = built.plan;
    this.now = o.now ?? Date.now;
    this.newToken = o.newToken ?? (() => randomBytes(24).toString("base64url"));
    this.token = this.newToken();
  }

  /** The three validated Sharing_Paths, in display order (Requirement 4.1). */
  offeredProviders(): readonly { id: SharingProviderId; displayName: string }[] {
    return SHARING_PROVIDER_IDS.map((id) => ({ id, displayName: this.o.providers[id].displayName }));
  }

  exposurePlan(): ExposurePlan {
    return this.plan;
  }

  /** The Room server answers REACHABILITY_PATH with this value. */
  reachabilityToken(): string {
    return this.token;
  }

  path(): SharingPath | null {
    if (!this.selected) return null;
    return {
      provider: this.selected,
      state: this.state,
      exposurePlan: this.plan,
      publicUrlBase: this.publicUrl,
      latestChecks: this.latest,
    };
  }

  isReady(): boolean {
    return this.state === "ready" || this.state === "active";
  }

  /** Choose a provider. Changing an exposed provider goes through switchTo. */
  async select(id: SharingProviderId): Promise<StopWarning | null> {
    if (this.selected === id) return null;
    if (this.selected && this.exposed) return this.switchTo(id);
    this.selected = id;
    this.reset("unconfigured");
    return null;
  }

  setupSteps(): readonly ProviderSetupStep[] {
    return this.selected ? this.o.providers[this.selected].setupSteps() : [];
  }

  /** Runs the selected provider's automatic setup. */
  async autoSetup(ctx: AutoSetupContext): Promise<AutoSetupResult> {
    const provider = this.o.providers[this.requireSelected()];
    if (!provider.autoSetup) return { status: "failed", message: `${provider.displayName} cannot be set up automatically.` };
    try {
      return await provider.autoSetup(ctx);
    } catch {
      return { status: "failed", message: `${provider.displayName} setup did not finish. Try again.` };
    }
  }

  /** True when every provider setup step passes right now. */
  async setupComplete(): Promise<boolean> {
    for (const step of this.setupSteps()) {
      const r = await step.verify().catch(() => ({ passed: false }));
      if (!r.passed) return false;
    }
    return this.setupSteps().length > 0;
  }

  /**
   * Runs the five Reachability_Checks (Requirements 4.3 to 4.6). The path is marked
   * ready only when all five pass; otherwise any exposure started for the check is stopped.
   */
  async check(): Promise<CheckReport> {
    const id = this.requireSelected();
    const provider = this.o.providers[id];
    if (this.state === "active") throw new Error("a Room is using this path; use recheck()");
    this.state = "checking";
    this.token = this.newToken();
    const installed = await safeCheck(provider, "installed");
    const authed = installed && (await safeCheck(provider, "authenticated"));
    let startError: { code: string; detail?: string } | null = null;
    if (installed && authed && !this.exposed) {
      const started = await provider.start(this.plan).catch(() => null);
      if (started?.ok) {
        this.exposed = true;
        this.publicUrl = started.value.publicUrlBase;
      } else {
        startError = started ? started.error : { code: "start-failed" };
      }
    }
    const run = await runReachabilityChecks({
      provider,
      plan: this.plan,
      probe: this.o.probe,
      expectedToken: this.token,
      now: this.now,
    });
    // A rejected credential only shows up when the tunnel starts: report it on the
    // "authenticated" check, and say why the tunnel did not start.
    const results = startError ? explainStartError(run.results, startError) : run.results;
    if (startError) (run as { results: readonly CheckResult[] }).results = results;
    this.latest = results;
    if (run.ready) {
      this.state = "ready";
    } else {
      if (this.exposed) {
        await provider.stop().catch(() => null);
        this.exposed = false;
        this.o.onExposureEnded?.(id, "checks-failed");
      }
      this.state = "failed";
      this.publicUrl = null;
    }
    return {
      provider: id,
      results: run.results,
      ready: run.ready,
      guidance: run.results.filter((r) => !r.passed).map((r) => sharingGuidance(provider, r)),
    };
  }

  /** Re-runs the checks on the Active_Sharing_Path without restarting it (Recovery manager). */
  async recheck(): Promise<CheckReport> {
    const id = this.requireSelected();
    const provider = this.o.providers[id];
    const run = await runReachabilityChecks({
      provider,
      plan: this.plan,
      probe: this.o.probe,
      expectedToken: this.token,
      now: this.now,
    });
    this.latest = run.results;
    return {
      provider: id,
      results: run.results,
      ready: run.ready,
      guidance: run.results.filter((r) => !r.passed).map((r) => sharingGuidance(provider, r)),
    };
  }

  /** Requires a ready path; returns the public origin for the Room_Link. */
  startRoom(): string {
    if (!this.selected || this.state !== "ready" || !this.exposed || !this.publicUrl) {
      throw new Error("the sharing path is not ready; run the checks first");
    }
    this.state = "active";
    return this.publicUrl;
  }

  /** Stops exposure when the Room ends (Requirement 4.8). */
  async endRoom(): Promise<StopWarning | null> {
    if (!this.selected) return null;
    return this.stopExposure("room-ended");
  }

  /**
   * Requirement 4.9: stop the previous exposure and invalidate the previous link
   * before the new provider is set up. The new path must pass check() before a new
   * Room_Link can be issued.
   */
  async switchTo(id: SharingProviderId): Promise<StopWarning | null> {
    const warning = this.selected ? await this.stopExposure("switched") : null;
    this.selected = id;
    this.reset("unconfigured");
    return warning;
  }

  /**
   * The selected provider's credential changed (e.g. another ngrok token was chosen).
   * Stops any exposure started with the old one and clears the checks, so the next
   * check() starts fresh. Not allowed while a Room is using the path.
   */
  async credentialChanged(): Promise<StopWarning | null> {
    if (!this.selected) return null;
    if (this.state === "active") throw new Error("a Room is using this path");
    const warning = this.exposed ? await this.stopExposure("switched") : null;
    this.reset("unconfigured");
    return warning;
  }
  private async stopExposure(reason: "room-ended" | "switched"): Promise<StopWarning | null> {
    const id = this.requireSelected();
    const provider = this.o.providers[id];
    const wasExposed = this.exposed;
    let warning: StopWarning | null = null;
    if (wasExposed) {
      const r = await provider.stop().catch(() => null);
      if (!r?.ok) {
        warning = {
          provider: id,
          message: `${provider.displayName} did not confirm the Room stopped being shared. The old link no longer works, but check ${provider.displayName} and stop it there if it is still running.`,
        };
      }
    }
    this.exposed = false;
    this.publicUrl = null;
    this.state = "stopped";
    // The link is invalidated even when stop failed (design: Error Handling).
    this.o.onExposureEnded?.(id, reason);
    this.token = this.newToken();
    return warning;
  }

  private reset(state: SharingPathState): void {
    this.state = state;
    this.latest = [];
    this.publicUrl = null;
  }

  private requireSelected(): SharingProviderId {
    if (!this.selected) throw new Error("no sharing provider selected");
    return this.selected;
  }
}

function explainStartError(results: readonly CheckResult[], err: { code: string; detail?: string }): CheckResult[] {
  return results.map((r) => {
    if (err.code === "not-authenticated" && r.check === "authenticated") {
      return { ...r, passed: false, failureDetail: err.detail ?? "The provider rejected the saved sign-in or token" };
    }
    if (r.check === "tunnel-active" && !r.passed) {
      return { ...r, failureDetail: err.code === "not-authenticated" ? "Not started because the sign-in or token was rejected" : err.detail ?? r.failureDetail };
    }
    return r;
  });
}

async function safeCheck(p: SharingProvider, name: "installed" | "authenticated"): Promise<boolean> {
  try {
    return (await p.check(name)).passed;
  } catch {
    return false;
  }
}
