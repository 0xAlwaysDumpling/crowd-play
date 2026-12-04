/**
 * Exposure plan builder (Requirement 4.7). Used for every provider: the plan holds
 * exactly the Room server port, never WDA, the raw stream, or anything else.
 */
import type { ExposedRoute, ExposurePlan } from "./models.js";

export interface ExposureInput {
  /** The Room web interface port. */
  readonly roomPort: number | null | undefined;
  /** Every other local port the Host runs, e.g. WDA 8100 and the raw stream 9100. */
  readonly otherLocalPorts: readonly number[];
}

export type ExposureResult =
  | { readonly ok: true; readonly plan: ExposurePlan }
  | { readonly ok: false; readonly reason: "no-room-port" | "invalid-room-port" | "room-port-collides" };

const isPort = (p: number) => Number.isInteger(p) && p >= 1 && p <= 65535;

export function buildExposurePlan(input: ExposureInput): ExposureResult {
  const { roomPort } = input;
  if (roomPort === null || roomPort === undefined) return { ok: false, reason: "no-room-port" };
  if (!isPort(roomPort)) return { ok: false, reason: "invalid-room-port" };
  // A Room on the same port as WDA or the stream would expose it; refuse instead.
  if (input.otherLocalPorts.includes(roomPort)) return { ok: false, reason: "room-port-collides" };
  return { ok: true, plan: { routes: [{ localPort: roomPort, path: "/" }] } };
}

function routeKey(r: ExposedRoute): string {
  return `${r.localPort}${r.path}`;
}

/** True when the provider reports exactly the planned routes and nothing more. */
export function routesMatchPlan(reported: readonly ExposedRoute[], plan: ExposurePlan): boolean {
  const want = new Set(plan.routes.map(routeKey));
  const got = new Set(reported.map(routeKey));
  return want.size === got.size && [...want].every((k) => got.has(k));
}
