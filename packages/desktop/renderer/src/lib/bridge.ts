// Typed wrapper over the preload bridge (window.phoneHarness, see src/main/preload.ts).
// The window can only call the allow-listed AppController methods in main.ts; this file
// gives those calls their AppController argument and result types. Imports from the
// main process are type-only, so nothing from Node ends up in the renderer bundle.
import { useCallback, useSyncExternalStore } from "react";
import type { AppController, HostState, LatestFrame } from "../../../src/app/controller";

export type { HostState, LatestFrame };
/** One Room_Chat entry as the Host's Room screen receives it (Requirement 16.8). */
export type RoomChatEntry = HostState["room"]["chat"][number];

/** The methods main.ts lets the window call over "ph:invoke" (its METHODS allow-list). */
export const HOST_METHODS = [
  "state",
  "setSigningInfo",
  "joinRoom",
  "refreshSigningTeams",
  "setPlatform",
  "keepScreenAwake",
  "verifySetupStep",
  "selectProvider",
  "saveProviderToken",
  "selectNgrokToken",
  "removeNgrokToken",
  "runSharingChecks",
  "autoSetupSharing",
  "startRoom",
  "endRoom",
  "stop",
  "clearStop",
  "takeover",
  "releaseTakeover",
  "resumeAfterCrash",
  "refreshScreen",
  "restartRunner",
  "updateSettings",
  "setAiKey",
  "aiConnect",
  "aiSubmitCode",
  "aiReopen",
  "aiCancel",
  "aiDisconnect",
  "aiSaveKey",
  "aiConnectLocal",
  "aiCheckAgain",
  "proofHistory",
  "historyUsage",
  "clearHistory",
] as const satisfies readonly (keyof AppController)[];

export type HostMethod = (typeof HOST_METHODS)[number];
export type HostArgs<M extends HostMethod> = Parameters<AppController[M]>;
export type HostResult<M extends HostMethod> = Awaited<ReturnType<AppController[M]>>;

/** The empty `latestFrame` result (the controller's NO_LATEST_FRAME, kept here so the bundle has no main-process code). */
export const NO_FRAME: LatestFrame = Object.freeze({ dataUrl: null, capturedAt: null });

/** What preload.ts exposes on window.phoneHarness. */
export interface PhoneHarnessApi {
  invoke(method: string, ...args: unknown[]): Promise<unknown>;
  onChanged(fn: () => void): () => void;
  latestFrame(): Promise<LatestFrame>;
}

declare global {
  interface Window {
    readonly phoneHarness: PhoneHarnessApi;
  }
}

export interface Bridge {
  invoke<M extends HostMethod>(method: M, ...args: HostArgs<M>): Promise<HostResult<M>>;
  /** Calls `fn` whenever the main process reports a state change. Returns an unsubscribe function. */
  onChanged(fn: () => void): () => void;
  /** The newest phone frame (over "ph:latestFrame"); resolves NO_FRAME when none is available. */
  latestFrame(): Promise<LatestFrame>;
}

export function createBridge(api: PhoneHarnessApi): Bridge {
  return {
    invoke: (method, ...args) => api.invoke(method, ...args) as Promise<never>,
    onChanged: (fn) => api.onChanged(fn),
    latestFrame: () => api.latestFrame(),
  };
}

/** Strips Electron's "Error invoking remote method" prefix, as app.js's showError does. */
export function errorMessage(e: unknown): string {
  if (e instanceof Error && e.message) return e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
  return String(e);
}

export interface AppStateSnapshot {
  /** The latest `state()` result, or null before the first one arrives. */
  readonly state: HostState | null;
  /** The latest failure message from a refresh or a call, until dismissed. */
  readonly error: string | null;
}

export interface AppStateStore {
  subscribe(listener: () => void): () => void;
  getSnapshot(): AppStateSnapshot;
  /** Re-reads `state()`. Out-of-order responses are dropped so the newest read wins. */
  refresh(): Promise<void>;
  /** Invokes a method, records a failure as `error` and resolves undefined, then refreshes (like app.js `call`). */
  call<M extends HostMethod>(method: M, ...args: HostArgs<M>): Promise<HostResult<M> | undefined>;
  dismissError(): void;
}

/**
 * Mirrors how app.js keeps its `state`: read `state()` on start, and again on every
 * `onChanged` notification and after every call. The bridge subscription is held only
 * while something is subscribed to the store.
 */
export function createAppStateStore(bridge: Bridge): AppStateStore {
  let snapshot: AppStateSnapshot = { state: null, error: null };
  const listeners = new Set<() => void>();
  let unsubscribeBridge: (() => void) | null = null;
  let seq = 0;
  const set = (next: AppStateSnapshot) => {
    snapshot = next;
    for (const l of [...listeners]) l();
  };
  const refresh = async () => {
    const mine = ++seq;
    try {
      const state = await bridge.invoke("state");
      if (mine === seq) set({ ...snapshot, state });
    } catch (e) {
      if (mine === seq) set({ ...snapshot, error: errorMessage(e) });
    }
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      if (!unsubscribeBridge) {
        unsubscribeBridge = bridge.onChanged(() => void refresh());
        void refresh();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && unsubscribeBridge) {
          unsubscribeBridge();
          unsubscribeBridge = null;
        }
      };
    },
    getSnapshot: () => snapshot,
    refresh,
    async call<M extends HostMethod>(method: M, ...args: HostArgs<M>): Promise<HostResult<M> | undefined> {
      try {
        const result: HostResult<M> = await bridge.invoke(method, ...args);
        return result;
      } catch (e) {
        set({ ...snapshot, error: errorMessage(e) });
        return undefined;
      } finally {
        await refresh();
      }
    },
    dismissError() {
      if (snapshot.error !== null) set({ ...snapshot, error: null });
    },
  };
}

let defaultBridge: Bridge | null = null;
let defaultStore: AppStateStore | null = null;

/** The bridge over window.phoneHarness, created on first use. */
export function bridge(): Bridge {
  return (defaultBridge ??= createBridge(window.phoneHarness));
}

function appStateStore(): AppStateStore {
  return (defaultStore ??= createAppStateStore(bridge()));
}

/** Re-reads `state()` into the shared store, for code that calls `bridge().invoke` itself. */
export function refreshAppState(): Promise<void> {
  return appStateStore().refresh();
}

/** The Host state for React components, kept current like app.js's `refresh()`. */
export function useAppState(store: AppStateStore = appStateStore()) {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const call = useCallback(<M extends HostMethod>(method: M, ...args: HostArgs<M>) => store.call(method, ...args), [store]);
  return { ...snapshot, call, refresh: store.refresh, dismissError: store.dismissError };
}
