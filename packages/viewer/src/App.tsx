import { RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@phone-harness/ui/lib/utils";
import { ChatComposer } from "./components/ChatComposer";
import { ChatStream } from "./components/ChatStream";
import { Composer } from "./components/Composer";
import { ControlsPanel, GestureHint } from "./components/ControlsPanel";
import { JoinSheet } from "./components/JoinSheet";
import { PhoneScreen } from "./components/PhoneScreen";
import { FAB, ShotButton, ShotNotice, ShotsPanel } from "./components/Shots";
import { SwipeControls } from "./components/SwipeControls";
import { TopBar } from "./components/TopBar";
import { TurnBar } from "./components/TurnBar";
import { ViewerTabs } from "./components/ViewerTabs";
import { type TabId, aiOn, composerModes, resolveTab, turnView, visibleTabs } from "./room/layout";
import { showSwipeControls } from "./room/swipe";
import { useRoom } from "./room/useRoom";
import { useShots } from "./room/useShots";
import { WIDE_QUERY, useMediaQuery, useNow } from "./room/useViewport";

/** The phone-first Viewer_Page (Requirement 17). */
export function App() {
  const room = useRoom();
  const { setChatVisible, state } = room;
  const wide = useMediaQuery(WIDE_QUERY);
  const frame = useRef<HTMLImageElement>(null);
  const shots = useShots(room.rules?.screenshotPermission ?? false, frame, room.notifyShotSaved);
  const [chosenTab, setChosenTab] = useState<TabId>(wide ? "chat" : "controls");
  const tabs = visibleTabs(wide, shots.enabled);
  const tab = resolveTab(chosenTab, tabs);
  const joined = room.connection !== "lobby" && room.connection !== "ended";
  // Chat counts as read only while its tab is on screen (Requirement 16.5).
  const chatShown = joined && tab === "chat";
  useEffect(() => {
    setChatVisible(chatShown);
  }, [chatShown, setChatVisible]);
  const now = useNow(250, room.turnEndsAt !== null);

  if (room.connection === "ended") return <RoomEnded />;

  const view = turnView({ connection: room.connection, error: room.error, state, busy: room.busy, turnEndsAt: room.turnEndsAt, now });
  const modes = composerModes(room.allows("text"), room.allows("agent-task") && aiOn(room.rules));
  const composer = (
    <Composer
      modes={modes}
      disabled={!room.canAct}
      onType={(value) => void room.act({ kind: "text", value })}
      onAsk={(instruction) => void room.act({ kind: "agent-task", instruction })}
      className={wide ? "w-[min(520px,100%)]" : undefined}
    />
  );
  const swipeNight = room.theme === "swipe-night";
  // Swipe night: the Swipe_Controls take the type box's place (swipe-night Requirement 5.1).
  const swipe = showSwipeControls(room.theme, room.allows("swipe")) ? (
    <SwipeControls
      screenSize={state?.screenSize ?? null}
      canAct={room.canAct}
      lastSwipeAt={room.lastSwipeAt}
      swipeReady={room.swipeReady}
      activity={room.activity}
      onSwipe={(p) => void room.act(p)}
      className={wide ? "w-[min(520px,100%)]" : undefined}
    />
  ) : null;
  const input = swipe ?? (modes.length > 0 ? composer : null);

  return (
    <main
      className={cn(
        "grid h-dvh overflow-hidden pt-[env(safe-area-inset-top)]",
        wide ? "grid-cols-[minmax(0,1fr)_380px] grid-rows-[auto_auto_minmax(0,1fr)_auto]" : "grid-rows-[auto_auto_minmax(0,1fr)_auto_auto]",
      )}
    >
      <TopBar theme={room.theme} viewers={state?.viewers ?? []} live={room.connection === "live"} wide={wide} />
      <TurnBar view={view} wide={wide} />

      {/* viewer-prototype.html `.stage`: 12px / 16px padding, plus the phone's own 12px / 16px inset. */}
      <div className={cn("relative grid min-h-0 place-items-center px-4 py-3 [container-type:size]", wide && "col-start-1 row-start-3")}>
        <div className={cn("flex", wide && "relative")}>
          <PhoneScreen
            frameRef={frame}
            streamUrl={room.streamUrl}
            screenSize={state?.screenSize ?? null}
            enabled={room.canAct}
            busy={room.busy}
            onAction={(p) => void room.act(p)}
            onStreamError={room.reopenStream}
            activity={room.activity}
            theme={room.theme}
          />
          {/* Beside the phone, outside its pointer area, so pressing these never taps the phone. */}
          <div className={cn("absolute z-10 flex flex-col gap-2.5", wide ? "bottom-3 left-full ml-5" : "right-4 bottom-4")}>
            <ShotButton shots={shots} />
            <button type="button" className={FAB} title="Look again" aria-label="Look again" disabled={room.connection !== "live"} onClick={() => void room.lookAgain()}>
              <RefreshCw aria-hidden="true" />
            </button>
          </div>
          {/* w-max: the phone is narrower than the notice, so without it the notice would be squeezed and cut off. */}
          <div className={cn("absolute left-1/2 z-20 w-max -translate-x-1/2", wide ? "bottom-6" : "bottom-3.5")}>
            <ShotNotice shots={shots} />
          </div>
        </div>
      </div>

      {/* At 900px+ the input (or the Swipe_Controls) and, under swipe night, the hint sit under the phone (Req 5.7, 5.10). */}
      {wide && (input || swipeNight) && (
        <div className="col-start-1 row-start-4 flex flex-col items-center gap-2.5 px-5 pb-[18px]">
          {swipeNight && <GestureHint theme={room.theme} />}
          {input}
        </div>
      )}

      <ViewerTabs
        theme={room.theme}
        tabs={tabs}
        active={tab}
        onChange={setChosenTab}
        unread={room.unread}
        wide={wide}
        panes={{
          controls: (
            <ControlsPanel theme={room.theme} swipe={swipe}>
              {composer}
            </ControlsPanel>
          ),
          chat: (
            <>
              <ChatStream entries={room.chat} myIds={room.myChatIds} actions={room.activity} theme={room.theme} />
              <ChatComposer theme={room.theme} muted={room.rules?.chatMute ?? false} enabled={room.connection === "live"} onSend={room.sendChat} />
            </>
          ),
          // Hidden with the button while screenshots are off (Requirement 14.6).
          shots: <ShotsPanel shots={shots} />,
        }}
      />

      {room.connection === "lobby" && <JoinSheet lobby={room.lobby} error={room.error} wide={wide} onJoin={room.join} />}
    </main>
  );
}

function RoomEnded() {
  return (
    <main className="grid min-h-screen place-items-center p-6">
      <div className="max-w-[420px] rounded-xl border border-border p-6 text-center">
        <h1 className="mb-1.5 text-lg font-medium">This room is not available</h1>
        <p className="m-0 text-muted-foreground">The link may have expired, or the host ended the room.</p>
      </div>
    </main>
  );
}
