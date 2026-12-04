import { Camera, Download, ImageIcon, LoaderCircle, MessageSquare, Smartphone } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ChatPanel } from "./components/ChatPanel";
import { Hint, PhoneComposer, SwipeButtons } from "./components/Controls";
import { JoinSheet } from "./components/JoinSheet";
import { PhoneScreen } from "./components/PhoneScreen";
import { ShotViewer, ShotsPanel } from "./components/ShotsPanel";
import { TopBar } from "./components/TopBar";
import { TurnBar, type TurnView } from "./components/TurnBar";
import { Button } from "./components/ui/button";
import { cn } from "./lib/utils";
import { isDemo, useDemoRoom } from "./room/demo";
import { type Shot, captureImage, downloadShot, useShots } from "./room/shots";
import { DEFAULT_REACTIONS, SWIPE_REACTIONS, isSwipeOnly, mergeStream } from "./room/stream";
import type { Acting, Person, RoomRules } from "./room/types";
import { type Room, useRoom } from "./room/useRoom";

// Chosen once per page load, so the hook order never changes.
const useRoomSource: () => Room = isDemo() ? useDemoRoom : useRoom;

export function App() {
  const room = useRoomSource();
  if (room.connection === "ended") return <RoomEnded />;
  return <RoomPage room={room} />;
}

type Tab = "controls" | "chat" | "shots";

const WIDE = "(min-width: 900px)";
function useWide(): boolean {
  return useSyncExternalStore(
    (fn) => {
      const m = matchMedia(WIDE);
      m.addEventListener("change", fn);
      return () => m.removeEventListener("change", fn);
    },
    () => matchMedia(WIDE).matches,
  );
}

function initialTab(): Tab {
  const t = isDemo() ? new URLSearchParams(location.search).get("tab") : null;
  return t === "chat" || t === "shots" ? t : "controls";
}

function RoomPage({ room }: { room: Room }) {
  const wide = useWide();
  const { state } = room;
  const rules: RoomRules | null = room.rules ?? room.lobby?.rules ?? null;
  const allowed = state?.allowed ?? rules?.allowedActions ?? [];
  const shotsAllowed = rules?.screenshotPermission ?? false;
  const swipeOnly = isSwipeOnly(allowed);
  const muted = rules?.chatMute ?? false;

  const [tab, setTab] = useState<Tab>(initialTab);
  const shown: Tab = wide ? (tab === "shots" && shotsAllowed ? "shots" : "chat") : tab === "shots" && !shotsAllowed ? "controls" : tab;
  const { setChatVisible } = room;
  useEffect(() => setChatVisible(shown === "chat"), [shown, setChatVisible]);

  const img = useRef<HTMLImageElement>(null);
  const shots = useShots({ allowed: shotsAllowed, capture: () => captureImage(img.current), notify: room.notifyShotSaved });
  const [toast, setToast] = useState<{ shot: Shot } | { error: string } | null>(null);
  const [viewShotId, setViewShotId] = useState<number | null>(null);
  const [flash, setFlash] = useState(false);
  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 4000);
    return () => window.clearTimeout(t);
  }, [toast]);
  const takeShot = useCallback(async () => {
    setFlash(true);
    window.setTimeout(() => setFlash(false), 180);
    const r = await shots.take();
    setToast(r.ok ? { shot: r.shot } : { error: r.error });
  }, [shots]);

  const items = useMemo(() => mergeStream(room.chat, room.actions), [room.chat, room.actions]);
  const me = room.me;
  const people: Person[] = state?.viewers
    ? state.viewers.filter((p) => p.id !== me)
    : (room.lobby?.names ?? []).map((name, i) => ({ id: `lobby-${i}-${name}`, name }));
  const phoneName = state?.phoneName ?? room.lobby?.phoneName ?? "Shared phone";

  const [joining, setJoining] = useState(false);
  const showJoin = !me && (room.connection === "lobby" || joining);
  const join = async (name: string) => {
    setJoining(true);
    await room.join(name);
    setJoining(false);
  };

  const turn: TurnView = {
    mode: state?.mode ?? rules?.admissionMode ?? "turn",
    mine: Boolean(state?.yourTurn),
    holderName: state?.turn?.holder?.name ?? null,
    queuePosition: state?.queuePosition ?? -1,
    endsAt: room.turnEndsAt,
    durationMs: state?.turn?.durationMs ?? rules?.turnDurationMs ?? 30_000,
    notice:
      room.connection === "error"
        ? { text: room.error ?? "Could not join the room.", tone: "error" }
        : room.connection === "reconnecting"
          ? { text: "Reconnecting…", tone: "attention" }
          : !state
            ? { text: room.connection === "lobby" ? "Pick a name to join" : "Joining…", tone: "neutral" }
            : state.blocked
              ? { text: state.blocked.message, tone: "attention" }
              : null,
  };

  const canType = allowed.includes("text");
  const canAsk = allowed.includes("agent-task") && (rules?.aiEnabled ?? true);
  const controls = swipeOnly ? (
    <SwipeButtons screenSize={state?.screenSize ?? null} disabled={!room.canAct} onAction={(p) => void room.act(p)} />
  ) : (
    <PhoneComposer canType={canType} canAsk={canAsk} disabled={!room.canAct} keyboard={state?.keyboard ?? null} onAction={(p) => void room.act(p)} />
  );
  const hint = swipeOnly
    ? "Drag left or right on the card to swipe."
    : state && !state.yourTurn
      ? "You can tap and type when it's your turn."
      : allowed.includes("tap")
        ? "Tap the screen to tap. Drag to swipe."
        : "Drag on the screen to swipe.";

  const reactions = swipeOnly ? SWIPE_REACTIONS : DEFAULT_REACTIONS;
  const chatPanel = <ChatPanel items={items} me={me} muted={muted} reactions={reactions} onSend={room.sendChat} />;
  const viewShot = shots.shots.find((s) => s.id === viewShotId) ?? null;
  const shotsPanel = <ShotsPanel shots={shots.shots} onSave={shots.save} onSaveAll={shots.saveAll} />;

  return (
    <>
      <div
        className={cn(
          "grid h-dvh grid-rows-[auto_auto_minmax(0,1fr)_auto_auto] overflow-hidden pt-[env(safe-area-inset-top)]",
          "wide:grid-cols-[minmax(0,1fr)_380px] wide:grid-rows-[auto_auto_minmax(0,1fr)_auto]",
        )}
        aria-hidden={showJoin || undefined}
      >
        <TopBar phoneName={phoneName} people={people} live={room.connection !== "error"} className="wide:col-span-2 wide:border-b wide:border-border" />
        <TurnBar view={turn} className="mx-4 wide:col-start-1 wide:mx-auto wide:mt-4 wide:w-[min(520px,calc(100%-40px))]" />

        <div className="ph-stage relative grid place-items-center px-4 py-3 wide:col-start-1 wide:row-start-3">
          <div className="relative">
            <PhoneScreen
              streamUrl={room.streamUrl}
              screenSize={state?.screenSize ?? null}
              enabled={room.canAct}
              busy={room.busy}
              onAction={(p) => void room.act(p)}
              onStreamError={room.reopenStream}
              imgRef={img}
              placeholder={showJoin ? "Join to see the phone" : undefined}
              remote={remoteMarker(state?.acting ?? null)}
            >
              {flash && <div className="pointer-events-none absolute inset-0 bg-white/55" aria-hidden="true" />}
              {(state?.acting || room.busy) && <ActingOverlay acting={state?.acting ?? null} />}
            </PhoneScreen>
            <div className="absolute bottom-0 left-[calc(100%+12px)] flex flex-col gap-2.5">
              {shotsAllowed && (
                <Fab label="Save a screenshot" onClick={() => void takeShot()} disabled={!room.streamUrl}>
                  <Camera aria-hidden="true" />
                </Fab>
              )}
            </div>
          </div>
          {toast && <ShotToast toast={toast} onSave={(s) => downloadShot(s)} onOpen={(s) => setViewShotId(s.id)} />}
        </div>

        {wide && <div className="col-start-1 row-start-4 flex justify-center px-5 pb-[18px] [&>*]:w-[min(520px,100%)]">{controls}</div>}

        <section
          aria-label={wide ? "Chat and shots" : "Room controls"}
          className={cn(
            "flex flex-col border-t border-border bg-surface",
            !wide && shown !== "controls" && "h-[44dvh]",
            "wide:col-start-2 wide:row-span-3 wide:row-start-2 wide:min-h-0 wide:border-t-0 wide:border-l",
          )}
        >
          {wide && (
            <nav className="flex gap-1 border-b border-border px-3 py-2.5" aria-label="Side panel">
              <WideTab current={shown === "chat"} onClick={() => setTab("chat")} badge={room.unread}>
                Chat
              </WideTab>
              {shotsAllowed && (
                <WideTab current={shown === "shots"} onClick={() => setTab("shots")} badge={0}>
                  Shots
                </WideTab>
              )}
            </nav>
          )}
          {shown === "controls" && (
            <div className="flex flex-col gap-2.5 px-4 py-3.5">
              <Hint>{hint}</Hint>
              {controls}
            </div>
          )}
          {shown === "chat" && chatPanel}
          {shown === "shots" && shotsPanel}
        </section>

        {!wide && (
          <nav className={cn("grid border-t border-border bg-surface pb-[env(safe-area-inset-bottom)]", shotsAllowed ? "grid-cols-3" : "grid-cols-2")} aria-label="Room sections">
            <TabButton current={shown === "controls"} onClick={() => setTab("controls")} icon={<Smartphone aria-hidden="true" />} badge={0}>
              Controls
            </TabButton>
            <TabButton current={shown === "chat"} onClick={() => setTab("chat")} icon={<MessageSquare aria-hidden="true" />} badge={room.unread}>
              Chat
            </TabButton>
            {shotsAllowed && (
              <TabButton current={shown === "shots"} onClick={() => setTab("shots")} icon={<ImageIcon aria-hidden="true" />} badge={0}>
                Shots
              </TabButton>
            )}
          </nav>
        )}
      </div>

      {showJoin && (
        <JoinSheet
          phoneName={room.lobby?.phoneName ?? state?.phoneName ?? null}
          present={room.lobby?.viewers ?? people.length}
          rules={rules}
          defaultName={room.savedName ?? ""}
          busy={joining}
          error={room.connection === "lobby" ? room.error : null}
          onJoin={(n) => void join(n)}
        />
      )}
      {viewShot && (
        <ShotViewer shots={shots.shots} shot={viewShot} onShow={(s) => setViewShotId(s.id)} onSave={shots.save} onClose={() => setViewShotId(null)} />
      )}
    </>
  );
}

function Fab({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className="grid size-11 place-items-center rounded-full bg-[rgb(20_20_22/0.72)] text-white shadow-[0_2px_8px_rgb(0_0_0/0.3)] backdrop-blur-md transition-opacity disabled:opacity-40 [&_svg]:size-[18px]"
    >
      {children}
    </button>
  );
}

function Badge({ n }: { n: number }) {
  if (n <= 0) return null;
  return (
    <span className="grid h-4 min-w-4 place-items-center rounded-lg bg-brand px-1 text-[10px] leading-none font-semibold text-[#052e12]" aria-label={`${n} unread`}>
      {n > 99 ? "99+" : n}
    </span>
  );
}

function TabButton({ current, onClick, icon, badge, children }: { current: boolean; onClick: () => void; icon: ReactNode; badge: number; children: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={current ? "page" : undefined}
      className={cn("relative flex min-h-11 flex-col items-center gap-0.5 pt-2 pb-2.5 text-[11px] [&_svg]:size-[18px]", current ? "text-foreground" : "text-muted-foreground")}
    >
      {icon}
      {children}
      {badge > 0 && (
        <span className="absolute top-1 left-[calc(50%+6px)]">
          <Badge n={badge} />
        </span>
      )}
    </button>
  );
}

function WideTab({ current, onClick, badge, children }: { current: boolean; onClick: () => void; badge: number; children: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={current ? "page" : undefined}
      className={cn(
        "relative flex h-8 items-center gap-1.5 rounded-lg px-3 text-sm before:absolute before:-inset-y-1.5 before:inset-x-0",
        current ? "bg-sunken font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
      )}
    >
      {children}
      <Badge n={badge} />
    </button>
  );
}

const ACTING_VERB: Record<string, string> = { tap: "tapping", swipe: "swiping", text: "typing", "agent-task": "asking the AI" };

const ACTING_PAST: Record<string, string> = { tap: "tapped", swipe: "swiped", text: "typed", "agent-task": "asked the AI" };

/** The running action's marker for everyone: where it taps or swipes. */
function remoteMarker(acting: Acting | null): { from: { x: number; y: number }; to: { x: number; y: number } | null } | null {
  const t = acting?.target;
  if (!t) return null;
  return "point" in t ? { from: t.point, to: null } : { from: t.from, to: t.to };
}

/**
 * While any action runs, everyone sees who did what and where, over the live screen.
 * The screen is not dimmed: the action's effect is what people are watching for.
 */
function ActingOverlay({ acting }: { acting: Acting | null }) {
  const kind = acting?.kind ?? "action";
  const who = !acting || acting.mine ? "You" : acting.name;
  const sent = acting?.phase === "running" || acting?.phase === "checking";
  const text = sent
    ? `${who} ${ACTING_PAST[kind] ?? "acted"}${acting?.phase === "checking" ? " · checking…" : ""}`
    : !acting || acting.mine
      ? `Running your ${kind === "agent-task" ? "AI request" : kind}…`
      : `${acting.name} is ${ACTING_VERB[kind] ?? "acting"}…`;
  return (
    <div className="pointer-events-none absolute inset-x-0 top-3 flex justify-center" role="status" aria-live="polite">
      <span className="flex items-center gap-2 rounded-full bg-black/75 px-3.5 py-2 text-sm font-medium text-white">
        <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
        {text}
      </span>
    </div>
  );
}

function ShotToast({ toast, onSave, onOpen }: { toast: { shot: Shot } | { error: string }; onSave: (s: Shot) => void; onOpen: (s: Shot) => void }) {
  return (
    <div role="status" className="absolute bottom-3.5 left-1/2 z-[5] flex w-max -translate-x-1/2 items-center gap-2.5 rounded-[14px] border border-border bg-surface p-2 whitespace-nowrap shadow-[0_12px_30px_-10px_rgb(0_0_0/0.5)]">
      {"shot" in toast ? (
        <>
          <button type="button" onClick={() => onOpen(toast.shot)} aria-label="Open the screenshot" className="rounded-md">
            <img src={toast.shot.url} alt="" className="h-[54px] w-[30px] rounded-md bg-black object-cover" />
          </button>
          <div>
            <div className="font-medium">Screenshot saved</div>
            <div className="text-xs text-muted-foreground">In Shots on this device</div>
          </div>
          <span className="w-1" />
          <Button variant="outline" size="touch-sm" onClick={() => onSave(toast.shot)}>
            <Download aria-hidden="true" />
            Save
          </Button>
        </>
      ) : (
        <div className="px-2 py-1 text-sm">{toast.error}</div>
      )}
    </div>
  );
}

function RoomEnded() {
  return (
    <main className="grid min-h-screen place-items-center p-6">
      <div className="max-w-[420px] rounded-xl border border-border bg-surface p-6 text-center">
        <h1 className="mb-1.5 text-lg font-medium">This room is not available</h1>
        <p className="m-0 text-muted-foreground">The link may have expired, or the host ended the room.</p>
      </div>
    </main>
  );
}
