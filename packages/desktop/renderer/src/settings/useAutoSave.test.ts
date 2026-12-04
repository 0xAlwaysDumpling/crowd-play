import { describe, expect, it } from "vitest";
import { type AutoSaveState, beginSave, endSave, NO_SAVES, runSave, type SavedSettings, shownValue } from "./useAutoSave";

// A stand-in for the main process: updateSettings writes into `disk` unless it is told to fail,
// and refresh copies `disk` into what state() reports.
function harness(fail: string | null) {
  const disk = { keepHistory: true, historyDays: 7 } as SavedSettings;
  let saved = { ...disk };
  let s: AutoSaveState = NO_SAVES;
  const seen: unknown[] = [];
  const deps = {
    update: async (patch: Partial<SavedSettings>) => {
      seen.push(shownValue(s, saved, "historyDays"));
      if (fail) throw new Error(`Error invoking remote method 'ph:invoke': Error: ${fail}`);
      Object.assign(disk, patch);
    },
    refresh: async () => {
      saved = { ...disk };
    },
    apply: (step: (x: AutoSaveState) => AutoSaveState) => {
      s = step(s);
    },
  };
  return { deps, get: () => ({ s, saved, seen }) };
}

describe("useAutoSave logic", () => {
  it("shows the change while saving and keeps it once saved", async () => {
    const h = harness(null);
    await runSave(h.deps, "historyDays", 30);
    const { s, saved, seen } = h.get();
    expect(seen).toEqual([30]);
    expect(shownValue(s, saved, "historyDays")).toBe(30);
    expect(s.errors.historyDays).toBeUndefined();
  });

  it("shows the error next to the setting and restores the last saved value on failure", async () => {
    const h = harness("disk full");
    await runSave(h.deps, "historyDays", 30);
    const { s, saved } = h.get();
    expect(shownValue(s, saved, "historyDays")).toBe(7);
    expect(s.errors).toEqual({ historyDays: "disk full" });
  });

  it("clears a setting's error when it next saves", async () => {
    const h = harness("disk full");
    await runSave(h.deps, "historyDays", 30);
    const ok = harness(null);
    ok.deps.apply(() => h.get().s);
    await runSave(ok.deps, "historyDays", 1);
    expect(ok.get().s.errors).toEqual({});
  });
});

// A main process whose updateSettings calls finish only when the test says so, in any order.
// Each call is held until settle(i, error?) is called for the i-th call.
function manualHarness() {
  const disk = { keepHistory: true, historyDays: 7 } as SavedSettings;
  let saved = { ...disk };
  let s: AutoSaveState = NO_SAVES;
  const calls: { patch: Partial<SavedSettings>; resolve: () => void; reject: (e: Error) => void }[] = [];
  const deps = {
    update: (patch: Partial<SavedSettings>) =>
      new Promise<void>((resolve, reject) => {
        calls.push({ patch, resolve: () => (Object.assign(disk, patch), resolve()), reject });
      }),
    refresh: async () => {
      saved = { ...disk };
    },
    apply: (step: (x: AutoSaveState) => AutoSaveState) => {
      s = step(s);
    },
  };
  const settle = (i: number, error?: string) => {
    const call = calls[i];
    if (!call) throw new Error(`no updateSettings call #${i}`);
    if (error) call.reject(new Error(error));
    else call.resolve();
  };
  const shown = <K extends keyof SavedSettings>(k: K) => shownValue(s, saved, k);
  return { deps, settle, shown, state: () => s };
}

describe("useAutoSave pure transitions", () => {
  const saved = { keepHistory: true, historyDays: 7 } as SavedSettings;

  it("shows the pending value, then the saved value once the save ends", () => {
    const t = Symbol();
    const pending = beginSave(NO_SAVES, "historyDays", 30, t);
    expect(shownValue(pending, saved, "historyDays")).toBe(30);
    const done = endSave(pending, "historyDays", t, null);
    // After success the shown value comes from the (re-read) saved settings.
    expect(shownValue(done, saved, "historyDays")).toBe(7);
    expect(shownValue(done, { ...saved, historyDays: 30 }, "historyDays")).toBe(30);
    expect(done.errors).toEqual({});
  });

  it("records the error and falls back to the last saved value on failure", () => {
    const t = Symbol();
    const failed = endSave(beginSave(NO_SAVES, "historyDays", 30, t), "historyDays", t, "nope");
    expect(shownValue(failed, saved, "historyDays")).toBe(7);
    expect(failed.errors).toEqual({ historyDays: "nope" });
  });

  it("clears an error as soon as a new change to that setting begins", () => {
    const t = Symbol();
    const failed = endSave(beginSave(NO_SAVES, "historyDays", 30, t), "historyDays", t, "nope");
    expect(beginSave(failed, "historyDays", 1, Symbol()).errors).toEqual({});
  });

  it("keeps settings independent", () => {
    const a = Symbol();
    const b = Symbol();
    let s = beginSave(NO_SAVES, "historyDays", 30, a);
    s = beginSave(s, "keepHistory", false, b);
    s = endSave(s, "historyDays", a, "nope");
    expect(s.errors).toEqual({ historyDays: "nope" });
    expect(shownValue(s, saved, "keepHistory")).toBe(false);
    s = endSave(s, "keepHistory", b, null);
    expect(s.errors).toEqual({ historyDays: "nope" });
    expect(s.pending).toEqual({});
  });
});

describe("useAutoSave overlapping saves", () => {
  it("lets the newer save decide when the older one fails first", async () => {
    const h = manualHarness();
    const first = runSave(h.deps, "historyDays", 30);
    const second = runSave(h.deps, "historyDays", 90);
    expect(h.shown("historyDays")).toBe(90);
    h.settle(0, "disk full");
    await first;
    expect(h.shown("historyDays")).toBe(90);
    expect(h.state().errors).toEqual({});
    h.settle(1);
    await second;
    expect(h.shown("historyDays")).toBe(90);
    expect(h.state().errors).toEqual({});
  });

  it("ignores an older failure that finishes after the newer save succeeded", async () => {
    const h = manualHarness();
    const first = runSave(h.deps, "historyDays", 30);
    const second = runSave(h.deps, "historyDays", 90);
    h.settle(1);
    await second;
    h.settle(0, "disk full");
    await first;
    expect(h.state().errors).toEqual({});
    expect(h.shown("historyDays")).toBe(90);
  });

  it("ignores an older failure of the same value while the newer save is still on its way", async () => {
    const h = manualHarness();
    const first = runSave(h.deps, "historyDays", 30);
    const second = runSave(h.deps, "historyDays", 30);
    h.settle(0, "disk full");
    await first;
    expect(h.state().errors).toEqual({});
    expect(h.shown("historyDays")).toBe(30);
    h.settle(1);
    await second;
    expect(h.shown("historyDays")).toBe(30);
  });

  it("shows the newer save's failure and restores the last saved value", async () => {
    const h = manualHarness();
    const first = runSave(h.deps, "historyDays", 30);
    const second = runSave(h.deps, "historyDays", 90);
    h.settle(0);
    await first;
    expect(h.shown("historyDays")).toBe(90);
    h.settle(1, "disk full");
    await second;
    expect(h.shown("historyDays")).toBe(30);
    expect(h.state().errors).toEqual({ historyDays: "disk full" });
  });

  it("does not let one setting's failure touch another in flight", async () => {
    const h = manualHarness();
    const days = runSave(h.deps, "historyDays", 30);
    const keep = runSave(h.deps, "keepHistory", false);
    h.settle(0, "disk full");
    await days;
    expect(h.shown("historyDays")).toBe(7);
    expect(h.shown("keepHistory")).toBe(false);
    h.settle(1);
    await keep;
    expect(h.state().errors).toEqual({ historyDays: "disk full" });
    expect(h.shown("keepHistory")).toBe(false);
    expect(h.state().pending).toEqual({});
  });
});
