/**
 * Sharing data models (design: Data Models). The SharingProvider interface itself is
 * defined in task 5.2; these are the shared shapes it and the Room use.
 */

export const SHARING_PROVIDER_IDS = ["tailscale-funnel", "cloudflare-tunnel", "ngrok", "localhost-run"] as const;
export type SharingProviderId = (typeof SHARING_PROVIDER_IDS)[number];

/** The five Reachability_Checks, in the order they run (Requirement 4.3). */
export const REACHABILITY_CHECKS = [
  "installed",
  "authenticated",
  "tunnel-active",
  "only-room-port-exposed",
  "reachable-from-outside",
] as const;
export type ReachabilityCheckName = (typeof REACHABILITY_CHECKS)[number];

export interface CheckResult {
  readonly check: ReachabilityCheckName;
  readonly provider: SharingProviderId;
  readonly passed: boolean;
  /** Set when the check failed. Must not contain credentials. */
  readonly failureDetail?: string;
  /** Epoch milliseconds. */
  readonly at: number;
}

export interface ExposedRoute {
  /** Local port being exposed. */
  readonly localPort: number;
  /** Public path prefix, normally "/". */
  readonly path: string;
}

/** What may be exposed. Built only by the exposure plan builder: exactly the Room server port. */
export interface ExposurePlan {
  readonly routes: readonly ExposedRoute[];
}

export type SharingPathState = "unconfigured" | "checking" | "ready" | "active" | "failed" | "stopped";

export interface SharingPath {
  readonly provider: SharingProviderId;
  readonly state: SharingPathState;
  readonly exposurePlan: ExposurePlan | null;
  /** Public HTTPS origin issued by the provider while active. */
  readonly publicUrlBase: string | null;
  readonly latestChecks: readonly CheckResult[];
}
