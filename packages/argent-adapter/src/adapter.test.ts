import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { FakeDeviceAdapter, type OwnerIdentity } from "@phone-harness/adapter-contract";
import { ArgentControlAdapter, SPRINGBOARD, fraction } from "./adapter.js";
import { type ArgentCall, type ArgentTools, classifyArgentError } from "./tools.js";

const ROOM: OwnerIdentity = { kind: "room", id: "r1" };
const OTHER: OwnerIdentity = { kind: "agent", id: "a1" };
const UDID = "00008150-00026D112243401C";
/** FakeDeviceAdapter reports a 440 x 956 point screen. */
const W = 440;
const H = 956;

interface Recorded {
  readonly tool: string;
  readonly args: Record<string, unknown>;
}

class FakeTools implements ArgentTools {
  readonly calls: Recorded[] = [];
  private held: (() => void) | null = null;
  holdNext = false;
  constructor(public reply: (tool: string, n: number) => ArgentCall = () => ({ ok: true, data: {} })) {}
  async call(tool: string, args: Record<string, unknown>): Promise<ArgentCall> {
    this.calls.push({ tool, args });
    if (this.holdNext && tool !== "launch-app") {
      this.holdNext = false;
      await new Promise<void>((r) => (this.held = r));
    }
    return this.reply(tool, this.calls.filter((c) => c.tool === tool).length);
  }
  release(): void {
    this.held?.();
    this.held = null;
  }
  tools(): string[] {
    return this.calls.map((c) => c.tool);
  }
}

async function setup(tools = new FakeTools(), udid: string | null = UDID) {
  const inner = new FakeDeviceAdapter();
  const adapter = new ArgentControlAdapter({ inner, tools, udid: () => udid });
  expect((await adapter.acquireOwnership(ROOM)).ok).toBe(true);
  return { inner, adapter, tools };
}

async function observed(tools = new FakeTools(), udid: string | null = UDID) {
  const s = await setup(tools, udid);
  expect((await s.adapter.observe(ROOM)).ok).toBe(true);
  return s;
}

describe("ArgentControlAdapter commands", () => {
  it("taps at screen fractions after registering SpringBoard once", async () => {
    const { adapter, tools, inner } = await observed();
    const r = await adapter.tap(ROOM, { x: 110, y: 478 });
    expect(r).toEqual({ ok: true, value: { accepted: true, confirmation: "confirmed" } });
    expect(tools.calls).toEqual([
      { tool: "launch-app", args: { udid: UDID, bundleId: SPRINGBOARD } },
      { tool: "gesture-tap", args: { udid: UDID, x: 0.25, y: 0.5 } },
    ]);
    await adapter.tap(ROOM, { x: 0, y: 0 });
    expect(tools.tools()).toEqual(["launch-app", "gesture-tap", "gesture-tap"]);
    // The wrapped adapter never sends input itself.
    expect(inner.calls.filter((c) => ["tap", "swipe", "text"].includes(c.op))).toEqual([]);
  });

  it("swipes with fractions and the requested duration", async () => {
    const { adapter, tools } = await observed();
    await adapter.swipe(ROOM, { from: { x: W * 0.75, y: H * 0.45 }, to: { x: W * 0.05, y: H * 0.47 }, durationMs: 250 });
    expect(tools.calls[1]).toEqual({
      tool: "gesture-swipe",
      args: { udid: UDID, fromX: 0.75, fromY: 0.45, toX: 0.05, toY: 0.47, durationMs: 250 },
    });
  });

  it("types as one batch, without needing a screen size", async () => {
    const { adapter, tools } = await setup();
    const r = await adapter.text(ROOM, "Wallpaper");
    expect(r.ok && r.value.confirmation).toBe("confirmed");
    expect(tools.calls[1]).toEqual({ tool: "keyboard", args: { udid: UDID, text: "Wallpaper" } });
  });

  it("refuses under STOP without calling Argent", async () => {
    const { adapter, tools } = await observed();
    await adapter.setStopState(true);
    expect(await adapter.tap(ROOM, { x: 1, y: 1 })).toMatchObject({ ok: false, error: { code: "stop-engaged" } });
    expect(await adapter.text(ROOM, "hi")).toMatchObject({ ok: false, error: { code: "stop-engaged" } });
    expect(tools.calls).toEqual([]);
  });

  it("refuses a caller that is not the owner", async () => {
    const { adapter, tools } = await observed();
    expect(await adapter.tap(OTHER, { x: 1, y: 1 })).toMatchObject({ ok: false, error: { code: "not-owner" } });
    expect(tools.calls).toEqual([]);
  });

  it("needs an observation before a tap or swipe", async () => {
    const { adapter, tools } = await setup();
    expect(await adapter.tap(ROOM, { x: 1, y: 1 })).toMatchObject({ ok: false, error: { code: "observation-unavailable" } });
    expect(tools.calls).toEqual([]);
  });

  it("refuses points off screen and bad swipe durations", async () => {
    const { adapter, tools } = await observed();
    expect((await adapter.tap(ROOM, { x: W + 1, y: 10 })).ok).toBe(false);
    expect((await adapter.tap(ROOM, { x: -1, y: 10 })).ok).toBe(false);
    expect((await adapter.tap(ROOM, { x: Number.NaN, y: 10 })).ok).toBe(false);
    expect((await adapter.swipe(ROOM, { from: { x: 1, y: 1 }, to: { x: 2, y: 2 }, durationMs: 0 })).ok).toBe(false);
    expect((await adapter.text(ROOM, "")).ok).toBe(false);
    expect(tools.calls).toEqual([]);
  });

  it("reports device-unreachable when no iPhone is selected", async () => {
    const { adapter, tools } = await observed(new FakeTools(), null);
    expect(await adapter.tap(ROOM, { x: 1, y: 1 })).toMatchObject({ ok: false, error: { code: "device-unreachable" } });
    expect(tools.calls).toEqual([]);
  });

  it("never sends the gesture when SpringBoard cannot be registered", async () => {
    for (const kind of ["refused", "unreachable", "unknown"] as const) {
      const tools = new FakeTools((tool) => (tool === "launch-app" ? { ok: false, kind, detail: "x" } : { ok: true, data: {} }));
      const { adapter } = await observed(tools);
      expect(await adapter.tap(ROOM, { x: 1, y: 1 })).toMatchObject({ ok: false, error: { code: "device-unreachable" } });
      expect(tools.tools()).toEqual(["launch-app"]);
    }
  });

  it("maps outcomes: refused and unreachable failed, anything else unconfirmed", async () => {
    const cases: [ArgentCall, object][] = [
      [{ ok: false, kind: "refused", detail: "x" }, { accepted: false, confirmation: "definitively-failed", errorCode: "unknown" }],
      [{ ok: false, kind: "unreachable", detail: "x" }, { accepted: false, confirmation: "definitively-failed", errorCode: "device-unreachable" }],
      [{ ok: false, kind: "unknown", detail: "x" }, { accepted: true, confirmation: "unconfirmed", errorCode: "unknown" }],
    ];
    for (const [reply, expected] of cases) {
      const tools = new FakeTools((tool) => (tool === "launch-app" ? { ok: true, data: {} } : reply));
      const { adapter } = await observed(tools);
      expect(await adapter.tap(ROOM, { x: 1, y: 1 })).toEqual({ ok: true, value: expected });
    }
  });

  it("registers again and resends once when Argent forgot SpringBoard", async () => {
    const tools = new FakeTools((tool, n) =>
      tool === "gesture-tap" && n === 2 ? { ok: false, kind: "refused", detail: "no app", noTarget: true } : { ok: true, data: {} },
    );
    const { adapter } = await observed(tools);
    await adapter.tap(ROOM, { x: 1, y: 1 });
    const r = await adapter.tap(ROOM, { x: 1, y: 1 });
    expect(r.ok && r.value.confirmation).toBe("confirmed");
    expect(tools.tools()).toEqual(["launch-app", "gesture-tap", "gesture-tap", "launch-app", "gesture-tap"]);
  });

  it("does not resend a gesture whose outcome is unknown", async () => {
    const tools = new FakeTools((tool) => (tool === "gesture-tap" ? { ok: false, kind: "unknown", detail: "timeout" } : { ok: true, data: {} }));
    const { adapter } = await observed(tools);
    await adapter.tap(ROOM, { x: 1, y: 1 });
    expect(tools.tools().filter((t) => t === "gesture-tap")).toHaveLength(1);
  });

  it("checks STOP again after registering", async () => {
    const tools = new FakeTools();
    const { adapter, inner } = await observed(tools);
    tools.reply = (tool) => {
      if (tool === "launch-app") void inner.setStopState(true);
      return { ok: true, data: {} };
    };
    expect(await adapter.tap(ROOM, { x: 1, y: 1 })).toMatchObject({ ok: false, error: { code: "stop-engaged" } });
    expect(tools.tools()).toEqual(["launch-app"]);
  });
});

describe("ArgentControlAdapter while a command is in flight", () => {
  it("refuses a second command, revoke, release, and acquire, and reports it in getOwnership", async () => {
    const tools = new FakeTools();
    const { adapter } = await observed(tools);
    tools.holdNext = true;
    const first = adapter.tap(ROOM, { x: 1, y: 1 });
    await new Promise((r) => setTimeout(r, 0));
    expect(await adapter.tap(ROOM, { x: 2, y: 2 })).toMatchObject({ ok: false, error: { code: "command-in-flight" } });
    expect(await adapter.revokeOwnership()).toMatchObject({ ok: false, error: { code: "command-in-flight" } });
    expect(await adapter.releaseOwnership(ROOM)).toMatchObject({ ok: false, error: { code: "command-in-flight" } });
    expect(await adapter.releaseOwnership(OTHER)).toMatchObject({ ok: false, error: { code: "not-owner" } });
    expect(await adapter.acquireOwnership(OTHER)).toMatchObject({ ok: false, error: { code: "command-in-flight" } });
    const own = await adapter.getOwnership();
    expect(own.ok && own.value.commandInFlight).toBe(true);
    tools.release();
    expect((await first).ok).toBe(true);
    const after = await adapter.getOwnership();
    expect(after.ok && after.value.commandInFlight).toBe(false);
    expect((await adapter.revokeOwnership()).ok).toBe(true);
  });

  it("two commands sent together: only one reaches Argent", async () => {
    const tools = new FakeTools();
    const { adapter } = await observed(tools);
    const [a, b] = await Promise.all([adapter.tap(ROOM, { x: 1, y: 1 }), adapter.tap(ROOM, { x: 2, y: 2 })]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    expect(tools.tools().filter((t) => t === "gesture-tap")).toHaveLength(1);
  });
});

describe("ArgentControlAdapter delegation", () => {
  it("frames, STOP, and observe come from the wrapped adapter", async () => {
    const { adapter, inner } = await setup();
    expect((await adapter.frames()).ok).toBe(true);
    expect(await adapter.setStopState(true)).toEqual({ ok: true, value: true });
    expect(await inner.getStopState()).toEqual({ ok: true, value: true });
    const o = await adapter.observe(ROOM);
    expect(o.ok && o.value.screenSize).toEqual({ width: W, height: H });
  });

  it("shutdown releases Argent's claim on the phone", async () => {
    const { adapter, tools } = await observed();
    await adapter.tap(ROOM, { x: 1, y: 1 });
    await adapter.shutdown();
    expect(tools.calls.at(-1)).toEqual({ tool: "release-device", args: { udid: UDID } });
  });
});

describe("fraction", () => {
  it("maps every on-screen point into [0, 1]", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 3000 }),
        fc.integer({ min: 1, max: 3000 }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (w, h, fx, fy) => {
          const p = fraction({ x: fx * w, y: fy * h }, { width: w, height: h });
          return p !== null && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1 && Math.abs(p.x - fx) < 1e-3 && Math.abs(p.y - fy) < 1e-3;
        },
      ),
    );
  });

  it("rejects every off-screen point", () => {
    fc.assert(
      fc.property(fc.double({ min: 1.0001, max: 100, noNaN: true }), (k) => fraction({ x: 440 * k, y: 10 }, { width: 440, height: 956 }) === null),
    );
  });
});

describe("classifyArgentError", () => {
  const toolError = (message: string, extra: object = {}) => Object.assign(new Error(message), { name: "ArgentToolError", ...extra });

  it("treats errors raised before a tool runs as refused", () => {
    expect(classifyArgentError(toolError("[Tool:gesture-tap] No app is under automation on this device. Launch…"), false)).toMatchObject({ kind: "refused", noTarget: true });
    expect(classifyArgentError(toolError("Tool 'ui-tree' is not supported on ios device (kind 'device' not supported)."), false)).toMatchObject({ kind: "refused" });
    expect(classifyArgentError(toolError("bad x", { issues: [{ path: ["x"] }] }), false)).toMatchObject({ kind: "refused" });
    expect(classifyArgentError(toolError("busy", { code: "DEVICE_IN_USE" }), false)).toMatchObject({ kind: "refused" });
  });

  it("treats a connection refused as unreachable", () => {
    expect(classifyArgentError(Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }), false)).toMatchObject({ kind: "unreachable" });
  });

  it("treats everything else, and timeouts, as unknown", () => {
    expect(classifyArgentError(toolError("runner returned an unexpected response"), false)).toMatchObject({ kind: "unknown" });
    expect(classifyArgentError(new Error("socket hang up"), false)).toMatchObject({ kind: "unknown" });
    expect(classifyArgentError(toolError("No app is under automation"), true)).toMatchObject({ kind: "unknown" });
  });
});
