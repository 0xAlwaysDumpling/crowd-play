import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { OwnerIdentity } from "@phone-harness/adapter-contract";
import { JpegSplitter, isLoopbackUrl } from "./mjpeg.js";
import { PHASE1_DEVICE_ADAPTERS, SideTapAdapter, createSideTapAdapter } from "./index.js";
import { type BridgeReply, type BridgeTransport, TransportError, type TransportFailure } from "./transport.js";

const room: OwnerIdentity = { kind: "room", id: "r1" };

class ScriptedTransport implements BridgeTransport {
  running = true;
  closed = false;
  readonly sent: string[] = [];
  constructor(private readonly reply: (op: string) => BridgeReply | TransportFailure) {}
  async request(op: string): Promise<BridgeReply> {
    this.sent.push(op);
    const r = this.reply(op);
    if (typeof r === "string") throw new TransportError(r);
    return r;
  }
  async close(): Promise<void> {
    this.closed = true;
  }
}

describe("SideTapAdapter mapping (scripted bridge)", () => {
  it("reports a command whose reply was lost as unconfirmed, never as failed or succeeded", async () => {
    for (const failure of ["timeout", "lost"] as const) {
      const a = new SideTapAdapter({ transport: new ScriptedTransport(() => failure) });
      expect(await a.tap(room, { x: 1, y: 1 })).toEqual({
        ok: true,
        value: { accepted: false, confirmation: "unconfirmed", errorCode: "device-unreachable" },
      });
    }
  });

  it("fails a command when the bridge is not running, since nothing was sent", async () => {
    const a = new SideTapAdapter({ transport: new ScriptedTransport(() => "not-running") });
    expect(await a.tap(room, { x: 1, y: 1 })).toMatchObject({ ok: false, error: { code: "device-unreachable" } });
  });

  it("maps codes outside the closed set to unknown", async () => {
    const a = new SideTapAdapter({
      transport: new ScriptedTransport(() => ({ ok: false, error: { code: "weird-new-code" } })),
    });
    expect(await a.getOwnership()).toMatchObject({ ok: false, error: { code: "unknown" } });
  });

  it("treats a malformed command reply as unconfirmed", async () => {
    const a = new SideTapAdapter({ transport: new ScriptedTransport(() => ({ ok: true, value: { accepted: true } })) });
    expect(await a.text(room, "hi")).toMatchObject({ ok: true, value: { confirmation: "unconfirmed" } });
  });

  it("rejects a non-loopback frame source", async () => {
    const a = new SideTapAdapter({
      transport: new ScriptedTransport(() => ({ ok: true, value: { mjpegUrl: "http://10.0.0.2:9100/" } })),
    });
    expect(await a.frames()).toMatchObject({ ok: false, error: { code: "unknown" } });
  });

  it("offers SideTap as the only Phase 1 adapter", () => {
    expect(Object.keys(PHASE1_DEVICE_ADAPTERS)).toEqual(["sidetap"]);
  });
});

describe("MJPEG helpers", () => {
  it("splits JPEGs across chunk boundaries", () => {
    const s = new JpegSplitter();
    const a = Buffer.from([0xff, 0xd8, 1, 2, 0xff, 0xd9]);
    const b = Buffer.from([0xff, 0xd8, 3, 0xff, 0xd9]);
    const stream = Buffer.concat([Buffer.from("--boundary\r\n"), a, Buffer.from("\r\n--boundary\r\n"), b]);
    const out = [...s.push(stream.subarray(0, 15)), ...s.push(stream.subarray(15))];
    expect(out).toEqual([a, b]);
  });

  it("accepts only http loopback URLs", () => {
    expect(isLoopbackUrl("http://127.0.0.1:9100/")).toBe(true);
    expect(isLoopbackUrl("http://localhost:9100/")).toBe(true);
    expect(isLoopbackUrl("http://192.168.1.4:9100/")).toBe(false);
    expect(isLoopbackUrl("https://127.0.0.1:9100/")).toBe(false);
  });
});

describe("SideTapAdapter against the real Python bridge (no WDA)", () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  it("round-trips ownership, STOP, and commands, and releases on shutdown", async () => {
    dir = mkdtempSync(join(tmpdir(), "sidetap-bridge-"));
    // Port 1 has no WDA, so this test can never act on a real phone.
    const a = createSideTapAdapter({ stateDir: dir, wdaPort: 1, mjpegPort: 2 });
    try {
      expect(await a.health()).toEqual({ bridge: true, wda: false, locked: null });
      expect(await a.acquireOwnership(room)).toEqual({ ok: true, value: { owner: room, commandInFlight: false } });
      expect(await a.acquireOwnership({ kind: "agent", id: "x" })).toMatchObject({ ok: false, error: { code: "not-owner" } });

      expect(await a.setStopState(true)).toEqual({ ok: true, value: true });
      expect(await a.tap(room, { x: 5, y: 5 })).toMatchObject({ ok: false, error: { code: "stop-engaged" } });
      expect(await a.setStopState(false)).toEqual({ ok: true, value: false });

      // WDA is unreachable: an honest unconfirmed receipt, not a failure or success.
      expect(await a.tap(room, { x: 5, y: 5 })).toEqual({
        ok: true,
        value: { accepted: false, confirmation: "unconfirmed", errorCode: "device-unreachable" },
      });
      expect(await a.observe(room)).toMatchObject({ ok: false, error: { code: "device-unreachable" } });
      expect(await a.frames()).toMatchObject({ ok: true });

      expect((statSync(dir).mode & 0o777).toString(8)).toBe("700");
    } finally {
      await a.shutdown();
    }
    const b = createSideTapAdapter({ stateDir: dir, wdaPort: 1, mjpegPort: 2 });
    try {
      expect(await b.getOwnership()).toEqual({ ok: true, value: { owner: null, commandInFlight: false } });
    } finally {
      await b.shutdown();
    }
  }, 30_000);
});
