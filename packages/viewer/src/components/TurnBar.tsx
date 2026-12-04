import { useEffect, useRef, useState } from "react";
import { useCssVars } from "../lib/css-vars";
import { cn } from "../lib/utils";
import { formatCountdown } from "../room/stream";

export interface TurnView {
  readonly mode: "turn" | "anarchy";
  readonly mine: boolean;
  readonly holderName: string | null;
  /** This friend's place in the queue: 0 is next, -1 when not queued. */
  readonly queuePosition: number;
  readonly endsAt: number | null;
  readonly durationMs: number;
  /** Shown instead of the turn when something stops the room (phone busy, reconnecting). */
  readonly notice: { readonly text: string; readonly tone: "attention" | "error" | "neutral" } | null;
}

function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(t);
  }, [active]);
  return now;
}

/** Whose turn it is, the time left as a bar and a countdown (Requirements 17.4, 17.5). */
export function TurnBar({ view, className, compact = false }: { view: TurnView; className?: string; compact?: boolean }) {
  const timed = view.mode === "turn" && view.endsAt !== null;
  const now = useNow(timed);
  const left = timed ? Math.max(0, view.endsAt! - now) : 0;
  const frac = timed && view.durationMs > 0 ? Math.min(1, left / view.durationMs) : 1;
  const fill = useRef<HTMLSpanElement>(null);
  useCssVars(fill, { "--p": frac.toFixed(3) });

  // "Your turn" only means something when friends take turns.
  const turns = view.mode === "turn";
  const mine = turns && view.mine && !view.notice;
  let title: string;
  if (view.notice) title = view.notice.text;
  else if (!turns) title = "Anyone can play, any time";
  else if (view.mine) title = "Your turn";
  else if (view.holderName) title = `${view.holderName}'s turn`;
  else title = "Waiting for players";
  const after = view.notice || view.mine || view.mode === "anarchy" ? null : view.queuePosition === 0 ? "You're next" : view.queuePosition > 0 ? `${view.queuePosition} ahead of you` : null;

  return (
    <div
      className={cn(
        compact
          ? // Over the live screen on a phone: one dark pill, whatever the page theme.
            "flex h-8 max-w-full items-center gap-2 rounded-full border px-3 text-[13px] text-white backdrop-blur-md"
          : "flex min-h-11 items-center gap-2.5 rounded-xl border px-3.5 py-2.5",
        compact
          ? mine
            ? "border-brand/60 bg-[rgb(10_40_20/0.75)]"
            : "border-white/10 bg-[rgb(20_20_22/0.72)]"
          : mine
            ? "border-brand/45 bg-[color-mix(in_oklab,var(--brand)_16%,var(--surface))]"
            : "border-border bg-surface",
        view.notice?.tone === "error" && "border-destructive/50",
        view.notice?.tone === "attention" && "border-attention/50",
        className,
      )}
    >
      {/* Only the title is announced; the ticking countdown is not. */}
      <strong role="status" aria-live="polite" className={cn("font-medium", view.notice ? "min-w-0 flex-1 truncate" : "whitespace-nowrap")}>
        {title}
      </strong>
      {!view.notice && turns && (
        <>
          <span className={cn("h-1.5 overflow-hidden rounded-md", compact ? "hidden" : "flex-1 bg-foreground/12")} aria-hidden="true">
            <span ref={fill} className={cn("ph-meter block h-full rounded-md bg-brand transition-[width] duration-200", !timed && "opacity-40")} />
          </span>
          {timed && (
            <span className="font-medium tabular-nums" aria-label={`${Math.ceil(left / 1000)} seconds left`}>
              {formatCountdown(left)}
            </span>
          )}
          {after && !compact && <span className="text-[13px] whitespace-nowrap text-muted-foreground">{after}</span>}
        </>
      )}
    </div>
  );
}
