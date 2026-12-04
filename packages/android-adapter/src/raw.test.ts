import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import type { AdbExec, AdbResult } from "./adb.js";
import { AndroidAdapter } from "./adapter.js";
import { encodePng, parseRawScreencap } from "./raw.js";

/** A raw screencap buffer: 16-byte header (Android 12+), RGBA pixels. */
function raw(width: number, height: number, fill: (x: number, y: number) => [number, number, number], header = 16): Buffer {
  const b = Buffer.alloc(header + width * height * 4);
  b.writeUInt32LE(width, 0);
  b.writeUInt32LE(height, 4);
  b.writeUInt32LE(1, 8);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [r, g, bl] = fill(x, y);
      b.set([r, g, bl, 255], header + (y * width + x) * 4);
    }
  return b;
}

describe("raw screencap", () => {
  it("parses 12- and 16-byte headers and rejects others", () => {
    expect(parseRawScreencap(raw(4, 3, () => [1, 2, 3]))).toMatchObject({ width: 4, height: 3 });
    expect(parseRawScreencap(raw(4, 3, () => [1, 2, 3], 12))).toMatchObject({ width: 4, height: 3 });
    expect(parseRawScreencap(Buffer.alloc(10))).toBeNull();
    expect(parseRawScreencap(raw(4, 3, () => [0, 0, 0], 20))).toBeNull();
  });

  it("encodes a valid PNG whose pixels match", () => {
    const f = parseRawScreencap(raw(3, 2, (x, y) => [x * 10, y * 20, 7]))!;
    const png = encodePng(f);
    expect([...png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(png.subarray(12, 16).toString("ascii")).toBe("IHDR");
    expect(png.readUInt32BE(16)).toBe(3);
    expect(png.readUInt32BE(20)).toBe(2);
    const idatAt = png.indexOf("IDAT");
    const len = png.readUInt32BE(idatAt - 4);
    const scan = inflateSync(png.subarray(idatAt + 4, idatAt + 4 + len));
    // Row 1: filter byte then RGB for x = 0..2.
    expect([...scan.subarray(10, 20)]).toEqual([0, 0, 20, 7, 10, 20, 7, 20, 20, 7]);
  });
});

describe("observe with raw capture and dump cache", () => {
  let dir = "";
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("reuses the UI dump while pixels below the status bar are unchanged, and never after input", async () => {
    dir = mkdtempSync(join(tmpdir(), "raw-"));
    let screen = "A";
    let clock = "9:41";
    let dumps = 0;
    const W = 20;
    const H = 40;
    const exec: AdbExec = async (args): Promise<AdbResult> => {
      const r = (out: Buffer | string): AdbResult => ({ code: 0, stdout: Buffer.isBuffer(out) ? out : Buffer.from(out), stderr: "", timedOut: false });
      const cmd = args.slice(2).join(" ");
      if (cmd === "exec-out screencap") {
        // Row 0 (status bar) encodes the clock; the rest encodes the screen.
        return r(raw(W, H, (_x, y) => (y === 0 ? [clock.charCodeAt(3), 0, 0] : [screen.charCodeAt(0), 0, 0])));
      }
      if (cmd.startsWith("exec-out uiautomator")) {
        dumps++;
        return r(`<hierarchy><node text="${screen}" class="android.widget.TextView" package="com.example" resource-id="" content-desc="" bounds="[0,0][20,40]" /></hierarchy>`);
      }
      if (cmd === "shell wm size") return r("Physical size: 20x40");
      if (cmd.startsWith("shell input")) {
        screen = "B";
        return r("");
      }
      return { code: 1, stdout: Buffer.alloc(0), stderr: "", timedOut: false };
    };
    const owner = { kind: "room" as const, id: "r" };
    const a = new AndroidAdapter({ adb: exec, serial: () => "S1", stateDir: dir });
    await a.acquireOwnership(owner);

    const first = await a.observe(owner);
    clock = "9:42"; // status bar changes: still a cache hit
    const second = await a.observe(owner);
    expect(first.ok && second.ok && first.value.fingerprint === second.value.fingerprint).toBe(true);
    expect(dumps).toBe(1);
    expect(a.dumpCacheHits).toBe(1);
    expect(second.ok && second.value.screenshot[0]).toBe(0x89);
    expect(second.ok && second.value.screenSize).toEqual({ width: 20, height: 40 });

    await a.tap(owner, { x: 1, y: 1 });
    const third = await a.observe(owner);
    expect(dumps).toBe(2);
    expect(third.ok && first.ok && third.value.fingerprint !== first.value.fingerprint).toBe(true);
    expect(third.ok && third.value.uiSummary).toBe("TextView:B");
  });
});
