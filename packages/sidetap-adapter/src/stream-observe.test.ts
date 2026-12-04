import { type Server, createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { DecodedImage, OwnerIdentity } from "@phone-harness/adapter-contract";
import { SideTapAdapter } from "./adapter.js";
import type { BridgeReply, BridgeTransport } from "./transport.js";

const room: OwnerIdentity = { kind: "room", id: "r1" };
const TREE = { uiSummary: "Application:Tinder", fingerprint: "fp-1", timestamp: 42, screenSize: { width: 440, height: 956 }, keyboardVisible: false };
// A 1x1 PNG is enough for the screenshot path's pixel hash to be skipped.
const PNG_B64 = Buffer.from("png-bytes").toString("base64");

class RecordingTransport implements BridgeTransport {
  running = true;
  readonly calls: { op: string; args: Record<string, unknown> }[] = [];
  constructor(private readonly url: string) {}
  async request(op: string, args: Record<string, unknown>): Promise<BridgeReply> {
    this.calls.push({ op, args });
    if (op === "frames") return { ok: true, value: { mjpegUrl: this.url } };
    if (op === "observe") return { ok: true, value: args.screenshot === false ? TREE : { ...TREE, screenshot: PNG_B64 } };
    return { ok: true, value: null };
  }
  async close(): Promise<void> {}
}

/** A fake JPEG: SOI, a frame number, EOI. */
const jpeg = (n: number) => Buffer.from([0xff, 0xd8, n, 0xff, 0xd9]);
const image: DecodedImage = { width: 2, height: 2, channels: 4, pixels: Buffer.alloc(16, 7) };

const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }
});

/** Serves an MJPEG stream on loopback, one frame every 30 ms. */
async function mjpegServer(): Promise<string> {
  const server = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "multipart/x-mixed-replace; boundary=b" });
    let n = 0;
    const timer = setInterval(() => res.write(Buffer.concat([Buffer.from("--b\r\nContent-Type: image/jpeg\r\n\r\n"), jpeg(++n % 200), Buffer.from("\r\n")])), 30);
    res.on("close", () => clearInterval(timer));
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
}

async function openStream(a: SideTapAdapter): Promise<() => void> {
  const f = await a.frames();
  if (!f.ok) throw new Error("no frames");
  let got: () => void = () => {};
  const first = new Promise<void>((r) => (got = r));
  const stop = f.value.subscribe(() => got());
  await first;
  return stop;
}

describe("SideTapAdapter observe from the live stream", () => {
  it("reads only the tree from WDA and takes the picture from the stream", async () => {
    const t = new RecordingTransport(await mjpegServer());
    const a = new SideTapAdapter({ transport: t, decodeFrame: () => image });
    const stop = await openStream(a);
    const r = await a.observe(room);
    stop();
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(t.calls.filter((c) => c.op === "observe").map((c) => c.args.screenshot)).toEqual([false]);
    expect([...r.value.screenshot.subarray(0, 2)]).toEqual([0xff, 0xd8]);
    expect(r.value.pixelHash?.startsWith("frame:")).toBe(true);
    expect(r.value).toMatchObject({ fingerprint: "fp-1", uiSummary: "Application:Tinder", screenSize: { width: 440, height: 956 }, keyboardVisible: false });
  });

  it("takes a WDA screenshot when the stream is closed", async () => {
    const t = new RecordingTransport(await mjpegServer());
    const a = new SideTapAdapter({ transport: t, decodeFrame: () => image });
    await a.frames(); // created, but nobody watches: no stream
    const r = await a.observe(room);
    expect(r.ok && new TextDecoder().decode(r.value.screenshot)).toBe("png-bytes");
    expect(t.calls.filter((c) => c.op === "observe").map((c) => c.args.screenshot)).toEqual([undefined]);
  });

  it("takes a WDA screenshot when the frame cannot be decoded, or without a decoder", async () => {
    const t = new RecordingTransport(await mjpegServer());
    const a = new SideTapAdapter({ transport: t, decodeFrame: () => null });
    const stop = await openStream(a);
    const r = await a.observe(room);
    expect(r.ok && new TextDecoder().decode(r.value.screenshot)).toBe("png-bytes");
    expect(t.calls.filter((c) => c.op === "observe").map((c) => c.args.screenshot)).toEqual([false, undefined]);
    stop();

    const t2 = new RecordingTransport(await mjpegServer());
    const plain = new SideTapAdapter({ transport: t2 });
    const stop2 = await openStream(plain);
    await plain.observe(room);
    stop2();
    expect(t2.calls.filter((c) => c.op === "observe").map((c) => c.args.screenshot)).toEqual([undefined]);
  });
});
