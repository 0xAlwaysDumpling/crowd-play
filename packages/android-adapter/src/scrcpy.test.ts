import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { PassThrough } from "node:stream";
import type { Socket } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeClock, type Frame, type FrameSource } from "@phone-harness/adapter-contract";
import type { AdbExec } from "./adb.js";
import { type H264Decoder, ScrcpyFrameSource, ScrcpyParser, type VideoPacket } from "./scrcpy.js";

const header = (hi: number, lo: number, size: number) => {
  const b = Buffer.alloc(12);
  b.writeUInt32BE(hi >>> 0, 0);
  b.writeUInt32BE(lo >>> 0, 4);
  b.writeUInt32BE(size, 8);
  return b;
};
const session = (w: number, h: number) => header(0x80000000, w, h);
const packet = (flags: number, ptsLo: number, data: number[]) => Buffer.concat([header(flags, ptsLo, data.length), Buffer.from(data)]);

describe("ScrcpyParser", () => {
  it("reads the codec, session and packets, whatever the chunking", () => {
    const stream = Buffer.concat([
      Buffer.from("h264"),
      session(432, 960),
      packet(0x40000000, 0, [0, 0, 0, 1, 0x67, 0x64, 0, 0x29]),
      packet(0x20000000, 1000, [0, 0, 0, 1, 0x65, 9]),
      packet(0, 34_000, [0, 0, 0, 1, 0x41, 7]),
    ]);
    for (const step of [stream.length, 1, 5, 13]) {
      const p = new ScrcpyParser();
      const events = [];
      for (let i = 0; i < stream.length; i += step) events.push(...p.push(stream.subarray(i, i + step)));
      expect(events.map((e) => e.kind)).toEqual(["codec", "session", "packet", "packet", "packet"]);
      expect(events[0]).toEqual({ kind: "codec", codec: "h264" });
      expect(events[1]).toEqual({ kind: "session", width: 432, height: 960 });
      expect(events[2]).toMatchObject({ config: true, keyFrame: false, pts: 0 });
      expect(events[3]).toMatchObject({ config: false, keyFrame: true, pts: 1000 });
      expect(events[4]).toMatchObject({ config: false, keyFrame: false, pts: 34_000 });
      expect([...(events[4] as { data: Uint8Array }).data]).toEqual([0, 0, 0, 1, 0x41, 7]);
    }
  });
});

/** A fake phone: the adb forward gives a port; the socket plays a scripted stream. */
function fakePhone() {
  const calls: string[][] = [];
  const adb: AdbExec = async (args) => {
    calls.push([...args]);
    if (args.includes("forward") && !args.includes("--remove")) return { code: 0, stdout: Buffer.from("40123\n"), stderr: "", timedOut: false };
    return { code: 0, stdout: Buffer.alloc(0), stderr: "", timedOut: false };
  };
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() }) as unknown as ChildProcess;
  const socket = new PassThrough() as unknown as Socket & PassThrough;
  (socket as unknown as { destroy: () => void }).destroy = () => socket.emit("close");
  return { calls, adb, child, socket };
}

class FakeDecoder implements H264Decoder {
  packets: VideoPacket[] = [];
  onFrame: (j: Uint8Array) => void = () => {};
  onError: (r: string) => void = () => {};
  stopped = false;
  start(onFrame: (j: Uint8Array) => void, onError: (r: string) => void) {
    this.onFrame = onFrame;
    this.onError = onError;
  }
  decode(p: VideoPacket) {
    this.packets.push(p);
    this.onFrame(new Uint8Array([0xff, 0xd8, this.packets.length]));
  }
  stop() {
    this.stopped = true;
  }
}

class Screenshots implements FrameSource {
  listeners = new Set<(f: Frame) => void>();
  stopped = 0;
  subscribe(fn: (f: Frame) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  stopAll() {
    this.stopped++;
    this.listeners.clear();
  }
  push(n: number) {
    for (const l of this.listeners) l({ data: new Uint8Array([n]), timestamp: 0, mimeType: "image/png" });
  }
}

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

describe("ScrcpyFrameSource", () => {
  afterEach(() => vi.useRealTimers());

  it("streams decoded frames, prepends the config to key frames, and repeats a still frame", async () => {
    const phone = fakePhone();
    const decoder = new FakeDecoder();
    const shots = new Screenshots();
    const src = new ScrcpyFrameSource(
      { adb: phone.adb, adbPath: "adb", serial: () => "S1", serverJar: "/jar", decoder: () => decoder, clock: new FakeClock(0), keepAliveMs: 60, spawn: () => phone.child, connect: () => phone.socket },
      shots,
    );
    const frames: Frame[] = [];
    const stop = src.subscribe((f) => frames.push(f));
    // The server's first bytes tell the source it is up.
    setTimeout(() => phone.socket.write(Buffer.concat([Buffer.from("h264"), session(432, 960)])), 150);
    await tick(300);
    phone.socket.write(Buffer.concat([packet(0x40000000, 0, [1, 2]), packet(0x20000000, 5, [3]), packet(0, 9, [4])]));
    await tick(20);
    expect(decoder.packets.map((p) => [...p.data])).toEqual([[1, 2, 3], [4]]);
    expect(frames.map((f) => f.data[2])).toEqual([1, 2]);
    expect(phone.calls.some((c) => c.includes("push"))).toBe(true);
    await tick(150);
    expect(frames.length).toBeGreaterThan(2); // the still screen is repeated
    expect(frames.at(-1)?.data[2]).toBe(2);
    expect(shots.listeners.size).toBe(0);
    stop();
    expect(decoder.stopped).toBe(true);
    expect(phone.child.kill).toHaveBeenCalled();
  });

  it("falls back to screenshots when the server cannot be pushed", async () => {
    const phone = fakePhone();
    const failing: AdbExec = async (args) => (args.includes("push") ? { code: 1, stdout: Buffer.alloc(0), stderr: "no space", timedOut: false } : phone.adb(args, 0));
    const shots = new Screenshots();
    const src = new ScrcpyFrameSource(
      { adb: failing, adbPath: "adb", serial: () => "S1", serverJar: "/jar", decoder: () => new FakeDecoder(), clock: new FakeClock(0), spawn: () => phone.child, connect: () => phone.socket },
      shots,
    );
    const frames: Frame[] = [];
    const stop = src.subscribe((f) => frames.push(f));
    await tick(10);
    shots.push(7);
    expect(frames.map((f) => f.data[0])).toEqual([7]);
    stop();
    expect(shots.listeners.size).toBe(0);
  });
});
