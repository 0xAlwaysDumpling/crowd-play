import { describe, expect, it, vi } from "vitest";
import { ShotStore, shotFileName } from "./shots";

function store(capture: () => Promise<Blob | null> = async () => new Blob(["png-bytes"], { type: "image/png" })) {
  const notify = vi.fn(async (...args: unknown[]) => {
    // The notice carries nothing: no image, no data.
    expect(args).toEqual([]);
  });
  const revoked: string[] = [];
  let n = 0;
  const s = new ShotStore({ capture, notify, createUrl: () => `blob:shot-${++n}`, revokeUrl: (u) => revoked.push(u), now: () => 1_000 + n });
  return { s, notify, revoked };
}

describe("ShotStore (useShots)", () => {
  it("adds a captured shot, newest first, and tells the room without sending image data", async () => {
    const { s, notify } = store();
    const seen: number[] = [];
    s.subscribe(() => seen.push(s.list().length));
    const a = await s.take(true);
    const b = await s.take(true);
    expect(a.ok && b.ok).toBe(true);
    expect(s.list().map((x) => x.url)).toEqual(["blob:shot-2", "blob:shot-1"]);
    expect(notify).toHaveBeenCalledTimes(2);
    expect(seen).toEqual([1, 2]);
  });

  it("does nothing while the host does not allow screenshots", async () => {
    const capture = vi.fn(async () => new Blob(["x"]));
    const { s, notify } = store(capture);
    const r = await s.take(false);
    expect(r.ok).toBe(false);
    expect(capture).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(s.list()).toEqual([]);
  });

  it("reports a failed capture and does not notify", async () => {
    const { s, notify } = store(async () => null);
    expect(await s.take(true)).toMatchObject({ ok: false });
    const { s: s2, notify: n2 } = store(async () => {
      throw new Error("tainted");
    });
    expect(await s2.take(true)).toMatchObject({ ok: false });
    expect(notify).not.toHaveBeenCalled();
    expect(n2).not.toHaveBeenCalled();
  });

  it("keeps the shot when the room cannot be told", async () => {
    const s = new ShotStore({
      capture: async () => new Blob(["x"]),
      notify: async () => {
        throw new Error("offline");
      },
      createUrl: () => "blob:1",
      revokeUrl: () => {},
      now: () => 0,
    });
    expect((await s.take(true)).ok).toBe(true);
    expect(s.list()).toHaveLength(1);
  });

  it("revokes every blob URL on clear", async () => {
    const { s, revoked } = store();
    await s.take(true);
    await s.take(true);
    s.clear();
    expect(revoked.sort()).toEqual(["blob:shot-1", "blob:shot-2"]);
    expect(s.list()).toEqual([]);
  });

  it("names saved files by capture time", () => {
    expect(shotFileName(new Date(2026, 11, 4, 9, 41, 7).getTime())).toBe("phone-2026-12-04-09-41-07.png");
  });
});
