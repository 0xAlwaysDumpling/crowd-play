/** Configurable in-memory SharingProvider and probe for tests. */
import type { ExposedRoute, ExposurePlan, ReachabilityCheckName, SharingProviderId } from "./models.js";
import type { ReachabilityProbe } from "./checks.js";
import {
  type CheckOutcome,
  type ProviderCheckName,
  type ProviderResult,
  type ProviderSetupStep,
  type ProviderStatus,
  type SharingProvider,
  providerFail,
  providerOk,
} from "./provider.js";

export interface FakeProviderOptions {
  readonly id?: SharingProviderId;
  readonly installed?: boolean;
  readonly authenticated?: boolean;
  readonly startFails?: boolean;
  readonly stopFails?: boolean;
  /** Extra routes the provider exposes beyond the plan, to simulate a misconfiguration. */
  readonly extraRoutes?: readonly ExposedRoute[];
  readonly publicUrlBase?: string;
}

export class FakeSharingProvider implements SharingProvider {
  readonly id: SharingProviderId;
  readonly displayName: string;
  installed: boolean;
  authenticated: boolean;
  startFails: boolean;
  stopFails: boolean;
  extraRoutes: readonly ExposedRoute[];
  private active: ExposurePlan | null = null;
  readonly publicUrlBase: string;
  readonly calls: string[] = [];

  constructor(o: FakeProviderOptions = {}) {
    this.id = o.id ?? "ngrok";
    this.displayName = `Fake ${this.id}`;
    this.installed = o.installed ?? true;
    this.authenticated = o.authenticated ?? true;
    this.startFails = o.startFails ?? false;
    this.stopFails = o.stopFails ?? false;
    this.extraRoutes = o.extraRoutes ?? [];
    this.publicUrlBase = o.publicUrlBase ?? `https://${this.id}.example.test`;
  }

  get isActive(): boolean {
    return this.active !== null;
  }

  setupSteps(): readonly ProviderSetupStep[] {
    return [
      { id: "install", title: "Install", instructions: "Install the fake client.", verify: async () => ({ passed: this.installed }) },
      { id: "sign-in", title: "Sign in", instructions: "Sign in.", verify: async () => ({ passed: this.authenticated }) },
    ];
  }

  async check(name: ProviderCheckName): Promise<CheckOutcome> {
    this.calls.push(`check:${name}`);
    return { passed: name === "installed" ? this.installed : this.authenticated };
  }

  async start(plan: ExposurePlan): Promise<ProviderResult<{ readonly publicUrlBase: string }>> {
    this.calls.push("start");
    if (!this.installed) return providerFail("not-installed");
    if (!this.authenticated) return providerFail("not-authenticated");
    if (this.startFails) return providerFail("start-failed");
    this.active = plan;
    return providerOk({ publicUrlBase: this.publicUrlBase });
  }

  async stop(): Promise<ProviderResult<void>> {
    this.calls.push("stop");
    if (this.stopFails) return providerFail("stop-failed");
    this.active = null;
    return providerOk(undefined);
  }

  async status(): Promise<ProviderResult<ProviderStatus>> {
    return providerOk({
      active: this.active !== null,
      exposedRoutes: this.active ? [...this.active.routes, ...this.extraRoutes] : [],
      publicUrlBase: this.active ? this.publicUrlBase : null,
    });
  }

  correctiveAction(check: ReachabilityCheckName): string {
    return `Fix ${check} for ${this.displayName}.`;
  }
}

export class FakeReachabilityProbe implements ReachabilityProbe {
  reachable = true;
  readonly probed: string[] = [];
  async probe(publicUrlBase: string): Promise<{ reachable: boolean; detail?: string }> {
    this.probed.push(publicUrlBase);
    return this.reachable ? { reachable: true } : { reachable: false, detail: "no answer from outside" };
  }
}
