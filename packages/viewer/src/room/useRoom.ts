import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RoomClient, RoomError, roomBase } from "./api";
import type { ActionParams, ActivityItem, ViewerProof, ViewerState } from "./types";

export type Connection = "joining" | "live" | "reconnecting" | "ended" | "error";

export interface Room {
  readonly connection: Connection;
  readonly error: string | null;
  readonly state: ViewerState | null;
  readonly activity: readonly ActivityItem[];
  readonly busy: boolean;
  /** Changes when the live screen should be reopened. */
  readonly streamUrl: string | null;
  readonly canAct: boolean;
  readonly allows: (kind: ActionParams["kind"]) => boolean;
  act(params: ActionParams): Promise<void>;
  lookAgain(): Promise<void>;
  reopenStream(): void;
}

const MAX_ACTIVITY = 20;

type NewActivity = ActivityItem extends infer T ? (T extends ActivityItem ? Omit<T, "id"> : never) : never;

export function useRoom(): Room {
  const client = useMemo(() => new RoomClient(roomBase()), []);
  const [connection, setConnection] = useState<Connection>("joining");
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<ViewerState | null>(null);
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [streamGen, setStreamGen] = useState(0);
  const [joinGen, setJoinGen] = useState(0);
  const nextId = useRef(1);
  const stateRef = useRef<ViewerState | null>(null);
  stateRef.current = state;

  const push = useCallback((item: NewActivity) => {
    const withId = { ...item, id: nextId.current++ } as ActivityItem;
    setActivity((a) => [withId, ...a].slice(0, MAX_ACTIVITY));
  }, []);

  useEffect(() => {
    let es: EventSource | null = null;
    let cancelled = false;
    let retry: number | undefined;
    (async () => {
      try {
        await client.join();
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
      es.addEventListener("state", (e) => setState(JSON.parse((e as MessageEvent<string>).data) as ViewerState));
      es.addEventListener("rejected", (e) => push({ kind: "rejected", message: (JSON.parse((e as MessageEvent<string>).data) as { reason: string }).reason }));
      es.addEventListener("uncertain", (e) => push({ kind: "uncertain", message: (JSON.parse((e as MessageEvent<string>).data) as { message: string }).message }));
      es.addEventListener("result", (e) => {
        const p = JSON.parse((e as MessageEvent<string>).data) as ViewerProof & { mine: boolean };
        push({ kind: "result", proof: p, mine: p.mine });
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
  }, [client, joinGen, push]);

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
  const streamUrl = streamGen > 0 && client.viewerKey ? `${client.streamUrl()}&n=${streamGen}` : null;

  return { connection, error, state, activity, busy, streamUrl, canAct, allows, act, lookAgain, reopenStream };
}
