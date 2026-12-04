import { Readable } from "node:stream";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { FakeClock, FakeDeviceAdapter, type OwnerIdentity, systemClock } from "@phone-harness/adapter-contract";
import {
  AdmissionController,
  Coordinator,
  DEFAULT_SETTINGS,
  InMemoryMarkerStore,
  PolicyEngine,
  RoomHolds,
  type RoomTheme,
  type Settings,
} from "@phone-harness/core";
import { DEFAULT_REACTIONS, RoomServer, SWIPE_NIGHT_REACTIONS, normalizeReaction, reactionAllowed } from "./server.js";
/**
 * Property 2 drives the private router directly (no port), like chat.reactions-theme.test.ts.
 * Each run builds a fresh room, sets the theme, and sends a sequence of reactions; the clock
 * moves past the 1 s chat limit before each send so only the whitelist decides the outcome.
 * The oracle is written out here (literal sets, bare heart maps to the emoji heart) rather than
 * reusing the server's constants.
 */
const HEART = "\u2764";
const HEART_EMOJI = "\u2764\uFE0F";
const ORACLE: Record<RoomTheme, readonly string[]> = {
  default: ["😂", "👏", "😱", "🔥"],
  "swipe-night": [HEART_EMOJI, "🚩", "😂", "🙈"],
};
const oracleNormalize = (g: string) => (g === HEART ? HEART_EMOJI : g);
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
const themeArb = fc.constantFrom<RoomTheme>("default", "swipe-night");
/** Known glyphs, near misses (padding, extra selectors, doubles, skin tones), and arbitrary strings. */
const known = [...DEFAULT_REACTIONS, ...SWIPE_NIGHT_REACTIONS, HEART];
const glyphArb = fc.oneof(
  { weight: 4, arbitrary: fc.constantFrom(...known) },
  {
    weight: 2,
    arbitrary: fc
      .tuple(fc.constantFrom(...known), fc.constantFrom(" ", "\uFE0F", "\uFE0E", "\u200D", "🏽", HEART))
      .chain(([g, extra]) => fc.constantFrom(g + extra, extra + g, g + g)),
  },
  { weight: 1, arbitrary: fc.constantFrom("", "\uFE0F", "❣", "💔", "🖤", "♥", "\u2764\uFE0E") },
  { weight: 1, arbitrary: fc.string({ maxLength: 4, unit: "grapheme" }) },
);
describe("Feature: swipe-night, Property 2: Theme-dependent reaction whitelist", () => {
  it("reactionAllowed is membership of the normalized glyph in the theme's set", () => {
    fc.assert(
      fc.property(themeArb, glyphArb, (theme, glyph) => {
        expect(reactionAllowed(theme, glyph)).toBe(ORACLE[theme].includes(oracleNormalize(glyph)));
        expect(normalizeReaction(glyph)).toBe(oracleNormalize(glyph));
      }),
      { numRuns: 500 },
    );
  });
  it("/chat accepts a reaction iff it is in the current theme's set, posting one normalized entry; rejects post nothing", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.tuple(themeArb, glyphArb), { minLength: 1, maxLength: 6 }), async (sends) => {
        const clock = new FakeClock(1_000_000);
        const s = { current: { ...DEFAULT_SETTINGS, chatMute: false } as Settings };
        const rs = await setup(clock, s);
        const base = new URL(rs.startRoom("https://example.test")).pathname;
        const join = JSON.parse((await call(rs, `${base}/join`, { name: "Ana" })).body);
        const headers = { "x-viewer-key": join.viewerKey as string };
        const expected: string[] = [];
        for (const [theme, glyph] of sends) {
          // The theme is read at request time, so changing it between sends applies immediately.
          s.current = { ...s.current, roomTheme: theme };
          clock.advance(1_000);
          const before = rs.chatEntries().length;
          const res = await call(rs, `${base}/chat`, { kind: "reaction", text: glyph }, headers);
          const normalized = oracleNormalize(glyph);
          if (ORACLE[theme].includes(normalized)) {
            expect(res.status).toBe(200);
            expect(JSON.parse(res.body).entry).toMatchObject({ kind: "reaction", text: normalized });
            expected.push(normalized);
          } else {
            expect(res.status).toBe(400);
            expect(JSON.parse(res.body)).toEqual({ error: "That message is not valid." });
            expect(rs.chatEntries()).toHaveLength(before);
          }
        }
        // Bare and emoji hearts are stored as the single form U+2764 U+FE0F.
        expect(rs.chatEntries().map((e) => e.text)).toEqual(expected);
        expect(rs.chatEntries().some((e) => e.text === HEART)).toBe(false);
        await rs.endRoom();
        await rs.close();
        server = null;
      }),
      { numRuns: 100 },
    );
  });
});
