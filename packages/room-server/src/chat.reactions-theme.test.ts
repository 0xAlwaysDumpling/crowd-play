import { Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { FakeClock, FakeDeviceAdapter, type OwnerIdentity, systemClock } from "@phone-harness/adapter-contract";
import {
  AdmissionController,
  Coordinator,
  DEFAULT_SETTINGS,
  InMemoryMarkerStore,
  PolicyEngine,
  RoomHolds,
  type Settings,
} from "@phone-harness/core";
import {
  DEFAULT_REACTIONS,
  RoomServer,
  SUPPORTED_REACTIONS,
  SWIPE_NIGHT_REACTIONS,
  normalizeReaction,
  reactionAllowed,
} from "./server.js";
/** Swipe-night Requirement 3.1 to 3.3, 3.6 and 2.8: the reaction set follows the room theme. */
const HEART = "\u2764";
const HEART_EMOJI = "\u2764\uFE0F";
const owner: OwnerIdentity = { kind: "room", id: "r1" };
let server: RoomServer | null = null;
afterEach(async () => {
  await server?.close();
  server = null;
});
async function setup(clock: FakeClock, s: { current: Settings }) {
  const adapter = new FakeDeviceAdapter({
    clock: systemClock,
    commandOutcome: () => ({ confirmation: "confirmed", nextScreen: { fingerprint: "s1", uiSummary: "" } }),
  });
  const holds = new RoomHolds(adapter, owner, new InMemoryMarkerStore(), Date.now);
  await holds.acquire();
  const admission = new AdmissionController(systemClock, 30_000);
  const ref: { rs?: RoomServer } = {};
  const coordinator = new Coordinator({
    adapter,
    room: owner,
    holds,
    policy: new PolicyEngine(adapter, owner, () => s.current),
    admission,
    proofs: { save: async () => {} },
    clock: systemClock,
    onEvent: (e) => ref.rs?.handleCoordinatorEvent(e),
  });
  const rs = new RoomServer({
    coordinator,
    admission,
    holds,
    frames: async () => null,
    settings: () => s.current,
    exposure: { reachabilityToken: () => "probe-token", endRoom: async () => null },
    clock,
  });
  ref.rs = rs;
  server = rs;
  return rs;
}
interface FakeRes {
  status: number;
  body: string;
  headersSent: boolean;
  writeHead(status: number): FakeRes;
  write(chunk: string): boolean;
  end(chunk?: string): void;
  on(): FakeRes;
}
function fakeRes(): FakeRes {
  const r: FakeRes = {
    status: 0,
    body: "",
    headersSent: false,
    writeHead(status) {
      r.status = status;
      r.headersSent = true;
      return r;
    },
    write(chunk) {
      r.body += chunk;
      return true;
    },
    end(chunk) {
      if (chunk) r.body += chunk;
    },
    on: () => r,
  };
  return r;
}
async function call(rs: RoomServer, path: string, body: unknown, headers: Record<string, string> = {}): Promise<FakeRes> {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
    method: "POST",
    url: path,
    headers: { "content-type": "application/json", ...headers },
  });
  const res = fakeRes();
  await (rs as unknown as { route(q: unknown, s: unknown): Promise<void> }).route(req, res);
  return res;
}
describe("Feature: swipe-night, theme-dependent reactions", () => {
  it("defines the two sets and keeps SUPPORTED_REACTIONS as the default set", () => {
    expect(SUPPORTED_REACTIONS).toBe(DEFAULT_REACTIONS);
    expect([...DEFAULT_REACTIONS]).toEqual(["😂", "👏", "😱", "🔥"]);
    expect([...SWIPE_NIGHT_REACTIONS]).toEqual([HEART_EMOJI, "🚩", "😂", "🙈"]);
  });
  it("normalizes only the heart", () => {
    expect(normalizeReaction(HEART)).toBe(HEART_EMOJI);
    expect(normalizeReaction(HEART_EMOJI)).toBe(HEART_EMOJI);
    expect(normalizeReaction("🔥")).toBe("🔥");
    expect(normalizeReaction(" " + HEART)).toBe(" " + HEART);
  });
  it("checks membership against the theme's set", () => {
    for (const g of DEFAULT_REACTIONS) expect(reactionAllowed("default", g)).toBe(true);
    for (const g of [HEART, HEART_EMOJI, "🚩", "🙈"]) expect(reactionAllowed("default", g)).toBe(false);
    for (const g of [HEART, HEART_EMOJI, "🚩", "😂", "🙈"]) expect(reactionAllowed("swipe-night", g)).toBe(true);
    for (const g of ["👏", "😱", "🔥", "🙈🙈", "🚩\uFE0F", ""]) expect(reactionAllowed("swipe-night", g)).toBe(false);
  });
  it("/chat follows the current theme, stores the heart in one form, and rejects others with 400", async () => {
    const clock = new FakeClock(1_000_000);
    const s = { current: { ...DEFAULT_SETTINGS, chatMute: false } as Settings };
    const rs = await setup(clock, s);
    const base = new URL(rs.startRoom("https://example.test")).pathname;
    const join = JSON.parse((await call(rs, `${base}/join`, { name: "Ana" })).body);
    const headers = { "x-viewer-key": join.viewerKey as string };
    const react = async (text: string) => {
      clock.advance(1_000);
      return call(rs, `${base}/chat`, { kind: "reaction", text }, headers);
    };
    // Default theme: the heart is refused and posts nothing.
    expect((await react(HEART_EMOJI)).status).toBe(400);
    expect((await react("🔥")).status).toBe(200);
    expect(rs.chatEntries()).toHaveLength(1);
    // The host switches theme; the next request uses the new set (Req 2.8).
    s.current = { ...s.current, roomTheme: "swipe-night" };
    const bare = await react(HEART);
    expect(bare.status).toBe(200);
    expect(JSON.parse(bare.body).entry).toMatchObject({ kind: "reaction", text: HEART_EMOJI });
    const emoji = await react(HEART_EMOJI);
    expect(JSON.parse(emoji.body).entry).toMatchObject({ kind: "reaction", text: HEART_EMOJI });
    const bad = await react("🔥");
    expect(bad.status).toBe(400);
    expect(JSON.parse(bad.body)).toEqual({ error: "That message is not valid." });
    expect(rs.chatEntries().map((e) => e.text)).toEqual(["🔥", HEART_EMOJI, HEART_EMOJI]);
    await rs.endRoom();
  });
});
