import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RoomClient, RoomError, roomBase } from "./api";
import type { ActionEntry, ActionParams, ChatEntry, Lobby, ResultEvent, RoomRules, ViewerState } from "./types";

/** "lobby": the join sheet is showing and no key exists yet. */
export type Connection = "lobby" | "joining" | "live" | "reconnecting" | "ended" | "error";

export type SendResult = { readonly ok: true } | { readonly ok: false; readonly error: string };

export interface Room {
  readonly connection: Connection;
  readonly error: string | null;
  readonly state: ViewerState | null;
  readonly rules: RoomRules | null;
  /** Join-sheet info: people present and the rules, before joining. */
  readonly lobby: Lobby | null;
  /** This friend's viewer id once the state has arrived. */
  readonly me: string | null;
  readonly chat: readonly ChatEntry[];
  readonly actions: readonly ActionEntry[];
  /** Chat entries from others not yet seen while the Chat tab was hidden (Requirement 16.5). */
  readonly unread: number;
  /** Local clock time when the current turn ends, or null. */
  readonly turnEndsAt: number | null;
  /** True while any of this friend's actions is on its way or running. */
  readonly busy: boolean;
  /** How many of this friend's actions are on their way or running (at most MAX_PENDING). */
  readonly pending: number;
  /** Changes when the live screen should be reopened. */
  readonly streamUrl: string | null;
  readonly canAct: boolean;
  readonly allows: (kind: ActionParams["kind"]) => boolean;
  /** The name remembered from an earlier join in this tab, to prefill the join sheet. */
  readonly savedName: string | null;
  join(name: string): Promise<void>;
  /**
   * Sends an action. A touch made while an earlier one is still running waits behind it;
   * the phone drops it if the screen changed meanwhile ("dropped").
   */
  act(params: ActionParams): Promise<ActResult>;
  reopenStream(): void;
  sendChat(kind: "message" | "reaction", text: string): Promise<SendResult>;
  notifyShotSaved(): Promise<void>;
  setChatVisible(visible: boolean): void;
}

const MAX_ACTIONS = 50;

/** One action running and one waiting: enough to tap ahead, not enough to pile up stale taps. */
export const MAX_PENDING = 2;

/** What became of an action: done (whatever the phone did), dropped as stale, or refused. */
export type ActResult = "done" | "dropped" | "refused";
const MAX_CHAT = 100;

const parse = <T>(e: Event): T => JSON.parse((e as MessageEvent<string>).data) as T;

/** Shared bookkeeping for the live and demo rooms. */
export function useRoomLists(me: string | null) {
  const [chat, setChat] = useState<ChatEntry[]>([]);
  const [actions, setActions] = useState<ActionEntry[]>([]);
  const [chatVisible, setChatVisible] = useState(false);
  const [seenSeq, setSeenSeq] = useState(0);
  const localId = useRef(0);

  const addChat = useCallback((entry: ChatEntry) => {
    setChat((c) => (c.some((x) => x.id === entry.id) ? c : [...c, entry].sort((a, b) => a.seq - b.seq).slice(-MAX_CHAT)));
  }, []);

  const addAction = useCallback((entry: ActionEntry) => {
    setActions((a) => {
      if (a.some((x) => x.id === entry.id)) return a;
      // The server also reports a refusal on the event stream; show it once.
      const last = a[a.length - 1];
      if (entry.result === "rejected" && last?.result === "rejected" && last.message === entry.message && entry.at - last.at < 2000) return a;
      return [...a, entry].slice(-MAX_ACTIONS);
    });
  }, []);

  const refused = useCallback(
    (message: string) => addAction({ id: `local-${++localId.current}`, at: Date.now(), by: null, mine: true, description: "", result: "rejected", message }),
    [addAction],
  );

  const lastSeq = chat.length ? chat[chat.length - 1]!.seq : 0;
  useEffect(() => {
    if (chatVisible) setSeenSeq(lastSeq);
  }, [chatVisible, lastSeq]);
  const unread = chatVisible ? 0 : chat.filter((e) => e.seq > seenSeq && e.viewerId !== me).length;

  return { chat, actions, addChat, addAction, refused, unread, setChatVisible };
}

export function useRoom(): Room {
  const client = useMemo(() => new RoomClient(roomBase()), []);
  const [connection, setConnection] = useState<Connection>(client.viewerKey || client.joinedName ? "joining" : "lobby");
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<ViewerState | null>(null);
  const [rules, setRules] = useState<RoomRules | null>(null);
  const [lobby, setLobby] = useState<Lobby | null>(null);
  const [turnEndsAt, setTurnEndsAt] = useState<number | null>(null);
  const [pending, setPending] = useState(0);
  const pendingRef = useRef(0);
  const [streamGen, setStreamGen] = useState(0);
  const [joinGen, setJoinGen] = useState(0);
  const stateRef = useRef<ViewerState | null>(null);
  stateRef.current = state;
  const me = state?.viewerId ?? null;
  const lists = useRoomLists(me);
  const { addChat, addAction, refused } = lists;

  // Before joining: show who is here and the rules, refreshed every few seconds.
  useEffect(() => {
    if (connection !== "lobby") return;
    let stop = false;
    const load = () =>
      client.lobby().then(
        (l) => !stop && setLobby(l),
        (e: unknown) => {
          if (!stop && e instanceof RoomError && e.status === 404) setConnection("ended");
        },
      );
    void load();
    const t = window.setInterval(load, 5000);
    return () => {
      stop = true;
      window.clearInterval(t);
    };
  }, [client, connection]);

  useEffect(() => {
    if (!client.viewerKey && !client.joinedName) return;
    let es: EventSource | null = null;
    let cancelled = false;
    let retry: number | undefined;
    (async () => {
      try {
        // After a long disconnect the key is forgotten; join again with the same name.
        await client.join(client.joinedName ?? undefined);
      } catch (e) {
        if (cancelled) return;
        if (e instanceof RoomError && e.status === 404) setConnection("ended");
        else {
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
        const s = parse<ViewerState>(e);
        setState(s);
        setTurnEndsAt(s.turn?.remainingMs == null ? null : Date.now() + s.turn.remainingMs);
      });
      es.addEventListener("rules", (e) => setRules(parse<RoomRules>(e)));
      es.addEventListener("chat", (e) => addChat(parse<ChatEntry>(e)));
      es.addEventListener("rejected", (e) => {
        const r = parse<{ stage?: string; reason: string }>(e);
        // A stale-screen refusal is retried by act() against the current screen; only that
        // retry's outcome is news. Showing this one says "not sent" for an action that runs.
        if (r.stage !== "screen-changed") refused(r.reason);
      });
      es.addEventListener("result", (e) => {
        const p = parse<ResultEvent>(e);
        addAction({ id: p.requestId, at: p.timestamp, by: p.by ?? null, mine: p.mine, description: p.description, result: p.result });
      });
      es.onerror = () => {
        if (!es || es.readyState !== EventSource.CLOSED) {
          setConnection("reconnecting");
          return;
        }
        // The server refused the key (expired after a long disconnect) or the room
        // ended. Join again; a 404 then shows "room ended".
        // Forget the key only in the timer: a reload also closes the stream, and the
        // reloaded page must keep the key instead of joining as a second person.
        es.close();
        setConnection("reconnecting");
        retry = window.setTimeout(() => {
          client.forget();
          setJoinGen((g) => g + 1);
        }, 1500);
      };
      setStreamGen((g) => g + 1);
    })();
    return () => {
      cancelled = true;
      window.clearTimeout(retry);
      es?.close();
    };
  }, [client, joinGen, addChat, addAction, refused]);

  const join = useCallback(
    async (name: string) => {
      setConnection("joining");
      setError(null);
      try {
        await client.join(name.trim() || undefined);
        setJoinGen((g) => g + 1);
      } catch (e) {
        if (e instanceof RoomError && e.status === 404) setConnection("ended");
        else {
          setConnection("lobby");
          setError(e instanceof Error ? e.message : String(e));
        }
      }
    },
    [client],
  );

  // A touch can be made while another runs (it waits its turn), but not behind an AI request.
  // An uncertain result does not stop friends: they watch the live screen, and the phone
  // takes the next touch. Only a real hold (stop, takeover, offline) does.
  const blocked = state?.blocked && state.blocked.flag !== "uncertain";
  const canAct = Boolean(
    state && !blocked && state.acting?.kind !== "agent-task" && state.yourTurn && state.fingerprint && pending < MAX_PENDING && connection === "live",
  );
  const allows = useCallback((kind: ActionParams["kind"]) => Boolean(state?.allowed.includes(kind)), [state]);

  const act = useCallback(
    async (params: ActionParams): Promise<ActResult> => {
      const s = stateRef.current;
      if (!s?.fingerprint) return "refused";
      // Sent while an earlier action of ours still runs: it acts on the screen the friend saw,
      // so it must not be moved onto whatever screen the earlier action leads to.
      const queued = pendingRef.current > 0;
      setPending(++pendingRef.current);
      try {
        let out = await client.act(params, s.fingerprint);
        // Friends watch a live mirror, so the screen they act on is the current one even when
        // the room's last snapshot is older. Retry once against the screen the phone shows now;
        // the phone checks it again, so a screen that keeps changing is still refused.
        if (!queued && out.status === "rejected" && out.stage === "screen-changed" && out.fingerprint) {
          out = await client.act(params, out.fingerprint);
        }
        if (out.status !== "rejected") return "done";
        refused(out.stage === "screen-changed" ? "Screen changed, tap again." : out.reason);
        return out.stage === "screen-changed" ? "dropped" : "refused";
      } catch (e) {
        refused(e instanceof Error ? e.message : String(e));
        return "refused";
      } finally {
        setPending(--pendingRef.current);
      }
    },
    [client, refused],
  );

  const sendChat = useCallback(
    async (kind: "message" | "reaction", text: string): Promise<SendResult> => {
      try {
        addChat(await client.sendChat(kind, text));
        return { ok: true };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    },
    [client, addChat],
  );

  const notifyShotSaved = useCallback(() => client.notifyShotSaved(), [client]);
  const reopenStream = useCallback(() => setStreamGen((g) => g + 1), []);
  // No video while the page is hidden (another tab, phone locked): it would only use data.
  // Coming back opens a fresh stream.
  const [pageVisible, setPageVisible] = useState(() => typeof document === "undefined" || !document.hidden);
  useEffect(() => {
    const onChange = () => {
      const visible = !document.hidden;
      setPageVisible(visible);
      if (visible) setStreamGen((g) => (g > 0 ? g + 1 : g));
    };
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
  const streamUrl = pageVisible && streamGen > 0 && client.viewerKey ? `${client.streamUrl()}&n=${streamGen}` : null;

  return {
    connection,
    error,
    state,
    rules,
    lobby,
    me,
    chat: lists.chat,
    actions: lists.actions,
    unread: lists.unread,
    setChatVisible: lists.setChatVisible,
    turnEndsAt,
    busy: pending > 0,
    pending,
    streamUrl,
    canAct,
    allows,
    savedName: client.joinedName,
    join,
    act,
    reopenStream,
    sendChat,
    notifyShotSaved,
  };
}
