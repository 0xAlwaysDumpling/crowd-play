import { Send } from "lucide-react";
import { type FormEvent, useState } from "react";
import type { SendResult } from "../room/useRoom";
import type { StreamItem } from "../room/types";
import { ChatStream } from "./ChatStream";
import { EmojiButton } from "./EmojiButton";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

interface Props {
  readonly items: readonly StreamItem[];
  readonly me: string | null;
  readonly muted: boolean;
  readonly reactions: readonly string[];
  readonly onSend: (kind: "message" | "reaction", text: string) => Promise<SendResult>;
}

/** The chat stream with quick reactions and the message box (Requirements 16.3, 16.6, 16.7). */
export function ChatPanel({ items, me, muted, reactions, onSend }: Props) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const send = async (kind: "message" | "reaction", value: string) => {
    if (muted || sending) return;
    setSending(true);
    const r = await onSend(kind, value);
    setSending(false);
    // A refused message keeps the typed text and says why.
    if (!r.ok) setError(r.error);
    else {
      setError(null);
      if (kind === "message") setText("");
    }
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim()) void send("message", text);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ChatStream items={items} me={me} />
      <div className="flex gap-1.5 px-4 pb-2" role="group" aria-label="Quick reactions">
        {reactions.map((r) => (
          <button
            key={r}
            type="button"
            disabled={muted || sending}
            onClick={() => void send("reaction", r)}
            aria-label={`Send ${r}`}
            className="relative h-8 rounded-2xl border border-border bg-background px-2.5 text-[15px] transition-colors before:absolute before:-inset-x-0.5 before:-inset-y-1.5 hover:bg-sunken disabled:cursor-not-allowed disabled:opacity-40"
          >
            {r}
          </button>
        ))}
      </div>
      <div className="border-t border-border px-3 pt-2 pb-2.5">
        {muted && <p className="m-0 mb-2 text-[13px] text-muted-foreground">The host turned chat off.</p>}
        <form className="flex gap-2" onSubmit={submit}>
          <Input
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              if (error) setError(null);
            }}
            maxLength={300}
            disabled={muted}
            placeholder={muted ? "Chat is off" : "Message the room"}
            aria-label="Message the room"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "chat-error" : undefined}
            enterKeyHint="send"
          />
          <EmojiButton
            disabled={muted}
            onPick={(emoji) => {
              setText((t) => (t + emoji).slice(0, 300));
              if (error) setError(null);
            }}
          />
          <Button type="submit" size="touch-icon" disabled={muted || sending || !text.trim()} aria-label="Send message" title="Send message">
            <Send aria-hidden="true" />
          </Button>
        </form>
        {error && (
          <p id="chat-error" role="alert" className="m-0 mt-1.5 text-[13px] text-error">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
