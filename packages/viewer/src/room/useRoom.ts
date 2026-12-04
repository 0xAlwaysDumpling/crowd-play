import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChatError, RoomClient, RoomError, roomBase } from "./api";
import { mergeChat, unreadCount } from "./chat";
import { swipeReady as swipeReadyAt } from "./swipe";
import { normalizeTheme } from "./types";
import type { ActionParams, ActivityItem, ChatEntry, ChatErrorReason, ChatSendKind, Lobby, RoomRules, RoomTheme, SwipeMeta, ViewerProof, ViewerState } from "./types";

/** "lobby": not joined yet; the join sheet asks for a name (Requirement 17.1). */
export type Connection = "lobby" | "joining" | "live" | "reconnecting" | "ended" | "error";

/** Outcome of a chat send or shot-saved notice; on failure the UI keeps the typed text (Requirement 16.7). */
export type ChatSendResult = { readonly ok: true } | { readonly ok: false; readonly reason: ChatErrorReason; readonly message: string };

export interface Room {
  readonly connection: Connection;
  readonly error: string | null;
  readonly state: ViewerState | null;
  /** When the current turn ends, in this device's clock (ms since the epoch), or null. */
  readonly turnEndsAt: number | null;
  /** Viewer count and rules for the join sheet; null once joined or before it loads. */
  readonly lobby: Lobby | null;
  readonly activity: readonly ActivityItem[];
  /** The Host's current Room_Rules, from the `rules` event; null until the first one. */
  readonly rules: RoomRules | null;
  /** The Room_Theme from `rules`; `"default"` until the first event or for unknown values (swipe-night Requirement 2.7). */
  readonly theme: RoomTheme;
  /** When the last swipe `result` event arrived, in this device's clock, or null. */
  readonly lastSwipeAt: number | null;
  /** Whether the Swipe_Interval has passed since the last swipe `result` event (swipe-night Requirement 9.4). */
  readonly swipeReady: (now: number) => boolean;
  /** Room_Chat entries, oldest first, deduped by id. */
  readonly chat: readonly ChatEntry[];
  /** Ids of entries this Viewer sent (its messages and its "saved a screenshot" notices). */
  readonly myChatIds: ReadonlySet<number>;
  /** Unread entries from others while the Chat tab is hidden; 0 while it is shown (Requirement 16.5). */
  readonly unread: number;
  readonly busy: boolean;
  /** Changes when the live screen should be reopened. */
  readonly streamUrl: string | null;
  readonly canAct: boolean;
  readonly allows: (kind: ActionParams["kind"]) => boolean;
  /** Joins through the existing `/join` route with the chosen display name (Requirement 17.2). */
  join(name: string): void;
  act(params: ActionParams): Promise<void>;
  lookAgain(): Promise<void>;
  reopenStream(): void;
  /** The UI reports whether the Chat tab is shown; showing it marks all entries read. */
  setChatVisible(visible: boolean): void;
  sendChat(kind: ChatSendKind, text: string): Promise<ChatSendResult>;
  /** Call after the Viewer saves a Viewer_Shot to the device (Requirement 14.5). */
  notifyShotSaved(): Promise<ChatSendResult>;
}

const MAX_ACTIVITY = 20;

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = sessionStorage.getItem(key);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

function saveJson(key: string, value: unknown): void {
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or blocked; the values are only a convenience across reloads.
  }
}

function failure(e: unknown): ChatSendResult {
  if (e instanceof ChatError) return { ok: false, reason: e.reason, message: e.message };
  return { ok: false, reason: "unknown", message: e instanceof Error ? e.message : String(e) };
}

type NewActivity = ActivityItem extends infer T ? (T extends ActivityItem ? Omit<T, "id" | "at"> & { at?: number } : never) : never;

export function useRoom(): Room {
  const client = useMemo(() => new RoomClient(roomBase()), []);
  const nameKey = `vn:${client.base}`;
  // A tab that joined before (key or name kept) goes straight back in without the sheet.
  // The name is kept so a rejoin after the key expires uses it again.
  const [name, setName] = useState<string | null>(() => loadJson<string | null>(nameKey, client.viewerKey ? "" : null));
  const [lobby, setLobby] = useState<Lobby | null>(null);
  const [connection, setConnection] = useState<Connection>(name === null ? "lobby" : "joining");
  const [turnEndsAt, setTurnEndsAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<ViewerState | null>(null);
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [rules, setRules] = useState<RoomRules | null>(null);
  const [chat, setChat] = useState<readonly ChatEntry[]>([]);
  const [lastSwipeAt, setLastSwipeAt] = useState<number | null>(null);
  // Own ids and the read mark survive a reload of this tab, like the Viewer_Key.
  const mineKey = `chat-mine:${client.base}`;
  const readKey = `chat-read:${client.base}`;
  const [myChatIds, setMyChatIds] = useState<ReadonlySet<number>>(() => new Set(loadJson<number[]>(mineKey, [])));
  const [lastReadId, setLastReadId] = useState<number>(() => loadJson<number>(readKey, 0));
  const [chatVisible, setChatVisible] = useState(false);
  const [streamGen, setStreamGen] = useState(0);
  const [joinGen, setJoinGen] = useState(0);
  const nextId = useRef(1);
  const stateRef = useRef<ViewerState | null>(null);
  stateRef.current = state;

  const push = useCallback((item: NewActivity) => {
    const withId = { ...item, at: item.at ?? Date.now(), id: nextId.current++ } as ActivityItem;
    setActivity((a) => [withId, ...a].slice(0, MAX_ACTIVITY));
  }, []);

  useEffect(() => {
    let es: EventSource | null = null;
    let cancelled = false;
    let retry: number | undefined;
    (async () => {
      if (name === null && !client.viewerKey) {
        setConnection("lobby");
        try {
          const l = await client.lobby();
          if (!cancelled) setLobby(l);
        } catch (e) {
          if (!cancelled && e instanceof RoomError && e.status === 404) setConnection("ended");
          // Otherwise the sheet still works without the count and rules.
        }
        return;
      }
      setConnection("joining");
      try {
        await client.join(name || undefined);
      } catch (e) {
        if (cancelled) return;
        if (e instanceof RoomError && e.status === 404) setConnection("ended");
        else if (name) {
          // Back to the sheet with the reason, e.g. "This room is full."
          setError(e instanceof Error ? e.message : String(e));
          setName(null);
        } else {
          setConnection("error");
          setError(e instanceof Error ? e.message : String(e));
        }
        return;
      }
      if (cancelled) return;
      es = new EventSource(client.eventsUrl());
      es.addEventListener("open", () => {
        setConnection("live");
        setError(null);
      });
      es.addEventListener("state", (e) => {
        const s = JSON.parse((e as MessageEvent<string>).data) as ViewerState;
        setState(s);
        setTurnEndsAt(typeof s.turnRemainingMs === "number" ? Date.now() + s.turnRemainingMs : null);
      });
      es.addEventListener("rules", (e) => setRules(JSON.parse((e as MessageEvent<string>).data) as RoomRules));
      es.addEventListener("chat", (e) => {
        const entry = JSON.parse((e as MessageEvent<string>).data) as ChatEntry;
        setChat((c) => mergeChat(c, [entry]));
      });
      es.addEventListener("rejected", (e) => push({ kind: "rejected", message: (JSON.parse((e as MessageEvent<string>).data) as { reason: string }).reason }));
      es.addEventListener("uncertain", (e) => push({ kind: "uncertain", message: (JSON.parse((e as MessageEvent<string>).data) as { message: string }).message }));
      es.addEventListener("result", (e) => {
        const p = JSON.parse((e as MessageEvent<string>).data) as ViewerProof & { mine: boolean; name?: string | null; swipe?: SwipeMeta };
        // Swipe pacing counts from when this device saw the result (Requirement 9.4).
        if (p.swipe) setLastSwipeAt(Date.now());
        // Placed in the stream when the action finished (admitted time plus elapsed).
        push({
          kind: "result",
          proof: p,
          mine: p.mine,
          name: p.name ?? null,
          at: p.timestamp + (p.elapsedMs || 0),
          ...(p.swipe ? { swipe: p.swipe } : {}),
        });
      });
      es.onerror = () => {
        if (!es || es.readyState !== EventSource.CLOSED) {
          setConnection("reconnecting");
          return;
        }
        // The server refused the key (expired after a long disconnect) or the room
        // ended. Join again; a 404 then shows "room ended".
        es.close();
        client.forget();
        setConnection("reconnecting");
        retry = window.setTimeout(() => setJoinGen((g) => g + 1), 1500);
      };
      setStreamGen((g) => g + 1);
    })();
    return () => {
      cancelled = true;
      window.clearTimeout(retry);
      es?.close();
    };
  }, [client, joinGen, push, name]);

  const join = useCallback(
    (n: string) => {
      const clean = n.trim();
      if (!clean) return;
      saveJson(nameKey, clean);
      setError(null);
      setName(clean);
    },
    [nameKey],
  );

  const canAct = Boolean(state && !state.blocked && state.yourTurn && state.fingerprint && !busy && connection === "live");
  const allows = useCallback((kind: ActionParams["kind"]) => Boolean(state?.allowed.includes(kind)), [state]);

  const act = useCallback(
    async (params: ActionParams) => {
      const s = stateRef.current;
      if (!s?.fingerprint) return;
      setBusy(true);
      try {
        const out = await client.act(params, s.fingerprint);
        if (out.status === "rejected") push({ kind: "rejected", message: out.reason });
      } catch (e) {
        push({ kind: "rejected", message: e instanceof Error ? e.message : String(e) });
      } finally {
        setBusy(false);
      }
    },
    [client, push],
  );

  const lookAgain = useCallback(async () => {
    try {
      await client.refresh();
    } catch (e) {
      push({ kind: "rejected", message: e instanceof Error ? e.message : String(e) });
    }
  }, [client, push]);

  const reopenStream = useCallback(() => setStreamGen((g) => g + 1), []);

  // While the Chat tab is shown everything is read, including entries arriving meanwhile.
  const newestId = chat.at(-1)?.id ?? 0;
  useEffect(() => {
    if (chatVisible && newestId > lastReadId) {
      setLastReadId(newestId);
      saveJson(readKey, newestId);
    }
  }, [chatVisible, newestId, lastReadId, readKey]);
  const unread = chatVisible ? 0 : unreadCount(chat, lastReadId, myChatIds);

  // The `chat` event for an own entry may arrive before the POST response; adding the
  // entry here too keeps it in the list either way, and `myChatIds` keeps it out of unread.
  const own = useCallback(
    (entry: ChatEntry | null) => {
      if (!entry) return;
      setMyChatIds((m) => {
        const next = new Set(m).add(entry.id);
        saveJson(mineKey, [...next].slice(-200));
        return next;
      });
      setChat((c) => mergeChat(c, [entry]));
    },
    [mineKey],
  );

  const sendChat = useCallback(
    async (kind: ChatSendKind, text: string): Promise<ChatSendResult> => {
      try {
        own(await client.sendChat(kind, text));
        return { ok: true };
      } catch (e) {
        return failure(e);
      }
    },
    [client, own],
  );

  const notifyShotSaved = useCallback(async (): Promise<ChatSendResult> => {
    try {
      own(await client.notifyShotSaved());
      return { ok: true };
    } catch (e) {
      return failure(e);
    }
  }, [client, own]);

  const theme = normalizeTheme(rules?.roomTheme);
  const swipeReady = useCallback((now: number) => swipeReadyAt(lastSwipeAt, now), [lastSwipeAt]);
  const streamUrl = streamGen > 0 && client.viewerKey ? `${client.streamUrl()}&n=${streamGen}` : null;

  return {
    connection,
    error,
    state,
    turnEndsAt,
    lobby,
    activity,
    rules,
    theme,
    lastSwipeAt,
    swipeReady,
    chat,
    myChatIds,
    unread,
    busy,
    streamUrl,
    canAct,
    allows,
    join,
    act,
    lookAgain,
    reopenStream,
    setChatVisible,
    sendChat,
    notifyShotSaved,
  };
}
