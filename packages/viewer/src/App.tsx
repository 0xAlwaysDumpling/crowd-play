import { RefreshCw } from "lucide-react";
import { Activity } from "./components/Activity";
import { Composer } from "./components/Composer";
import { PhoneScreen } from "./components/PhoneScreen";
import { Button } from "./components/ui/button";
import { StatusPill, type Tone } from "./components/ui/status-pill";
import { type Room, useRoom } from "./room/useRoom";

export function App() {
  const room = useRoom();
  if (room.connection === "ended") return <RoomEnded />;
  const { state } = room;
  return (
    <main className="mx-auto flex max-w-[480px] flex-col gap-3 p-4">
      <header className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 font-medium">
          <span className="size-5 rounded-md bg-brand" aria-hidden="true" />
          Shared phone
        </div>
        <Status room={room} />
      </header>

      <PhoneScreen
        streamUrl={room.streamUrl}
        screenSize={state?.screenSize ?? null}
        enabled={room.canAct}
        busy={room.busy}
        onAction={(p) => void room.act(p)}
        onStreamError={room.reopenStream}
      />
      <p className="m-0 text-center text-xs text-muted-foreground">Click to tap. Drag to swipe. Each action takes a few seconds.</p>

      {room.allows("text") && (
        <Composer
          label="Text to send"
          placeholder="Type text into the selected field"
          submitLabel="Send"
          icon="send"
          maxLength={500}
          disabled={!room.canAct}
          onSubmit={(value) => void room.act({ kind: "text", value })}
        />
      )}
      {room.allows("agent-task") && (
        <Composer
          label="Ask the AI to do one step"
          placeholder="Ask the AI, e.g. open Settings"
          submitLabel="Ask AI"
          icon="ai"
          maxLength={300}
          disabled={!room.canAct}
          onSubmit={(instruction) => void room.act({ kind: "agent-task", instruction })}
        />
      )}
      <div className="flex justify-center">
        <Button variant="outline" onClick={() => void room.lookAgain()} disabled={room.connection !== "live"}>
          <RefreshCw aria-hidden="true" />
          Look again
        </Button>
      </div>

      <Activity items={room.activity} />
    </main>
  );
}

function Status({ room }: { room: Room }) {
  const { state } = room;
  let tone: Tone = "neutral";
  let text: string;
  if (room.connection === "error") {
    tone = "error";
    text = room.error ?? "Could not join the room.";
  } else if (room.connection === "joining") text = "Joining…";
  else if (room.connection === "reconnecting") {
    tone = "attention";
    text = "Reconnecting…";
  } else if (room.busy) {
    tone = "attention";
    text = "Sending to the phone…";
  } else if (!state) text = "Connecting…";
  else if (state.blocked) {
    tone = "error";
    text = state.blocked.message;
  } else if (state.yourTurn) {
    tone = "success";
    text = state.mode === "anarchy" ? "Anyone can act now." : "It's your turn.";
  } else {
    text = state.queuePosition >= 0 ? `Waiting for your turn (${state.queuePosition + 1} ahead of you).` : "Waiting for your turn.";
  }
  return <StatusPill tone={tone}>{text}</StatusPill>;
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
