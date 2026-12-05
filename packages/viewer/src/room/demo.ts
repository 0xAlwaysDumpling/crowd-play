// Preview mode for the friends' page: open the dev server with ?demo=1 to see the room
// without a running Host. It feeds sample state, chat and actions through the same Room
// interface the live page uses. Options (all optional):
//   turn=mine|other|anyone  join=1  swipe=1  muted=1  shots=0  ai=0  tab=controls|chat|shots
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MAX_PENDING, type Room, type SendResult, useRoomLists } from "./useRoom";
import { isSwipeOnly } from "./stream";
import type { ActionParams, ChatEntry, Lobby, Person, RoomRules, ViewerState } from "./types";

export function isDemo(search: string = location.search): boolean {
  return new URLSearchParams(search).has("demo");
}

const SIZE = { width: 390, height: 844 };
const ME: Person = { id: "me", name: "Sam" };
const MAYA: Person = { id: "maya", name: "Maya" };
const LEO: Person = { id: "leo", name: "Leo" };
const AVA: Person = { id: "ava", name: "Ava" };
const KAI: Person = { id: "kai", name: "Kai" };
const OTHERS = [MAYA, LEO, AVA, KAI];
const TURN_MS = 30_000;

function settingsScreen(): string {
  const rows = (ys: number, items: [string, string, string][]) =>
    items
      .map(
        ([color, label, value], i) =>
          `<rect x="18" y="${ys + i * 46}" width="354" height="46" fill="#fff"/>` +
          `<rect x="32" y="${ys + i * 46 + 9}" width="28" height="28" rx="7" fill="${color}"/>` +
          `<text x="74" y="${ys + i * 46 + 29}" font-size="17">${label}</text>` +
          `<text x="356" y="${ys + i * 46 + 29}" font-size="17" fill="#8e8e93" text-anchor="end">${value} ›</text>` +
          (i < items.length - 1 ? `<rect x="74" y="${ys + i * 46 + 45.5}" width="298" height="0.6" fill="#d1d1d6"/>` : ""),
      )
      .join("");
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 390 844" font-family="-apple-system,Helvetica,Arial,sans-serif">` +
    `<rect width="390" height="844" fill="#f2f2f7"/>` +
    `<rect x="135" y="11" width="120" height="34" rx="17" fill="#000"/>` +
    `<text x="40" y="34" font-size="16" font-weight="600">9:41</text><text x="352" y="34" font-size="14" font-weight="600" text-anchor="end">●●● 100%</text>` +
    `<text x="20" y="108" font-size="34" font-weight="700">Settings</text>` +
    `<rect x="18" y="128" width="354" height="184" rx="12" fill="#fff"/>` +
    rows(128, [
      ["#ff9500", "Airplane Mode", ""],
      ["#007aff", "Wi‑Fi", "Home"],
      ["#007aff", "Bluetooth", "On"],
      ["#34c759", "Cellular", ""],
    ]) +
    `<rect x="18" y="332" width="354" height="230" rx="12" fill="#fff"/>` +
    rows(332, [
      ["#ff3b30", "Notifications", ""],
      ["#ff2d55", "Sounds &amp; Haptics", ""],
      ["#5856d6", "Focus", ""],
      ["#5856d6", "Screen Time", ""],
      ["#8e8e93", "General", ""],
    ]) +
    `</svg>`
  );
}

function datingScreen(): string {
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 390 844" font-family="-apple-system,Helvetica,Arial,sans-serif">` +
    `<defs><linearGradient id="g" x1="0" y1="0" x2="0.6" y2="1"><stop offset="0" stop-color="#f6c177"/><stop offset="0.55" stop-color="#e8505b"/><stop offset="1" stop-color="#6b2d5c"/></linearGradient>` +
    `<linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.75"/></linearGradient><clipPath id="c"><rect x="14" y="110" width="362" height="600" rx="22"/></clipPath></defs>` +
    `<rect width="390" height="844" fill="#fff"/>` +
    `<circle cx="34" cy="74" r="14" fill="#eee"/><circle cx="356" cy="74" r="14" fill="#eee"/>` +
    `<text x="195" y="82" font-size="24" font-weight="800" fill="#e8505b" text-anchor="middle" letter-spacing="-0.7">kindling</text>` +
    `<g clip-path="url(#c)"><rect x="14" y="110" width="362" height="600" rx="22" fill="url(#g)"/>` +
    `<circle cx="195" cy="260" r="92" fill="#ffe3a3" opacity="0.9"/>` +
    `<path d="M-20 520 Q195 300 410 520 V710 H-20Z" fill="#3b1d3f" opacity="0.55"/>` +
    `<circle cx="195" cy="420" r="32" fill="#2a1330"/><path d="M135 560 Q135 450 195 450 Q255 450 255 560Z" fill="#2a1330"/>` +
    `<rect x="14" y="520" width="362" height="190" rx="22" fill="url(#s)"/>` +
    `<text x="34" y="610" font-size="30" font-weight="700" fill="#fff">Jordan <tspan font-weight="300">29</tspan></text>` +
    `<text x="34" y="640" font-size="14" fill="#fff" opacity="0.9">Climbs on weekends. Will judge your coffee order.</text>` +
    `<rect x="34" y="656" width="104" height="28" rx="14" fill="#fff" opacity="0.22"/><text x="86" y="675" font-size="13" fill="#fff" text-anchor="middle">3 miles away</text>` +
    `<rect x="146" y="656" width="96" height="28" rx="14" fill="#fff" opacity="0.22"/><text x="194" y="675" font-size="13" fill="#fff" text-anchor="middle">Bouldering</text></g>` +
    `<g font-size="24" font-weight="700" text-anchor="middle"><circle cx="110" cy="770" r="22" fill="#fff" stroke="#eee"/><text x="110" y="778" fill="#f5a623">↺</text>` +
    `<circle cx="165" cy="770" r="27" fill="#fff" stroke="#eee"/><text x="165" y="778" fill="#e8505b">✕</text>` +
    `<circle cx="225" cy="770" r="22" fill="#fff" stroke="#eee"/><text x="225" y="778" fill="#3b82f6">★</text>` +
    `<circle cx="280" cy="770" r="27" fill="#fff" stroke="#eee"/><text x="280" y="778" fill="#3ddc84">♥</text></g>` +
    `</svg>`
  );
}

const svgUrl = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

export function useDemoRoom(): Room {
  const params = useMemo(() => new URLSearchParams(location.search), []);
  const swipe = params.has("swipe");
  const turnParam = params.get("turn") ?? "mine";
  const rules: RoomRules = useMemo(
    () => ({
      allowedActions: swipe ? ["swipe"] : params.get("ai") === "0" ? ["tap", "swipe", "text"] : ["tap", "swipe", "text", "agent-task"],
      proofVisibility: "result-only",
      turnDurationMs: swipe ? 20_000 : TURN_MS,
      admissionMode: turnParam === "anyone" ? "anarchy" : "turn",
      aiEnabled: params.get("ai") !== "0" && !swipe,
      screenshotPermission: params.get("shots") !== "0" && !swipe,
      chatMute: params.has("muted"),
    }),
    [params, swipe, turnParam],
  );
  const [joined, setJoined] = useState(!params.has("join"));
  const [pending, setPending] = useState(0);
  const [turnEndsAt, setTurnEndsAt] = useState(() => Date.now() + 18_000);
  const lists = useRoomLists(joined ? ME.id : null);
  const { addChat, addAction } = lists;
  const seq = useRef(0);

  const say = useCallback(
    (who: Person, kind: ChatEntry["kind"], text: string, at = Date.now()) => {
      const n = ++seq.current;
      addChat({ id: `d${n}`, seq: n, at, kind, viewerId: who.id, name: who.name, text });
    },
    [addChat],
  );

  // Sample history, as if the friend joined a few minutes in.
  useEffect(() => {
    if (seq.current > 0) return;
    const t = Date.now() - 4 * 60_000;
    if (swipe) {
      addAction({ id: "a1", at: t, by: "Maya", mine: false, description: "Swipe from (312, 422) to (78, 422)", result: "succeeded" });
      say(AVA, "message", "NO not sam, sam had a sailboat", t + 20_000);
      say(LEO, "message", "my turn. jordan climbs, johnny climbs. it's fate", t + 60_000);
      addAction({ id: "a2", at: t + 80_000, by: "Leo", mine: false, description: "Swipe from (78, 422) to (312, 422)", result: "succeeded" });
      say(MAYA, "message", '"will judge your coffee order" is a red flag', t + 100_000);
      say(ME, "message", "if it's a match I'm writing the first message", t + 140_000);
    } else {
      addAction({ id: "a1", at: t, by: "Maya", mine: false, description: "Tap at (90, 590)", result: "succeeded" });
      say(LEO, "message", "ok now open wifi and switch it off 😈", t + 20_000);
      say(MAYA, "message", "on it", t + 40_000);
      addAction({ id: "a2", at: t + 60_000, by: "Maya", mine: false, description: "Tap at (90, 196)", result: "succeeded" });
      say(AVA, "message", "johnny is going to be so mad", t + 90_000);
      say(AVA, "notice", "Ava saved a screenshot", t + 120_000);
      say(ME, "message", "I'm next, don't touch anything", t + 150_000);
      say(LEO, "reaction", "😂", Date.now() - 5000);
      say(MAYA, "message", "too late 🙈", Date.now() - 2000);
    }
  }, [addAction, say, swipe]);

  // The turn timer loops so the countdown keeps moving.
  useEffect(() => {
    const t = window.setInterval(() => setTurnEndsAt((e) => (e <= Date.now() ? Date.now() + rules.turnDurationMs : e)), 500);
    return () => window.clearInterval(t);
  }, [rules.turnDurationMs]);

  const mine = turnParam !== "other";
  const people = joined ? [...OTHERS, ME] : OTHERS;
  const state: ViewerState | null = joined
    ? {
        viewerId: ME.id,
        mode: rules.admissionMode,
        yourTurn: mine,
        queuePosition: mine ? -1 : 0,
        blocked: null,
        fingerprint: "demo",
        screenSize: SIZE,
        allowed: rules.allowedActions,
        phoneName: swipe ? "Johnny's phone" : "Johnny's iPhone",
        viewers: people,
        turn: { holder: mine ? ME : MAYA, queue: mine ? [MAYA, LEO, AVA, KAI] : [ME, LEO, AVA, KAI], durationMs: rules.turnDurationMs, remainingMs: null },
      }
    : null;
  const lobby: Lobby = { phoneName: swipe ? "Johnny's phone" : "Johnny's iPhone", viewers: OTHERS.length, names: OTHERS.map((p) => p.name), rules };

  const act = useCallback(
    async (p: ActionParams) => {
      // Like the real room: an AI question goes to chat as it is sent.
      if (p.kind === "agent-task") addChat({ id: `ask${Date.now()}`, seq: Date.now(), at: Date.now(), kind: "ai", viewerId: ME.id, name: ME.name, text: p.instruction });
      setPending((n) => n + 1);
      await new Promise((r) => window.setTimeout(r, 700));
      const description =
        p.kind === "tap"
          ? `Tap at (${p.point.x}, ${p.point.y})`
          : p.kind === "swipe"
            ? `Swipe from (${p.from.x}, ${p.from.y}) to (${p.to.x}, ${p.to.y})`
            : p.kind === "text"
              ? `Type "${p.value}"`
              : `Ask AI "${p.instruction}" → Tap at (120, 340)`;
      addAction({ id: `m${Date.now()}`, at: Date.now(), by: ME.name, mine: true, description, result: "succeeded" });
      setPending((n) => n - 1);
      return "done" as const;
    },
    [addAction, addChat],
  );

  const lastSend = useRef(0);
  const sendChat = useCallback(
    async (kind: "message" | "reaction", text: string): Promise<SendResult> => {
      if (rules.chatMute) return { ok: false, error: "The host turned chat off." };
      if (Date.now() - lastSend.current < 1000) return { ok: false, error: "Slow down a little." };
      if (kind === "message" && (text.trim().length === 0 || [...text.trim()].length > 300)) return { ok: false, error: "Messages can be up to 300 characters." };
      lastSend.current = Date.now();
      say(ME, kind, kind === "message" ? text.trim() : text);
      return { ok: true };
    },
    [rules.chatMute, say],
  );

  return {
    connection: joined ? "live" : "lobby",
    error: null,
    state,
    rules,
    lobby,
    me: joined ? ME.id : null,
    chat: lists.chat,
    actions: lists.actions,
    unread: lists.unread,
    setChatVisible: lists.setChatVisible,
    turnEndsAt: rules.admissionMode === "turn" ? turnEndsAt : null,
    busy: pending > 0,
    pending,
    streamUrl: svgUrl(swipe || isSwipeOnly(rules.allowedActions) ? datingScreen() : settingsScreen()),
    canAct: joined && mine && pending < MAX_PENDING,
    allows: (k) => rules.allowedActions.includes(k),
    savedName: "Sam",
    join: async () => setJoined(true),
    act,
    reopenStream: () => {},
    sendChat,
    notifyShotSaved: async () => say(ME, "notice", "Sam saved a screenshot"),
  };
}
