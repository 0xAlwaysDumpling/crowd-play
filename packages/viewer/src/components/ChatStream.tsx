import { WandSparkles } from "lucide-react";
import { useEffect, useRef } from "react";
import { cn } from "../lib/utils";
import { actionLine, actionPhrase, formatClock } from "../room/stream";
import type { ActionEntry, ChatEntry, StreamItem } from "../room/types";
import { Avatar } from "./TopBar";

const DOT: Record<ActionEntry["result"], string> = {
  succeeded: "bg-success",
  failed: "bg-destructive",
  uncertain: "bg-attention",
  rejected: "bg-muted-foreground/60",
};

/**
 * Chat messages and phone actions in one time-ordered list (Requirements 16.1 to 16.4,
 * 17.12). Every piece of chat text is a React text child, so nothing in it is ever
 * interpreted as markup.
 */
export function ChatStream({ items, me, className }: { items: readonly StreamItem[]; me: string | null; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const last = items[items.length - 1];
  const lastKey = last ? `${last.type}:${last.entry.id}` : "";
  // Follow new entries, unless the friend scrolled up to read.
  const stick = useRef(true);
  useEffect(() => {
    const lastIsMine = last?.type === "chat" ? last.entry.viewerId === me : Boolean(last?.entry && "mine" in last.entry && last.entry.mine);
    const b = box.current;
    // Scroll only the log: scrollIntoView could also move the fixed page layout.
    if (b && (stick.current || lastIsMine)) b.scrollTop = b.scrollHeight;
  }, [lastKey, last, me]);
  const onScroll = () => {
    const b = box.current;
    if (b) stick.current = b.scrollHeight - b.scrollTop - b.clientHeight < 80;
  };

  return (
    <div ref={box} onScroll={onScroll} role="log" aria-label="Room chat and actions" aria-live="polite" className={cn("flex min-h-0 flex-1 flex-col gap-2.5 overflow-auto px-4 py-2.5", className)}>
      {items.length === 0 && <p className="m-auto max-w-[260px] text-center text-[13px] text-muted-foreground">Say hi. Messages and taps from everyone show up here.</p>}
      {items.map((item) =>
        item.type === "chat" ? <ChatRow key={`c:${item.entry.id}`} entry={item.entry} mine={item.entry.viewerId === me} /> : <ActionRow key={`a:${item.entry.id}`} entry={item.entry} />,
      )}
    </div>
  );
}

function ActionRow({ entry }: { entry: ActionEntry }) {
  return (
    <div className="flex items-center justify-center gap-2 px-6 text-center text-[13px] text-muted-foreground">
      <span className={cn("size-2 shrink-0 rounded-full", DOT[entry.result], entry.result === "succeeded" && actionPhrase(entry.description) === "swiped left" && "bg-coral")} aria-hidden="true" />
      <span className="min-w-0">{actionLine(entry)}</span>
    </div>
  );
}

export function ChatRow({ entry, mine }: { entry: ChatEntry; mine: boolean }) {
  if (entry.kind === "ai") return <AskRow entry={entry} mine={mine} />;
  if (entry.kind === "notice") {
    return (
      <div className="flex items-center justify-center gap-2 px-6 text-center text-[13px] text-muted-foreground">
        <span className="size-2 shrink-0 rounded-full bg-muted-foreground/40" aria-hidden="true" />
        <span className="min-w-0">{entry.text}</span>
      </div>
    );
  }
  const reaction = entry.kind === "reaction";
  if (mine) {
    return (
      <div className="flex justify-end">
        <span className="sr-only">You: </span>
        <div
          className={cn(
            "max-w-[80%] break-words whitespace-pre-wrap",
            reaction ? "text-[26px] leading-8" : "rounded-[16px_16px_4px_16px] bg-primary px-3 py-[7px] text-primary-foreground",
          )}
        >
          {entry.text}
        </div>
      </div>
    );
  }
  return (
    <div className="grid grid-cols-[28px_minmax(0,1fr)] gap-2">
      <Avatar person={{ id: entry.viewerId, name: entry.name }} size="md" />
      <div>
        <div className="text-[13px] font-medium">
          {entry.name}
          <small className="ml-1.5 text-xs font-normal text-muted-foreground">{formatClock(entry.at)}</small>
        </div>
        <div className={cn("mt-px break-words whitespace-pre-wrap", reaction && "text-[26px] leading-8")}>{entry.text}</div>
      </div>
    </div>
  );
}

/** A question asked of the AI: a tinted bubble with a wand, so it reads as "to the AI". */
function AskRow({ entry, mine }: { entry: ChatEntry; mine: boolean }) {
  const bubble = (
    <div className={cn("max-w-[85%] rounded-2xl border border-ai/45 bg-ai/12 px-3 py-[7px]", mine ? "rounded-br-[4px]" : "rounded-bl-[4px]")}>
      <div className="mb-0.5 flex items-center gap-1 text-[11px] font-medium tracking-wide text-ai uppercase">
        <WandSparkles className="size-3" aria-hidden="true" />
        {mine ? "You asked the AI" : `${entry.name} asked the AI`}
      </div>
      <div className="break-words whitespace-pre-wrap">{entry.text}</div>
    </div>
  );
  return <div className={cn("flex", mine ? "justify-end" : "justify-start pl-9")}>{bubble}</div>;
}
