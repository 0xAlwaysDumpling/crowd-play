import { describe, expect, it } from "vitest";
import { latestOf } from "./controller.js";

type F = { data: Uint8Array; timestamp: number };

function source(frames: F[], delayMs = 0) {
  let unsubscribed = false;
  return {
    get unsubscribed() {
      return unsubscribed;
    },
    subscribe(fn: (f: F) => void) {
      const timers = frames.map((f, i) => setTimeout(() => !unsubscribed && fn(f), delayMs + i));
      return () => {
        unsubscribed = true;
        for (const t of timers) clearTimeout(t);
      };
    },
  };
}

describe("latestOf", () => {
  it("keeps the newest frame and unsubscribes", async () => {
    const src = source([
      { data: new Uint8Array([1]), timestamp: 10 },
      { data: new Uint8Array([3]), timestamp: 30 },
      { data: new Uint8Array([2]), timestamp: 20 },
    ]);
    const f = await latestOf(src, 500);
    expect(f?.timestamp).toBe(30);
    expect(src.unsubscribed).toBe(true);
  });

  it("resolves null without throwing when no frame arrives in time", async () => {
    const src = source([]);
    await expect(latestOf(src, 30)).resolves.toBeNull();
    expect(src.unsubscribed).toBe(true);
  });
});
