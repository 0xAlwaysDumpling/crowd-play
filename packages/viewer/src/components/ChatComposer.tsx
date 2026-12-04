import { Send } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Button } from "@phone-harness/ui/components/ui/button";
import { Input } from "@phone-harness/ui/components/ui/input";
import type { ChatSendResult } from "../room/useRoom";
import { type ChatSendKind, type RoomTheme, reactionsFor } from "../room/types";

/** Matches the Room server's CHAT_MAX_LENGTH. */
const MAX_LENGTH = 300;

export const MUTED_TEXT = "The host turned chat off";
/** Chat input placeholder; the default theme already uses the swipe-night copy (Req 8.5). */
export const CHAT_PLACEHOLDER = "Message the room";

interface Props {
  /** Room_Rules chatMute (Requirement 16.6). */
  readonly muted: boolean;
  /** False until joined; disables sending without the mute message. */
  readonly enabled: boolean;
  readonly onSend: (kind: ChatSendKind, text: string) => Promise<ChatSendResult>;
  /** Room_Theme from the latest `rules` event; picks the reaction set (Req 3.4, 3.5). */
  readonly theme?: RoomTheme;
}

/**
 * Reaction buttons above the "Message the room" input (Requirement 16.3). A refused
 * send keeps the typed text and shows the server's reason (Requirement 16.7). The buttons come
 * from `reactionsFor(theme)`, so a theme change in a `rules` event swaps them on the next render
 * (swipe-night Requirements 3.4, 3.5).
 */
export function ChatComposer({ muted, enabled, onSend, theme = "default" }: Props) {
  const [value, setValue] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const off = muted || !enabled;

  const send = async (kind: ChatSendKind, text: string) => {
    setSending(true);
    setError(null);
    const out = await onSend(kind, text);
    setSending(false);
    if (!out.ok) {
      setError(out.message);
      return false;
    }
    return true;
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const text = value.trim();
    if (!text || off || sending) return;
    if (await send("text", text)) setValue("");
  };

  return (
    <div className="flex flex-col">
      <div className="flex gap-1.5 px-4 pb-2" role="group" aria-label="Reactions">
        {reactionsFor(theme).map((r) => (
          <button
            key={r}
            type="button"
            disabled={off}
            aria-label={`React ${r}`}
            onClick={() => void send("reaction", r)}
            className="h-11 min-w-11 rounded-full border border-border bg-background px-2.5 text-[15px] transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
          >
            {r}
          </button>
        ))}
      </div>
      <div className="border-t border-border px-3 pt-2 pb-2.5">
        {muted && <p className="m-0 pb-2 text-[13px] text-muted-foreground">{MUTED_TEXT}</p>}
        {!muted && error && (
          <p role="alert" className="m-0 pb-2 text-[13px] text-error">
            {error}
          </p>
        )}
        <form className="flex gap-2" onSubmit={(e) => void submit(e)}>
          <Input
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              if (error) setError(null);
            }}
            maxLength={MAX_LENGTH}
            placeholder={CHAT_PLACEHOLDER}
            aria-label={CHAT_PLACEHOLDER}
            disabled={off}
            className="h-11 rounded-xl text-base md:text-base"
          />
          <Button type="submit" size="icon" className="size-11 rounded-xl" aria-label="Send message" disabled={off || sending || !value.trim()}>
            <Send aria-hidden="true" />
          </Button>
        </form>
      </div>
    </div>
  );
}
