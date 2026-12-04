import { describe, expect, it } from "vitest";
import type { Frame, FrameSource } from "@phone-harness/adapter-contract";
import { NO_LATEST_FRAME, latestOf, toLatestFrame } from "./controller.js";

/** A FrameSource that delivers the given frames (synchronously or on a timer) and records unsubscribes. */
function fakeSource(frames: Frame[], opts: { sync?: boolean; throws?: boolean } = {}) {
  let subscribers = 0;
  const source: FrameSource = {
    subscribe(onFrame) {
      if (opts.throws) throw new Error("stream down");
      subscribers++;
      if (opts.sync) frames.forEach(onFrame);
      else setTimeout(() => frames.forEach(onFrame), 5);
      return () => void subscribers--;
    },
  };
  return { source, subscribers: () => subscribers };
}

const frame = (timestamp: number, bytes = [1, 2, 3]): Frame => ({ data: new Uint8Array(bytes), timestamp });

describe("latestOf", () => {
  it("keeps the highest-timestamp frame and unsubscribes", async () => {
    const f = fakeSource([frame(20), frame(50), frame(30)]);
    expect((await latestOf(f.source))?.timestamp).toBe(50);
    expect(f.subscribers()).toBe(0);
  });

  it("handles frames delivered before subscribe returns", async () => {
    const f = fakeSource([frame(7)], { sync: true });
    expect((await latestOf(f.source))?.timestamp).toBe(7);
    expect(f.subscribers()).toBe(0);
  });

  it("resolves null when no frame arrives, or the source throws", async () => {
    const f = fakeSource([]);
    expect(await latestOf(f.source, { timeoutMs: 30 })).toBeNull();
    expect(f.subscribers()).toBe(0);
    expect(await latestOf(fakeSource([], { throws: true }).source)).toBeNull();
  });
});

describe("toLatestFrame", () => {
  it("encodes the frame as a data: URL with its capture time", () => {
    expect(toLatestFrame(frame(42, [0xff, 0xd8]))).toEqual({ dataUrl: "data:image/jpeg;base64,/9g=", capturedAt: 42 });
    expect(toLatestFrame({ ...frame(1), mimeType: "image/png" }).dataUrl).toMatch(/^data:image\/png;base64,/);
  });

  it("returns the empty result for no frame", () => {
    expect(toLatestFrame(null)).toEqual(NO_LATEST_FRAME);
    expect(NO_LATEST_FRAME).toEqual({ dataUrl: null, capturedAt: null });
  });
});
