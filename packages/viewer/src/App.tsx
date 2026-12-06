import { Camera, Download, ImageIcon, Keyboard, LoaderCircle, MessageSquare, WandSparkles, X } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ChatPanel } from "./components/ChatPanel";
import { PhoneComposer, SwipeButtons } from "./components/Controls";
import { JoinSheet } from "./components/JoinSheet";
import { PhoneScreen } from "./components/PhoneScreen";
import { ShotViewer, ShotsPanel } from "./components/ShotsPanel";
import { Avatar, TopBar } from "./components/TopBar";
import { TurnBar, type TurnView } from "./components/TurnBar";
import { Button } from "./components/ui/button";
import { cn } from "./lib/utils";
import { useVisibleViewport } from "./lib/viewport";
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

/** On a phone, what is open over the live screen: the typing bar or a pop-out sheet. */
type Panel = "type" | "ai" | "chat" | "shots";

function initialPanel(): Panel | null {
  const t = initialTab();
  return t === "controls" ? null : t;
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
  const [panelChoice, setPanel] = useState<Panel | null>(initialPanel);
  const panel = panelChoice === "shots" && !shotsAllowed ? null : panelChoice;
  const { setChatVisible } = room;
  const chatVisible = wide ? shown === "chat" : panel === "chat";
  useEffect(() => setChatVisible(chatVisible), [chatVisible, setChatVisible]);

  const img = useRef<HTMLImageElement>(null);
  const appRef = useRef<HTMLDivElement>(null);
  const keyboardOpen = useVisibleViewport(appRef);
  // The gesture hint is for the first moments only: gone after this friend's first action.
  const [acted, setActed] = useState(false);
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
            : state.blocked && state.blocked.flag !== "uncertain"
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
  const live = room.connection !== "error";

  const overlays = (
    <>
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

  if (!wide) {
    // Phone layout: the live screen fills the display like a native app. Nothing sits on
    // top of it: the turn, who is here and what is running live in one row under it, and
    // the rest pops out from the dock. With the keyboard open the layout fits the space
    // above it and keeps only the screen and the text box.
    const toggle = (p: Panel) => setPanel((cur) => (cur === p ? null : p));
    const typing = !swipeOnly && (panel === "type" || panel === "ai");
    const compactTyping = typing && keyboardOpen;
    return (
      <>
        <div ref={appRef} className="ph-app flex flex-col bg-black text-white" aria-hidden={showJoin || undefined}>
          <div className="ph-stage relative grid min-h-0 flex-1 place-items-center">
            <PhoneScreen
              bleed
              streamUrl={room.streamUrl}
              screenSize={state?.screenSize ?? null}
              enabled={room.canAct}
              busy={room.busy || Boolean(state?.acting)}
              onAction={(p) => {
                setActed(true);
                return room.act(p);
              }}
              onStreamError={room.reopenStream}
              imgRef={img}
              placeholder={showJoin ? "Join to see the phone" : undefined}
              remote={remoteMarker(state?.acting ?? null)}
            >
              {flash && <div className="pointer-events-none absolute inset-0 bg-white/55" aria-hidden="true" />}
            </PhoneScreen>
            {toast && <ShotToast toast={toast} onSave={(s) => downloadShot(s)} onOpen={(s) => setViewShotId(s.id)} />}
          </div>

          {!compactTyping && (
            <div className="flex shrink-0 items-center gap-2 px-3 pt-2">
              <TurnBar view={turn} compact className="min-w-0 shrink-0" />
              {(state?.acting || room.busy) && <ActingChip acting={state?.acting ?? null} />}
              <span className="flex-1" />
              {!live && <span className="shrink-0 text-[12px] text-white/60">Offline</span>}
              <PeoplePill people={people} />
            </div>
          )}
          {compactTyping && (state?.acting || room.busy) && (
            <div className="flex shrink-0 justify-center px-3 pt-2">
              <ActingChip acting={state?.acting ?? null} />
            </div>
          )}

          {typing && (
            <div className="mt-2 shrink-0 border-t border-border bg-surface px-3 pt-3 pb-2 text-foreground">
              <PhoneComposer
                key={panel}
                initialMode={panel === "ai" ? "ai" : "type"}
                autoFocus
                canType={canType}
                canAsk={canAsk}
                disabled={!room.canAct}
                keyboard={state?.keyboard ?? null}
                onAction={(p) => void room.act(p)}
              />
            </div>
          )}
          {swipeOnly && <div className="shrink-0 px-3 pt-2.5">{controls}</div>}
          {!typing && !acted && <p className="m-0 shrink-0 px-4 pt-1.5 text-center text-[12px] text-white/60">{hint}</p>}

          {!compactTyping && (
            <nav className="flex shrink-0 items-stretch justify-around px-2 pt-1.5 pb-[calc(env(safe-area-inset-bottom)+6px)]" aria-label="Room controls">
              {!swipeOnly && canType && (
                <DockButton label="Type" active={panel === "type"} onClick={() => toggle("type")} icon={<Keyboard aria-hidden="true" />} />
              )}
              {!swipeOnly && canAsk && (
                <DockButton label="Ask AI" active={panel === "ai"} onClick={() => toggle("ai")} icon={<WandSparkles aria-hidden="true" />} />
              )}
              <DockButton label="Chat" active={panel === "chat"} onClick={() => toggle("chat")} icon={<MessageSquare aria-hidden="true" />} badge={room.unread} />
              {shotsAllowed && (
                <>
                  <DockButton label="Shots" active={panel === "shots"} onClick={() => toggle("shots")} icon={<ImageIcon aria-hidden="true" />} />
                  <DockButton label="Snap" onClick={() => void takeShot()} disabled={!room.streamUrl} icon={<Camera aria-hidden="true" />} />
                </>
              )}
            </nav>
          )}
        </div>
        {(panel === "chat" || panel === "shots") && (
          <Sheet title={panel === "chat" ? "Chat" : "Shots"} onClose={() => setPanel(null)}>
            {panel === "chat" ? chatPanel : shotsPanel}
          </Sheet>
        )}
        {overlays}
      </>
    );
  }

  return (
    <>
      <div
        className={cn(
          "grid h-dvh grid-rows-[auto_auto_minmax(0,1fr)_auto_auto] overflow-hidden pt-[env(safe-area-inset-top)]",
          "wide:grid-cols-[minmax(0,1fr)_380px] wide:grid-rows-[auto_auto_minmax(0,1fr)_auto]",
        )}
        aria-hidden={showJoin || undefined}
      >
        <TopBar people={people} live={live} className="wide:col-span-2 wide:border-b wide:border-border" />
        <TurnBar view={turn} className="mx-4 wide:col-start-1 wide:mx-auto wide:mt-4 wide:w-[min(520px,calc(100%-40px))]" />

        <div className="ph-stage relative grid place-items-center px-4 py-3 wide:col-start-1 wide:row-start-3">
          <div className="relative">
            <PhoneScreen
              streamUrl={room.streamUrl}
              screenSize={state?.screenSize ?? null}
              enabled={room.canAct}
              busy={room.busy || Boolean(state?.acting)}
              onAction={(p) => room.act(p)}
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

        <div className="col-start-1 row-start-4 flex justify-center px-5 pb-[18px] [&>*]:w-[min(520px,100%)]">{controls}</div>

        <section
          aria-label="Chat and shots"
          className="col-start-2 row-span-3 row-start-2 flex min-h-0 flex-col border-l border-border bg-surface"
        >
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
          {shown === "chat" && chatPanel}
          {shown === "shots" && shotsPanel}
        </section>
      </div>
      {overlays}
    </>
  );
}

/** A button in the phone dock under the live screen. Always light on the black stage. */
function DockButton({ label, icon, onClick, active = false, disabled = false, badge = 0 }: { label: string; icon: ReactNode; onClick: () => void; active?: boolean; disabled?: boolean; badge?: number }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={active}
      className={cn(
        "relative flex min-h-11 min-w-14 flex-col items-center justify-center gap-0.5 rounded-xl px-2 py-1 text-[11px] transition-colors disabled:opacity-40 [&_svg]:size-5",
        active ? "bg-white/15 text-white" : "text-white/75 hover:bg-white/10 hover:text-white",
      )}
    >
      {icon}
      {label}
      {badge > 0 && (
        <span className="absolute top-0.5 left-[calc(50%+6px)]">
          <Badge n={badge} />
        </span>
      )}
    </button>
  );
}

/** Who else is here, as a small dark pill over the live screen. */
function PeoplePill({ people }: { people: readonly Person[] }) {
  if (people.length === 0) return null;
  const shown = people.slice(0, 2);
  const more = people.length - shown.length;
  const label = `Here: ${people.map((p) => p.name).join(", ")}`;
  return (
    <span className="flex h-8 shrink-0 items-center rounded-full border border-white/10 bg-[rgb(20_20_22/0.72)] pr-2 pl-3 backdrop-blur-md" role="img" aria-label={label}>
      {shown.map((p) => (
        <Avatar key={p.id} person={p} className="-ml-1.5 ring-2 ring-black" />
      ))}
      {more > 0 && <span className="pl-1.5 text-[12px] text-white/80">+{more}</span>}
    </span>
  );
}

/** A pop-out panel from the bottom of the screen; the live screen stays visible above it. */
function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-10 flex flex-col justify-end bg-black/40">
      <button type="button" aria-label={`Close ${title}`} className="min-h-0 flex-1 cursor-default" onClick={onClose} />
      <section
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="flex h-[min(68dvh,580px)] flex-col overflow-hidden rounded-t-[20px] bg-surface pb-[env(safe-area-inset-bottom)] text-foreground shadow-[0_-12px_30px_-10px_rgb(0_0_0/0.5)]"
      >
        <header className="flex items-center gap-2 border-b border-border px-4 py-2.5">
          <h2 className="m-0 flex-1 text-[15px] font-semibold">{title}</h2>
          <Button variant="ghost" size="icon-sm" aria-label={`Close ${title}`} onClick={onClose}>
            <X aria-hidden="true" />
          </Button>
        </header>
        <div className="flex min-h-0 flex-1 flex-col">{children}</div>
      </section>
    </div>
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
function actingText(acting: Acting | null): string {
  const kind = acting?.kind ?? "action";
  const who = !acting || acting.mine ? "You" : acting.name;
  const sent = acting?.phase === "running" || acting?.phase === "checking";
  return sent
    ? `${who} ${ACTING_PAST[kind] ?? "acted"}${acting?.phase === "checking" ? " · checking…" : ""}`
    : !acting || acting.mine
      ? `Running your ${kind === "agent-task" ? "AI request" : kind}…`
      : `${acting.name} is ${ACTING_VERB[kind] ?? "acting"}…`;
}

/** On a phone: what is running, as a small pill in the row under the live screen. */
function ActingChip({ acting }: { acting: Acting | null }) {
  // Short enough for the row under the screen: "Tapping…" rather than "Running your tap…".
  const waitingMine = (!acting || acting.mine) && acting?.phase !== "running" && acting?.phase !== "checking";
  const verb = ACTING_VERB[acting?.kind ?? ""];
  const text = waitingMine ? (verb ? `${verb[0]!.toUpperCase()}${verb.slice(1)}…` : "Sending…") : actingText(acting);
  return (
    <span role="status" aria-live="polite" className="flex h-8 min-w-0 items-center gap-1.5 rounded-full bg-white/10 px-3 text-[13px] font-medium text-white">
      <LoaderCircle className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
      <span className="truncate">{text}</span>
    </span>
  );
}

function ActingOverlay({ acting, className }: { acting: Acting | null; className?: string }) {
  const text = actingText(acting);
  return (
    <div className={cn("pointer-events-none absolute inset-x-0 top-3 flex justify-center", className)} role="status" aria-live="polite">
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
