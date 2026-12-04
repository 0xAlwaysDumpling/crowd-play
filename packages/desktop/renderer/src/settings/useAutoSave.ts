// Save-on-change for the Settings_Page (Req 11.4, 11.6). A change shows at once, is sent to
// `updateSettings` straight away, and the Host state is re-read afterwards. If the save fails,
// the setting shows the error next to it and falls back to the last saved value, which is
// whatever `state().settings` reports after the re-read.
//
// The bookkeeping is pure (beginSave / endSave / shownValue / runSave) so it can be tested
// without rendering; the hook only holds the state.
import { useState } from "react";
import { bridge, errorMessage, type HostState, useAppState } from "@/lib/bridge";

export type SavedSettings = HostState["settings"];
export type SettingKey = keyof SavedSettings;

export interface AutoSaveState {
  /** Values sent to `updateSettings` and not yet confirmed by a re-read of the Host state. */
  readonly pending: Partial<SavedSettings>;
  /** The last failure per setting, shown next to that setting until it saves again. */
  readonly errors: Partial<Record<SettingKey, string>>;
  /**
   * The token of the newest save started per setting. Kept after it ends so an older save that
   * finishes late (after the newer one) is still recognised as stale and ignored.
   */
  readonly latest: Partial<Record<SettingKey, symbol>>;
}

export const NO_SAVES: AutoSaveState = Object.freeze({ pending: {}, errors: {}, latest: {} });

function omit<T extends object>(obj: T, key: PropertyKey): T {
  const copy = { ...obj };
  delete copy[key as keyof T];
  return copy;
}

/**
 * A change was made: show it right away and clear that setting's old error. `token` identifies
 * this save so its end can tell whether a newer save of the same setting has started since.
 */
export function beginSave<K extends SettingKey>(s: AutoSaveState, key: K, value: SavedSettings[K], token: symbol): AutoSaveState {
  return { pending: { ...s.pending, [key]: value }, errors: omit(s.errors, key), latest: { ...s.latest, [key]: token } };
}

/**
 * The save started with `token` finished. The pending value is dropped (so the saved value
 * shows) and a failure is recorded next to the setting, unless a newer change to the same
 * setting was started after it (still on its way or already done), in which case that newer
 * save decides and this result is ignored.
 */
export function endSave(s: AutoSaveState, key: SettingKey, token: symbol, error: string | null): AutoSaveState {
  if (s.latest[key] !== token) return s;
  const errors = omit(s.errors, key);
  return { pending: omit(s.pending, key), errors: error === null ? errors : { ...errors, [key]: error }, latest: s.latest };
}

/** What a control shows: the change being saved, else the last saved value. */
export function shownValue<K extends SettingKey>(s: AutoSaveState, saved: SavedSettings, key: K): SavedSettings[K] {
  return key in s.pending ? (s.pending[key] as SavedSettings[K]) : saved[key];
}

export interface SaveDeps {
  /** Persists one change; the page passes `updateSettings`. Rejects on failure. */
  readonly update: (patch: Partial<SavedSettings>) => Promise<unknown>;
  /** Re-reads `state()`, so the shown value is the saved one afterwards. Never rejects. */
  readonly refresh: () => Promise<void>;
  /** Applies a state transition. */
  readonly apply: (step: (s: AutoSaveState) => AutoSaveState) => void;
}

/** Saves one setting: begin, `updateSettings`, re-read the saved settings, then end with any error. */
export async function runSave<K extends SettingKey>(deps: SaveDeps, key: K, value: SavedSettings[K]): Promise<void> {
  const token = Symbol(String(key));
  deps.apply((s) => beginSave(s, key, value, token));
  let error: string | null = null;
  try {
    await deps.update({ [key]: value } as Partial<SavedSettings>);
  } catch (e) {
    error = errorMessage(e) || "Could not save this setting.";
  }
  // Re-read first so the saved value is in place before the pending one is dropped.
  await deps.refresh();
  deps.apply((s) => endSave(s, key, token, error));
}

export interface AutoSave {
  /** The value a control should show for `key`, or undefined before the first `state()`. */
  value<K extends SettingKey>(key: K): SavedSettings[K] | undefined;
  /** The inline error for `key`, or null. */
  error(key: SettingKey): string | null;
  /** Saves a change through `updateSettings`. */
  save<K extends SettingKey>(key: K, value: SavedSettings[K]): Promise<void>;
}

/** Save-on-change for settings. `saved` is `state().settings` (null before the first read). */
export function useAutoSave(saved: SavedSettings | null, deps?: Partial<Pick<SaveDeps, "update" | "refresh">>): AutoSave {
  const [state, setState] = useState<AutoSaveState>(NO_SAVES);
  const { refresh: storeRefresh } = useAppState();
  const update = deps?.update ?? ((patch: Partial<SavedSettings>) => bridge().invoke("updateSettings", patch));
  const refresh = deps?.refresh ?? storeRefresh;
  return {
    value: (key) => (saved ? shownValue(state, saved, key) : undefined),
    error: (key) => state.errors[key] ?? null,
    save: (key, value) => runSave({ update, refresh, apply: setState }, key, value),
  };
}
