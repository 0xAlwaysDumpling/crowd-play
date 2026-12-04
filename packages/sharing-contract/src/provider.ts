/**
 * SharingProvider interface (provider-neutral). Tailscale Funnel, Cloudflare Tunnel,
 * and ngrok implement it in @phone-harness/sharing. The Room server and Coordinator
 * see only this interface.
 */
import type { ExposedRoute, ExposurePlan, ReachabilityCheckName, SharingProviderId } from "./models.js";

export const PROVIDER_ERROR_CODES = [
  "not-installed",
  "not-authenticated",
  "start-failed",
  "stop-failed",
  "status-unavailable",
  "unknown",
] as const;
export type ProviderErrorCode = (typeof PROVIDER_ERROR_CODES)[number];

export interface ProviderError {
  readonly code: ProviderErrorCode;
  /** Must not contain credentials or unfiltered CLI output. */
  readonly detail?: string;
}

export type ProviderResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: ProviderError };

export const providerOk = <T>(value: T): ProviderResult<T> => ({ ok: true, value });
export const providerFail = <T = never>(code: ProviderErrorCode, detail?: string): ProviderResult<T> => ({
  ok: false,
  error: detail === undefined ? { code } : { code, detail },
});

export interface CheckOutcome {
  readonly passed: boolean;
  readonly detail?: string;
}

/** A provider-specific setup step shown to the Host (Requirement 4.2). */
export interface ProviderSetupStep {
  readonly id: string;
  readonly title: string;
  readonly instructions: string;
  /** Optional link to the provider's own page for this step. */
  readonly helpUrl?: string;
  verify(): Promise<CheckOutcome>;
}

export interface ProviderStatus {
  readonly active: boolean;
  /** Routes the provider reports as exposed. Compared against the exposure plan. */
  readonly exposedRoutes: readonly ExposedRoute[];
  readonly publicUrlBase: string | null;
}

/** The checks a provider answers itself. The other three are provider-neutral. */
export type ProviderCheckName = "installed" | "authenticated";

/** What automatic setup may do on the Host's behalf. */
export interface AutoSetupContext {
  /** Opens an https URL in the Host's browser (sign-in or consent pages). */
  openUrl(url: string): Promise<void>;
  /** Short progress message for the Host. */
  progress(message: string): void;
}

export type AutoSetupResult =
  /** Every setup step now passes. */
  | { readonly status: "done" }
  /** The Host must finish something (sign in, approve, paste a token); poll setupSteps until they pass. */
  | { readonly status: "waiting"; readonly message: string; readonly needsToken?: boolean }
  | { readonly status: "failed"; readonly message: string };

export interface SharingProvider {
  readonly id: SharingProviderId;
  readonly displayName: string;
  setupSteps(): readonly ProviderSetupStep[];
  check(name: ProviderCheckName): Promise<CheckOutcome>;
  /** Exposes exactly the routes in the plan and returns the public HTTPS origin. */
  start(plan: ExposurePlan): Promise<ProviderResult<{ readonly publicUrlBase: string }>>;
  /** Removes the exposure. Safe to call when already stopped. */
  stop(): Promise<ProviderResult<void>>;
  status(): Promise<ProviderResult<ProviderStatus>>;
  /**
   * Installs and configures what it can by itself, opening the provider's own pages
   * for the parts only the Host can do. Never stores or prints credentials.
   */
  autoSetup?(ctx: AutoSetupContext): Promise<AutoSetupResult>;
  /** Provider-specific corrective action for a failed Reachability_Check. */
  correctiveAction(check: ReachabilityCheckName, detail?: string): string;
}
