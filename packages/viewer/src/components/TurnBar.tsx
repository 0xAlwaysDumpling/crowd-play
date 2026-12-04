import { useLayoutEffect, useRef } from "react";
import { cn } from "@phone-harness/ui/lib/utils";
import type { TurnView } from "../room/layout";

const TONE = { neutral: "text-muted-foreground", attention: "text-attention", error: "text-error" } as const;

/**
 * Turn holder, time left as a bar and a countdown, and "You're next" (Requirement 17.4).
 * "Your turn" uses the brand green (Requirement 17.5).
 */
export function TurnBar({ view, wide }: { view: TurnView; wide: boolean }) {
  const mine = view.kind === "turn" && view.mine;
  return (
    <div
      className={cn(
        "flex min-h-11 items-center gap-2.5 rounded-xl border px-3.5 py-2.5",
        mine ? "border-live bg-live-soft" : "border-border bg-panel",
        wide ? "col-start-1 row-start-2 mx-auto mt-4 w-[min(520px,calc(100%-40px))]" : "mx-4",
      )}
    >
      {view.kind === "status" ? (
        <p role="status" className={cn("m-0 truncate text-sm", TONE[view.tone])}>
          {view.text}
        </p>
      ) : (
        <>
          <strong role="status" className="font-medium whitespace-nowrap">
            {view.label}
          </strong>
          {view.left !== null && <Meter left={view.left} />}
          {view.left === null && <span className="flex-1" />}
          {view.countdown && (
            <span className="font-medium tabular-nums" aria-label={`${view.countdown} left`}>
              {view.countdown}
            </span>
          )}
          {view.queue && <span className="text-[13px] whitespace-nowrap text-muted-foreground">{view.queue}</span>}
        </>
      )}
    </div>
  );
}

/** The time-left bar; its width goes through the CSSOM, not a style attribute (CSP style-src 'self'). */
function Meter({ left }: { left: number }) {
  const fill = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    fill.current?.style.setProperty("--turn-left", String(left));
  }, [left]);
  return (
    <span className="h-1.5 flex-1 overflow-hidden rounded-md bg-foreground/12" aria-hidden="true">
      <span ref={fill} className="block h-full w-[calc(var(--turn-left,0)*100%)] rounded-md bg-live transition-[width] duration-300 ease-linear" />
    </span>
  );
}
