// The Room_Screen (app.js "home" while the room is live), after phone-design-1 prototype.html
// `#t-live` (Req 5, 10, 18.1, 18.4). Left column: the Phone_Mirror and one row of tools
// (Take control, Look again, Reconnect). Right column: Invite friends, Room rules (summary or
// the Rules_Editor in place), Activity and the read-only Room_Chat (Req 16.8). The Toolbar keeps app.js's room actions: STOP,
// Clear STOP and End room, always visible down to 760×600 (Req 5.3).
// Every action calls the same AppController methods app.js used.
import { Check, Copy, ExternalLink, Eye, Hand, RotateCw } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Badge } from "@phone-harness/ui/components/ui/badge";
import { Button } from "@phone-harness/ui/components/ui/button";
import { Card, CardAction, CardHeader, CardTitle } from "@phone-harness/ui/components/ui/card";
import { ChatStream } from "@phone-harness/ui/components/ui/chat-stream";
import { StatusPill } from "@phone-harness/ui/components/ui/status-pill";
import { cn } from "@phone-harness/ui/lib/utils";
import { bridge, type HostState, type RoomChatEntry } from "@/lib/bridge";
import { type RoomSwipe, chatRows } from "@/room/chatRows";
import { PhoneMirror } from "@/room/PhoneMirror";
import { activityRow, checksText, peopleView, startedText, turnView, type ActivityItem } from "@/room/roomView";
import { RulesEditor } from "@/rules/RulesEditor";
import { RulesSummary } from "@/rules/RulesSummary";
import { PageContent } from "@/shell/AppShell";
import { PAGE_TITLES } from "@/shell/routes";
import { providerNameOf } from "@/shell/status";
import { Toolbar } from "@/shell/Toolbar";
import type { PageProps } from "./types";

/** How often the Activity panel re-reads recent actions (app.js refreshed it at most every 3 s). */
export const ACTIVITY_POLL_MS = 3000;
/** How many recent actions the Activity panel lists (app.js showed 5). */
export const ACTIVITY_LIMIT = 5;

export interface RoomPageProps extends PageProps {
  /** Reads recent actions. Defaults to the bridge's `proofHistory`. */
  readonly loadActivity?: (limit: number) => Promise<readonly ActivityItem[]>;
}

const defaultLoadActivity = (limit: number) => bridge().invoke("proofHistory", limit) as Promise<readonly ActivityItem[]>;

/** The current time, moved on every `ms`, for the elapsed time, turn bar and "time since". */
function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** Recent actions while the room is live, re-read every ACTIVITY_POLL_MS. */
function useActivity(live: boolean, load: (limit: number) => Promise<readonly ActivityItem[]>) {
  const [items, setItems] = useState<readonly ActivityItem[]>([]);
  useEffect(() => {
    if (!live) return;
    let cancelled = false;
    const read = () =>
      load(ACTIVITY_LIMIT)
        .then((next) => {
          if (!cancelled) setItems(next ?? []);
        })
        .catch(() => {
          // A failed read keeps the last list; the next tick tries again.
        });
    void read();
    const t = setInterval(read, ACTIVITY_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [live, load]);
  return items;
}

export function RoomPage({ state, call, navigate, loadActivity = defaultLoadActivity }: RoomPageProps) {
  const controls = state?.controls;
  const now = useNow(1000);
  const started = startedText(state?.room.startedAt, now);
  const pill = controls?.stop ? (
    <StatusPill tone="error">STOP</StatusPill>
  ) : controls?.blocked ? (
    <StatusPill tone="attention">Paused</StatusPill>
  ) : (
    <Badge variant="live" role="status">
      Live
    </Badge>
  );
  return (
    <>
      <Toolbar
        title={PAGE_TITLES.room}
        meta={
          <>
            {pill}
            {started ? <span className="hide-narrow truncate text-xs text-muted-foreground">{started}</span> : null}
          </>
        }
        actions={
          <>
            {controls?.stop ? (
              <Button variant="outline" size="sm" onClick={() => void call("clearStop")}>
                Clear STOP
              </Button>
            ) : null}
            <Button variant="outline" size="sm" className="border-error/40 bg-transparent text-error hover:bg-error/10" onClick={() => void call("endRoom")}>
              End room
            </Button>
            {!controls?.stop ? (
              <Button variant="destructive" className="h-[34px] px-4 font-semibold tracking-wide" title="Block all input to the phone right away" onClick={() => void call("stop")}>
                STOP
              </Button>
            ) : null}
          </>
        }
      />
      <PageContent>
        <div className="room-layout">
          <div className="room-stage">
            <PhoneMirror state={state} />
            <RoomTools state={state} call={call} />
          </div>
          <div className="room-panels flex min-w-0 flex-col gap-4">
            <RoomNotices state={state} call={call} />
            <InvitePanel state={state} call={call} now={now} />
            <RulesPanel state={state} call={call} navigate={navigate} />
            {/* Side by side when the column is wide enough, so Chat is on screen without scrolling. */}
            <div className="room-feeds">
              <ActivityPanel live={state?.room.active ?? false} load={loadActivity} now={now} onAllHistory={() => navigate({ nav: "history" })} />
              <ChatPanel entries={state?.room.chat ?? []} swipes={state?.room.swipes ?? []} theme={state?.settings.roomTheme ?? "default"} muted={state?.settings.chatMute ?? false} />
            </div>
          </div>
        </div>
      </PageContent>
    </>
  );
}

type Call = PageProps["call"];

/** Take control / Give back, Look again and Reconnect in one row (Req 5.4); stacked below 1100px. */
function RoomTools({ state, call }: { state: HostState | null; call: Call }) {
  const [error, setError] = useState<string | null>(null);
  const [reconnecting, setReconnecting] = useState(false);
  const takeover = state?.controls.takeover ?? false;
  const toggleControl = async () => {
    setError(null);
    if (takeover) {
      await call("releaseTakeover");
      return;
    }
    const r = await call("takeover");
    if (r && !r.ok) setError(r.message ?? "Could not take control.");
  };
  const reconnect = async () => {
    setReconnecting(true);
    try {
      await call("restartRunner");
    } finally {
      setReconnecting(false);
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="room-tools">
        <Button variant="outline" size="sm" className="w-full" onClick={() => void toggleControl()}>
          <Hand aria-hidden="true" />
          {takeover ? "Give back control" : "Take control"}
        </Button>
        <Button variant="outline" size="sm" className="w-full" onClick={() => void call("refreshScreen")}>
          <Eye aria-hidden="true" />
          Look again
        </Button>
        <Button variant="outline" size="sm" className="w-full" disabled={reconnecting} onClick={() => void reconnect()}>
          <RotateCw aria-hidden="true" />
          {reconnecting ? "Reconnecting…" : "Reconnect"}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="m-0 text-xs text-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** Why the room is paused, recovery steps and Resume after a crash (app.js #blocked, #recovery). */
function RoomNotices({ state, call }: { state: HostState | null; call: Call }) {
  if (!state) return null;
  const { blocked, crash } = state.controls;
  const guidance = state.recovery.guidance;
  if (!blocked && !crash && guidance.length === 0) return null;
  return (
    <Card role="status" className="gap-2 px-4 py-3">
      {blocked ? <p className="m-0 text-sm font-medium text-attention">Paused: {blocked}</p> : null}
      {guidance.map((g) => (
        <div key={`${g.failed}-${g.title}`} className="text-sm">
          <div className={cn("font-medium", g.failed === "crash" && "text-error")}>{g.title}</div>
          <div className="text-xs text-muted-foreground">{g.correctiveAction}</div>
        </div>
      ))}
      {crash ? (
        <div>
          <Button size="sm" onClick={() => void call("resumeAfterCrash")}>
            Resume
          </Button>
        </div>
      ) : null}
    </Card>
  );
}

const AVATAR_COLOURS = ["bg-violet-600", "bg-cyan-600", "bg-orange-600", "bg-emerald-600", "bg-pink-600", "bg-blue-600"] as const;

function avatarColour(id: string): string {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR_COLOURS[h % AVATAR_COLOURS.length]!;
}

/** The remaining-turn bar. Its width comes from --turn-left, set on the element (no style prop). */
function TurnMeter({ fraction, label }: { fraction: number; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    ref.current?.style.setProperty("--turn-left", String(Math.min(1, Math.max(0, fraction))));
  }, [fraction]);
  return (
    <div ref={ref} className="turn-meter" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fraction * 100)}>
      <i />
    </div>
  );
}

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="border-r border-border px-4 py-3.5 last:border-r-0">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-0.5">{children}</div>
    </div>
  );
}

/** Invite friends (Req 5.6-5.8): link with Copy link and Open, then viewers, turn and provider. */
function InvitePanel({ state, call, now }: { state: HostState | null; call: Call; now: number }) {
  const link = state?.room.link ?? "";
  const linkRef = useRef<HTMLInputElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = () => {
    // As app.js: the clipboard API, falling back to copying the selected link text.
    linkRef.current?.select();
    navigator.clipboard
      .writeText(link)
      .catch(() => document.execCommand("copy"))
      .then(() => setCopied(true), () => undefined);
  };
  const turn = state ? turnView(state, now) : null;
  const people = state ? peopleView(state) : [];
  const provider = state ? providerNameOf(state) : null;
  const checks = state ? checksText(state) : null;
  const turns = state?.settings.admissionMode === "turn";
  return (
    <Card>
      <CardHeader>
        <CardTitle>Invite friends</CardTitle>
        <span className="ml-auto text-xs text-muted-foreground">Opens in any browser</span>
      </CardHeader>
      <div className="flex gap-2 p-4">
        <input
          ref={linkRef}
          readOnly
          aria-label="Room link"
          value={link}
          placeholder="No link yet"
          className="h-[38px] min-w-0 flex-1 truncate rounded-lg bg-sunken px-3 font-mono text-[13px] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <Button className="h-[38px]" disabled={!link} onClick={copy}>
          {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          {copied ? "Copied" : "Copy link"}
        </Button>
        <Button variant="outline" size="icon" className="size-[38px]" title="Open" aria-label="Open the room link in your browser" disabled={!link} onClick={() => void call("joinRoom", link)}>
          <ExternalLink aria-hidden="true" />
        </Button>
      </div>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] border-t border-border">
        <Stat label="Friends here">
          <div className="text-[22px] leading-[30px] font-medium">{state?.room.viewers ?? 0}</div>
        </Stat>
        <Stat label="Current turn">
          {turn ? (
            <>
              <div className="truncate text-[22px] leading-[30px] font-medium">
                {turn.holderName} <small className="text-[13px] font-normal text-muted-foreground">{turn.secondsLeft} s left</small>
              </div>
              <TurnMeter fraction={turn.fractionLeft} label={`${turn.holderName}'s turn time left`} />
            </>
          ) : (
            <div className="text-base leading-[30px] font-medium text-muted-foreground">{turns ? "Nobody yet" : "Anyone, any time"}</div>
          )}
        </Stat>
        <Stat label="Shared through">
          <div className="truncate text-base leading-[30px] font-medium">{provider ?? "Not chosen"}</div>
          {checks ? <div className="text-xs text-muted-foreground">{checks}</div> : null}
        </Stat>
      </div>
      {people.length ? (
        <ul aria-label="Friends here" className="m-0 flex list-none flex-wrap gap-1.5 px-4 pb-4">
          {people.map((p) => (
            <li
              key={p.id}
              aria-current={p.current || undefined}
              className={cn("inline-flex h-7 items-center gap-1.5 rounded-full bg-sunken pr-2.5 pl-1 text-[13px]", p.current && "ring-[1.5px] ring-live ring-inset")}
            >
              <span aria-hidden="true" className={cn("grid size-5 place-items-center rounded-full text-[11px] font-semibold text-white", avatarColour(p.id))}>
                {p.initial}
              </span>
              {p.name}
              {p.current ? <span className="sr-only"> (has the turn)</span> : null}
              {p.next ? <span className="text-muted-foreground"> · next</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </Card>
  );
}

/** Room rules (Req 10): the summary as pills, or the Rules_Editor in its place while editing. */
function RulesPanel({ state, call, navigate }: { state: HostState | null; call: Call; navigate: PageProps["navigate"] }) {
  const [editing, setEditing] = useState(false);
  if (!state) return null;
  const aiConfigured = state.ai.configured;
  if (editing) {
    return (
      <RulesEditor
        rules={state.settings}
        aiConfigured={aiConfigured}
        showPresets={false}
        onUpdate={(patch) => call("updateSettings", patch)}
        onConnectAi={() => navigate({ nav: "settings", section: "ai" })}
        header={
          <CardHeader>
            <CardTitle>Room rules</CardTitle>
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground [&_svg]:size-3.5">
              <Check aria-hidden="true" className="text-success" />
              Changes apply right away
            </span>
            <CardAction>
              <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => setEditing(false)}>
                Done
              </Button>
            </CardAction>
          </CardHeader>
        }
      />
    );
  }
  return (
    <Card aria-label="Room rules">
      <CardHeader>
        <CardTitle>Room rules</CardTitle>
        <CardAction>
          <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
            Edit rules
          </Button>
        </CardAction>
      </CardHeader>
      <RulesSummary rules={state.settings} aiConfigured={aiConfigured} className="px-4 py-3" />
    </Card>
  );
}

/** Room_Chat (Req 16.8): the friends' chat stream, read-only for the Host. */
function ChatPanel({ entries, swipes, theme, muted }: { entries: readonly RoomChatEntry[]; swipes: readonly RoomSwipe[]; theme: HostState["settings"]["roomTheme"]; muted: boolean }) {
  // Swipe night (Req 6.3-6.6): swipe results join the messages in time order.
  const rows = useMemo(() => chatRows(entries, swipes, theme), [entries, swipes, theme]);
  return (
    <Card aria-label="Chat">
      <CardHeader>
        <CardTitle>Chat</CardTitle>
        {muted ? <Badge variant="attention">Muted</Badge> : null}
        <span className="ml-auto text-xs text-muted-foreground">{muted ? "Friends can read but not send." : "Friends' chat. Mute chat in Room rules."}</span>
      </CardHeader>
      <ChatStream items={rows} className="max-h-72 min-h-24 border-t border-border" empty={muted ? "Chat is muted." : "No messages yet."} />
    </Card>
  );
}

const RESULT_VARIANT = { success: "success", error: "error", attention: "attention", secondary: "secondary" } as const;

/** Activity (Req 5.9): actor, action, result, duration and time since, with All history. */
function ActivityPanel({ live, load, now, onAllHistory }: { live: boolean; load: (limit: number) => Promise<readonly ActivityItem[]>; now: number; onAllHistory: () => void }) {
  const items = useActivity(live, load);
  const rows = items.map((item) => activityRow(item, now));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Activity</CardTitle>
        <CardAction>
          <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={onAllHistory}>
            All history
          </Button>
        </CardAction>
      </CardHeader>
      {rows.length ? (
        <ul className="m-0 list-none p-0">
          {rows.map((r) => (
            <li key={r.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-t border-border px-4 py-2.5 first:border-t-0">
              <div className="min-w-0">
                <div className="truncate font-medium">
                  {r.actor} <span className="font-normal text-muted-foreground">·</span> {r.action}
                </div>
                <div className="flex items-center gap-1 text-xs text-muted-foreground">
                  <Badge variant={RESULT_VARIANT[r.resultTone]}>{r.resultLabel}</Badge>
                  {r.duration ? <span>· {r.duration}</span> : null}
                </div>
              </div>
              <span className="text-right text-xs whitespace-nowrap text-muted-foreground">{r.when}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 px-4 py-3 text-sm text-muted-foreground">No actions yet.</p>
      )}
    </Card>
  );
}
