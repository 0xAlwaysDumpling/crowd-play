import type { HostState, useAppState } from "@/lib/bridge";
import type { Route } from "@/shell/routes";

/** What App.tsx hands every page. */
export interface PageProps {
  /** The latest `state()`, or null before the first one arrives. */
  readonly state: HostState | null;
  /** Calls an AppController method like app.js `call`: failures surface in the shell banner. */
  readonly call: ReturnType<typeof useAppState>["call"];
  readonly route: Route;
  readonly navigate: (route: Route) => void;
}
