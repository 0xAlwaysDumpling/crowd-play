import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HOST_METHODS, NO_FRAME, type LatestFrame, type PhoneHarnessApi, createAppStateStore, createBridge, errorMessage } from "./bridge";

/** A stand-in for window.phoneHarness: records calls and lets the test fire "changed". */
function fakeApi(handler: (method: string, args: unknown[]) => unknown = () => ({ n: 1 }), frame: LatestFrame = NO_FRAME) {
  const calls: { method: string; args: unknown[] }[] = [];
  const listeners = new Set<() => void>();
  const api: PhoneHarnessApi = {
    invoke: async (method, ...args) => {
      calls.push({ method, args });
      return handler(method, args);
    },
    onChanged: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    latestFrame: async () => frame,
  };
  return { api, calls, listeners, fire: () => listeners.forEach((l) => l()) };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("bridge", () => {
  it("lists exactly the methods main.ts allows", () => {
    const main = readFileSync(new URL("../../../src/main/main.ts", import.meta.url), "utf8");
    const block = /const METHODS = new Set\(\[([\s\S]*?)\]\)/.exec(main)?.[1] ?? "";
    const allowed = [...block.matchAll(/"([A-Za-z]+)"/g)].map((m) => m[1]);
    expect([...HOST_METHODS].sort()).toEqual(allowed.sort());
  });

  it("passes the method and arguments through to the preload invoke", async () => {
    const f = fakeApi();
    await createBridge(f.api).invoke("proofHistory", 10);
    expect(f.calls).toEqual([{ method: "proofHistory", args: [10] }]);
  });

  it("passes the preload's empty frame through", async () => {
    expect(await createBridge(fakeApi().api).latestFrame()).toEqual(NO_FRAME);
  });

  it("returns the preload latestFrame result", async () => {
    const frame = { dataUrl: "data:image/jpeg;base64,AA==", capturedAt: 5 };
    expect(await createBridge(fakeApi(undefined, frame).api).latestFrame()).toEqual(frame);
  });

  it("strips Electron's remote-method prefix from errors", () => {
    expect(errorMessage(new Error("Error invoking remote method 'ph:invoke': Error: Phone not ready"))).toBe("Phone not ready");
    expect(errorMessage("plain")).toBe("plain");
  });
});

describe("createAppStateStore", () => {
  it("reads state on first subscribe and again on every change", async () => {
    let n = 0;
    const f = fakeApi((m) => (m === "state" ? { n: ++n } : undefined));
    const store = createAppStateStore(createBridge(f.api));
    const unsubscribe = store.subscribe(() => {});
    await tick();
    expect(store.getSnapshot().state).toEqual({ n: 1 });
    f.fire();
    await tick();
    expect(store.getSnapshot().state).toEqual({ n: 2 });
    unsubscribe();
    expect(f.listeners.size).toBe(0);
  });

  it("records a failed call as an error, resolves undefined, and still refreshes", async () => {
    const f = fakeApi((m) => {
      if (m === "startRoom") throw new Error("Error invoking remote method 'ph:invoke': Error: Sharing is not ready");
      return { ok: true };
    });
    const store = createAppStateStore(createBridge(f.api));
    expect(await store.call("startRoom")).toBeUndefined();
    expect(store.getSnapshot()).toEqual({ state: { ok: true }, error: "Sharing is not ready" });
    expect(f.calls.map((c) => c.method)).toEqual(["startRoom", "state"]);
    store.dismissError();
    expect(store.getSnapshot().error).toBeNull();
  });

  it("keeps the newest state when reads resolve out of order", async () => {
    const pending: ((v: unknown) => void)[] = [];
    const api: PhoneHarnessApi = { invoke: () => new Promise((r) => pending.push(r)), onChanged: () => () => {}, latestFrame: async () => NO_FRAME };
    const store = createAppStateStore(createBridge(api));
    const first = store.refresh();
    const second = store.refresh();
    pending[1]!({ n: "new" });
    pending[0]!({ n: "old" });
    await Promise.all([first, second]);
    expect(store.getSnapshot().state).toEqual({ n: "new" });
  });
});
