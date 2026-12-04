import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ProofRecord } from "./models.js";
import { ProofStore, projectProof } from "./proof.js";

const img = (s: string) => new TextEncoder().encode(s);
const record: ProofRecord = {
  requestId: "req-1",
  description: "Tap at (10, 20)",
  before: { screenshot: img("BEFORE-ORIGINAL"), uiSummary: "Cell:Battery", fingerprint: "a", timestamp: 100 },
  after: { screenshot: img("AFTER-ORIGINAL"), uiSummary: "Battery page", fingerprint: "b", timestamp: 250 },
  timestamp: 100,
  result: "succeeded",
  elapsedMs: 150,
};
const blurrer = { blur: async (b: Uint8Array) => img(`blurred:${b.length}`) };
const originals = [Buffer.from("BEFORE-ORIGINAL").toString("base64"), Buffer.from("AFTER-ORIGINAL").toString("base64")];

let dir: string;
afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));

describe("projectProof", () => {
  it("defaults to result only", async () => {
    const p = await projectProof(record, undefined, blurrer);
    expect(p).toMatchObject({ visibility: "result-only", result: "succeeded" });
    expect(p.beforeImage).toBeUndefined();
  });

  it("never includes the original bytes when blurred, and falls back to result only without a blurrer", async () => {
    const blurred = await projectProof(record, "blurred", blurrer);
    expect(blurred.visibility).toBe("blurred");
    expect(JSON.stringify(blurred)).not.toContain(originals[0]);
    expect(JSON.stringify(blurred)).not.toContain(originals[1]);
    const noBlur = await projectProof(record, "blurred", null);
    expect(noBlur.visibility).toBe("result-only");
    const failing = await projectProof(record, "blurred", { blur: async () => { throw new Error("x"); } });
    expect(failing.beforeImage).toBeUndefined();
  });

  it("includes originals only for full", async () => {
    const p = await projectProof(record, "full", null);
    expect([p.beforeImage, p.afterImage]).toEqual(originals);
  });
});

describe("ProofStore", () => {
  it("round-trips records with private permissions", async () => {
    dir = mkdtempSync(join(tmpdir(), "proof-"));
    const store = new ProofStore(join(dir, "proof"));
    await store.save(record);
    await store.save({ ...record, requestId: "req-2", timestamp: 500, before: null, after: null, result: "failed", elapsedMs: null });
    expect(await store.load("req-1")).toEqual(record);
    expect((await store.list()).map((r) => r.requestId)).toEqual(["req-2", "req-1"]);
    const pdir = join(dir, "proof");
    expect((statSync(pdir).mode & 0o777).toString(8)).toBe("700");
    for (const f of readdirSync(pdir)) expect((statSync(join(pdir, f)).mode & 0o777).toString(8)).toBe("600");
  });

  it("rejects path-like ids", async () => {
    dir = mkdtempSync(join(tmpdir(), "proof-"));
    await expect(new ProofStore(dir).save({ ...record, requestId: "../x" })).rejects.toThrow();
    expect(await new ProofStore(dir).load("../x")).toBeNull();
  });
});

describe("ProofStore retention", () => {
  it("prunes old records with their images, reports usage, and clears", async () => {
    dir = mkdtempSync(join(tmpdir(), "proof-"));
    const store = new ProofStore(dir);
    await store.save({ ...record, requestId: "old", timestamp: 1_000 });
    await store.save({ ...record, requestId: "new", timestamp: 5_000 });
    expect((await store.usage()).count).toBe(2);
    expect(await store.prune(2_000)).toBe(1);
    expect(readdirSync(dir).sort()).toEqual(["new.after.img", "new.before.img", "new.json"]);
    const u = await store.usage();
    expect(u.count).toBe(1);
    expect(u.bytes).toBeGreaterThan(0);
    await store.clear();
    expect(readdirSync(dir)).toEqual([]);
    expect(await store.list()).toEqual([]);
  });
});
