/**
 * Shared Reachability_Check runner (Requirements 4.3 to 4.6, 4.13). The same five
 * checks run for every provider, in order, and the path is ready only if all pass.
 */
import { routesMatchPlan } from "./exposure.js";
import {
  type CheckResult,
  type ExposurePlan,
  REACHABILITY_CHECKS,
  type ReachabilityCheckName,
  type SharingProviderId,
} from "./models.js";
import type { ProviderStatus, SharingProvider } from "./provider.js";

/** Path the Room server answers with the current reachability token. */
export const REACHABILITY_PATH = "/.well-known/phone-harness-reachability";

/**
 * Fetches the public URL through the provider's public edge, as an outside Viewer
 * would, and reports whether the Room answered with the expected token.
 */
export interface ReachabilityProbe {
  probe(publicUrlBase: string, expectedToken: string): Promise<{ reachable: boolean; detail?: string }>;
}

export const CHECK_LABELS: Readonly<Record<ReachabilityCheckName, string>> = {
  installed: "Installed",
  authenticated: "Signed in",
  "tunnel-active": "Tunnel active",
  "only-room-port-exposed": "Only the Room is exposed",
  "reachable-from-outside": "Reachable from outside your network",
};

export interface SharingGuidance {
  readonly provider: SharingProviderId;
  readonly failed: ReachabilityCheckName;
  readonly title: string;
  readonly correctiveAction: string;
}

/** Requirement 4.4 and 11.4: guidance names the failed check and the provider. */
export function sharingGuidance(provider: SharingProvider, result: CheckResult): SharingGuidance {
  const action = provider.correctiveAction(result.check, result.failureDetail);
  return {
    provider: provider.id,
    failed: result.check,
    title: `${provider.displayName}: "${CHECK_LABELS[result.check]}" check failed`,
    correctiveAction: action.trim() ? action : "Open the sharing settings and run the checks again.",
  };
}

export interface CheckRunInput {
  readonly provider: SharingProvider;
  readonly plan: ExposurePlan;
  readonly probe: ReachabilityProbe;
  readonly expectedToken: string;
  readonly now: () => number;
}

export interface CheckRun {
  /** One result per check, in REACHABILITY_CHECKS order. */
  readonly results: readonly CheckResult[];
  readonly ready: boolean;
}

export function isReady(results: readonly CheckResult[]): boolean {
  return REACHABILITY_CHECKS.every((name) => results.some((r) => r.check === name && r.passed));
}

export async function runReachabilityChecks(input: CheckRunInput): Promise<CheckRun> {
  const { provider, plan, probe, expectedToken, now } = input;
  const results: CheckResult[] = [];
  const record = (check: ReachabilityCheckName, passed: boolean, failureDetail?: string) => {
    const r: CheckResult =
      passed || failureDetail === undefined
        ? { check, provider: provider.id, passed, at: now() }
        : { check, provider: provider.id, passed, failureDetail, at: now() };
    results.push(r);
    return passed;
  };
  const blocked = (check: ReachabilityCheckName, because: ReachabilityCheckName) =>
    record(check, false, `Not checked because "${CHECK_LABELS[because]}" failed`);

  const safe = async <T>(fn: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await fn();
    } catch {
      return fallback;
    }
  };

  const installed = await safe(() => provider.check("installed"), { passed: false, detail: "check failed" });
  if (!record("installed", installed.passed, installed.detail)) {
    for (const c of REACHABILITY_CHECKS.slice(1)) blocked(c, "installed");
    return { results, ready: false };
  }
  const auth = await safe(() => provider.check("authenticated"), { passed: false, detail: "check failed" });
  if (!record("authenticated", auth.passed, auth.detail)) {
    for (const c of REACHABILITY_CHECKS.slice(2)) blocked(c, "authenticated");
    return { results, ready: false };
  }

  const status = await safe(() => provider.status(), { ok: false as const, error: { code: "status-unavailable" as const } });
  const st: ProviderStatus | null = status.ok ? status.value : null;
  if (!record("tunnel-active", !!st?.active, st ? (st.active ? undefined : "The tunnel is not running") : "Status unavailable")) {
    for (const c of REACHABILITY_CHECKS.slice(3)) blocked(c, "tunnel-active");
    return { results, ready: false };
  }
  const active = st as ProviderStatus;
  const onlyRoom = routesMatchPlan(active.exposedRoutes, plan);
  record(
    "only-room-port-exposed",
    onlyRoom,
    onlyRoom ? undefined : `Exposed: ${active.exposedRoutes.map((r) => `${r.localPort}${r.path}`).join(", ") || "nothing"}`,
  );
  if (!onlyRoom) {
    // Never probe from outside while something other than the Room is exposed.
    blocked("reachable-from-outside", "only-room-port-exposed");
    return { results, ready: false };
  }
  if (!active.publicUrlBase) {
    record("reachable-from-outside", false, "The provider did not report a public address");
    return { results, ready: false };
  }
  const base = active.publicUrlBase;
  const reach = await safe(() => probe.probe(base, expectedToken), { reachable: false, detail: "probe failed" });
  record("reachable-from-outside", reach.reachable, reach.detail);
  return { results, ready: isReady(results) };
}
