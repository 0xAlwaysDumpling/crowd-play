import { useEffect, useRef } from "react";
import { cn } from "../../lib/utils";

/**
 * One row of the Room_Chat stream, already in display order. Shared by the Viewer_Page
 * and the Host Room_Screen so both render chat the same way (Requirement 16.8). Every
 * string here is rendered as a React text child, so no markup in it is interpreted
 * (Requirement 16.1).
 */
export type ChatStreamItem =
  | {
      readonly kind: "message";
      readonly key: string;
      readonly name: string;
      /** ms since the epoch. */
      readonly at: number;
      readonly text: string;
      /** Shown as the reader's own message, aligned right (Requirement 16.4). */
      readonly mine: boolean;
      readonly reaction?: boolean;
    }
  | {
      readonly kind: "event";
      readonly key: string;
      /** e.g. "Maya tapped the screen · done" or "Ava saved a screenshot". */
      readonly text: string;
      readonly tone: "ok" | "warn" | "bad" | "neutral";
      /**
       * Overrides the tone's dot colour: "ok" is the green success dot, "coral" the Swipe night
       * accent. Swipe night marks right swipes "ok" and left swipes "coral" (swipe-night Req 6.4).
       */
      readonly dot?: "ok" | "coral";
      /** Optional image URL for a small proof thumbnail at the end of the row. */
      readonly thumb?: string;
    };

const AVATAR = ["bg-violet-600", "bg-cyan-600", "bg-orange-600", "bg-rose-600", "bg-emerald-600", "bg-blue-600", "bg-fuchsia-600", "bg-amber-600"];

/** A stable avatar colour class for a display name. */
export function avatarClass(name: string): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return AVATAR[h % AVATAR.length]!;
}

function initial(name: string): string {
  return ([...name.trim()][0] ?? "?").toUpperCase();
}

function clock(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

const DOT = { ok: "bg-success", warn: "bg-attention", bad: "bg-error", neutral: "bg-transparent", coral: "bg-coral" } as const;

export function ChatStream({ items, className, empty = "No messages yet." }: { items: readonly ChatStreamItem[]; className?: string; empty?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const last = items.at(-1)?.key;
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [last]);
  return (
    <div
      ref={ref}
      data-slot="chat-stream"
      role="log"
      aria-label="Room chat"
      aria-live="polite"
      className={cn("flex min-h-0 flex-1 flex-col gap-2.5 overflow-auto px-4 py-2.5 text-[15px] leading-[21px]", className)}
    >
      {items.length === 0 && <p className="m-auto text-sm text-muted-foreground">{empty}</p>}
      {items.map((item) => (item.kind === "event" ? <EventRow key={item.key} item={item} /> : <MessageRow key={item.key} item={item} />))}
    </div>
  );
}

function MessageRow({ item }: { item: Extract<ChatStreamItem, { kind: "message" }> }) {
  if (item.mine) {
    return (
      <div data-mine="true" className="flex justify-end">
        <div
          data-chat-text=""
          className={cn(
            "max-w-[80%] break-words whitespace-pre-wrap",
            item.reaction ? "text-2xl leading-8" : "rounded-[16px_16px_4px_16px] bg-primary px-3 py-[7px] text-primary-foreground",
          )}
        >
          {item.text}
        </div>
      </div>
    );
  }
  return (
    <div className="grid grid-cols-[28px_minmax(0,1fr)] gap-2">
      <span aria-hidden="true" className={cn("grid size-7 place-items-center rounded-full text-xs font-semibold text-white", avatarClass(item.name))}>
        {initial(item.name)}
      </span>
      <div>
        <div className="text-[13px] font-medium">
          {item.name}
          <small className="ml-1.5 text-xs font-normal text-muted-foreground">{clock(item.at)}</small>
        </div>
        <div data-chat-text="" className={cn("mt-px break-words whitespace-pre-wrap", item.reaction && "text-2xl leading-8")}>{item.text}</div>
      </div>
    </div>
  );
}

function EventRow({ item }: { item: Extract<ChatStreamItem, { kind: "event" }> }) {
  return (
    <div className="flex items-center gap-2 pl-9 text-[13px] text-muted-foreground">
      <span aria-hidden="true" data-dot={item.dot} className={cn("size-2 shrink-0 rounded-full", DOT[item.dot ?? item.tone])} />
      <span className="break-words">{item.text}</span>
      {item.thumb && <img alt="" src={item.thumb} className="ml-auto h-10 w-[22px] shrink-0 rounded border border-border object-cover" />}
    </div>
  );
}
