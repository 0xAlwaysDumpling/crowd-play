/**
 * Proof_Store and Viewer projection (Requirements 9.7 to 9.11, 12.1).
 * Records live under the Host's data directory (0700 directory, 0600 files).
 * Viewers get only what Proof_Visibility allows; for "blurred" and "result-only"
 * the unblurred screenshot bytes never enter the Viewer payload.
 */
import { chmod, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Observation } from "@phone-harness/adapter-contract";
import type { ActionResult, ProofRecord, ProofVisibility } from "./models.js";
import { DEFAULT_PROOF_VISIBILITY } from "./models.js";

/** Produces a blurred copy of an encoded screenshot. */
export interface ImageBlurrer {
  blur(image: Uint8Array): Promise<Uint8Array>;
}

export interface ViewerProof {
  readonly requestId: string;
  readonly description: string;
  readonly result: ActionResult;
  readonly timestamp: number;
  readonly elapsedMs: number | null;
  readonly visibility: ProofVisibility;
  /** Present only for "full" (originals) and "blurred" (blurred copies). Base64. */
  readonly beforeImage?: string;
  readonly afterImage?: string;
}

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

/**
 * Builds the Viewer payload. If blurring is requested but unavailable or fails, it
 * falls back to result only rather than ever sending the originals.
 */
export async function projectProof(
  record: ProofRecord,
  visibility: ProofVisibility | null | undefined,
  blurrer: ImageBlurrer | null,
): Promise<ViewerProof> {
  const v = visibility ?? DEFAULT_PROOF_VISIBILITY;
  const base = {
    requestId: record.requestId,
    description: record.description,
    result: record.result,
    timestamp: record.timestamp,
    elapsedMs: record.elapsedMs,
  };
  if (v === "result-only") return { ...base, visibility: "result-only" };
  const images = [record.before?.screenshot, record.after?.screenshot];
  if (v === "full") {
    return {
      ...base,
      visibility: "full",
      ...(images[0] ? { beforeImage: b64(images[0]) } : {}),
      ...(images[1] ? { afterImage: b64(images[1]) } : {}),
    };
  }
  if (!blurrer) return { ...base, visibility: "result-only" };
  try {
    const [before, after] = await Promise.all(images.map((img) => (img ? blurrer.blur(img) : Promise.resolve(null))));
    return {
      ...base,
      visibility: "blurred",
      ...(before ? { beforeImage: b64(before) } : {}),
      ...(after ? { afterImage: b64(after) } : {}),
    };
  } catch {
    return { ...base, visibility: "result-only" };
  }
}

interface StoredObservation {
  readonly uiSummary: string;
  readonly fingerprint: string;
  readonly timestamp: number;
  readonly image: string | null;
}

interface StoredRecord {
  readonly requestId: string;
  readonly description: string;
  readonly timestamp: number;
  readonly result: ActionResult;
  readonly elapsedMs: number | null;
  readonly timings?: ProofRecord["timings"];
  readonly before: StoredObservation | null;
  readonly after: StoredObservation | null;
}

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

function toStored(o: Observation | null, image: string | null): StoredObservation | null {
  return o ? { uiSummary: o.uiSummary, fingerprint: o.fingerprint, timestamp: o.timestamp, image } : null;
}

export class ProofStore {
  constructor(private readonly dir: string) {}

  async save(record: ProofRecord): Promise<void> {
    if (!SAFE_ID.test(record.requestId)) throw new Error("invalid request id");
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await chmod(this.dir, 0o700);
    const imageName = (side: "before" | "after", o: Observation | null) =>
      o && o.screenshot.length > 0 ? `${record.requestId}.${side}.img` : null;
    const beforeName = imageName("before", record.before);
    const afterName = imageName("after", record.after);
    if (beforeName && record.before) await this.writePrivate(beforeName, record.before.screenshot);
    if (afterName && record.after) await this.writePrivate(afterName, record.after.screenshot);
    const stored: StoredRecord = {
      requestId: record.requestId,
      description: record.description,
      timestamp: record.timestamp,
      result: record.result,
      elapsedMs: record.elapsedMs,
      ...(record.timings ? { timings: record.timings } : {}),
      before: toStored(record.before, beforeName),
      after: toStored(record.after, afterName),
    };
    await this.writePrivate(`${record.requestId}.json`, Buffer.from(JSON.stringify(stored)));
  }

  async load(requestId: string): Promise<ProofRecord | null> {
    if (!SAFE_ID.test(requestId)) return null;
    let stored: StoredRecord;
    try {
      stored = JSON.parse(await readFile(join(this.dir, `${requestId}.json`), "utf8"));
    } catch {
      return null;
    }
    const restore = async (o: StoredObservation | null): Promise<Observation | null> =>
      o
        ? {
            uiSummary: o.uiSummary,
            fingerprint: o.fingerprint,
            timestamp: o.timestamp,
            screenshot: o.image ? new Uint8Array(await readFile(join(this.dir, o.image))) : new Uint8Array(),
          }
        : null;
    return {
      requestId: stored.requestId,
      description: stored.description,
      timestamp: stored.timestamp,
      result: stored.result,
      elapsedMs: stored.elapsedMs,
      ...(stored.timings ? { timings: stored.timings } : {}),
      before: await restore(stored.before),
      after: await restore(stored.after),
    };
  }

  /** Newest first. */
  async list(limit = 100): Promise<ProofRecord[]> {
    let names: string[];
    try {
      names = (await readdir(this.dir)).filter((n) => n.endsWith(".json"));
    } catch {
      return [];
    }
    const records = (await Promise.all(names.map((n) => this.load(n.slice(0, -5))))).filter((r): r is ProofRecord => r !== null);
    return records.sort((a, b) => b.timestamp - a.timestamp).slice(0, limit);
  }

  /** Deletes records (and their images) older than the cutoff time. Returns how many were deleted. */
  async prune(olderThan: number): Promise<number> {
    let deleted = 0;
    for (const name of await this.jsonNames()) {
      const r = await this.load(name.slice(0, -5));
      if (r && r.timestamp < olderThan) {
        await this.remove(r.requestId);
        deleted++;
      }
    }
    return deleted;
  }

  /** Deletes every record and image. */
  async clear(): Promise<void> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return;
    }
    await Promise.all(names.filter((n) => /\.(json|img|tmp)$/.test(n)).map((n) => rm(join(this.dir, n), { force: true })));
  }

  /** How many records are stored and how many bytes they take, images included. */
  async usage(): Promise<{ count: number; bytes: number }> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return { count: 0, bytes: 0 };
    }
    const sizes = await Promise.all(names.map((n) => stat(join(this.dir, n)).then((s) => s.size, () => 0)));
    return { count: names.filter((n) => n.endsWith(".json")).length, bytes: sizes.reduce((a, b) => a + b, 0) };
  }

  private async remove(requestId: string): Promise<void> {
    if (!SAFE_ID.test(requestId)) return;
    await Promise.all([".json", ".before.img", ".after.img"].map((ext) => rm(join(this.dir, requestId + ext), { force: true })));
  }

  private async jsonNames(): Promise<string[]> {
    try {
      return (await readdir(this.dir)).filter((n) => n.endsWith(".json"));
    } catch {
      return [];
    }
  }

  private async writePrivate(name: string, data: Uint8Array): Promise<void> {
    const tmp = join(this.dir, `${name}.tmp`);
    await writeFile(tmp, data, { mode: 0o600 });
    await rename(tmp, join(this.dir, name));
  }
}
