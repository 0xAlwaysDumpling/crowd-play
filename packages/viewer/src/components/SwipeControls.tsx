import { Heart, X } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@phone-harness/ui/components/ui/button";
import { cn } from "@phone-harness/ui/lib/utils";
import { SWIPE_INTERVAL_MS, swipeControlsEnabled, swipePath, swipeRejection } from "../room/swipe";
import type { ActionParams, ActivityItem } from "../room/types";

interface Props {
  readonly screenSize: { readonly width: number; readonly height: number } | null;
  /** `room.canAct`: live, the turn holder in turn mode, not blocked and no action awaiting its result. */
  readonly canAct: boolean;
  /** When this device saw the last swipe `result` event, or null. */
  readonly lastSwipeAt: number | null;
  readonly swipeReady: (now: number) => boolean;
  /** `room.activity`, newest first; a rejection after a press shows next to the buttons. */
  readonly activity: readonly ActivityItem[];
  readonly onSwipe: (params: ActionParams) => void;
  readonly className?: string;
}

/**
 * "✕ Swipe left" and "♥ Swipe right" (swipe-night Requirement 5). Each sends the canned swipe
 * through the same `act()` path as the drag gesture; the Room_Server still runs every check.
 */
export function SwipeControls({ screenSize, canAct, lastSwipeAt, swipeReady, activity, onSwipe, className }: Props) {
  const [pressedAt, setPressedAt] = useState<number | null>(null);
  // Re-render when the Swipe_Interval since the last swipe result ends (Requirement 9.4).
  const [, setTick] = useState(0);
  useEffect(() => {
    if (lastSwipeAt === null) return;
    const left = lastSwipeAt + SWIPE_INTERVAL_MS - Date.now();
    if (left <= 0) return;
    const id = window.setTimeout(() => setTick((t) => t + 1), left + 10);
    return () => window.clearTimeout(id);
  }, [lastSwipeAt]);
  const enabled = swipeControlsEnabled({ canAct, ready: swipeReady(Date.now()), screenSize });
  const reason = swipeRejection(activity, pressedAt);
  const press = (dir: "left" | "right") => {
    if (!enabled || !screenSize) return;
    setPressedAt(Date.now());
    onSwipe(swipePath(dir, screenSize));
  };
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <div className="flex gap-2.5">
        <Button
          variant="outline"
          className="h-11 min-w-11 flex-1 rounded-xl border-coral bg-transparent text-[15px] text-coral [&_svg]:size-[18px]"
          disabled={!enabled}
          onClick={() => press("left")}
        >
          <X aria-hidden="true" />
          Swipe left
        </Button>
        <Button
          className="h-11 min-w-11 flex-1 rounded-xl bg-coral text-[15px] text-white hover:bg-coral hover:opacity-90 [&_svg]:size-[18px] [&_svg]:fill-current"
          disabled={!enabled}
          onClick={() => press("right")}
        >
          <Heart aria-hidden="true" />
          Swipe right
        </Button>
      </div>
      {reason && (
        <p role="status" className="m-0 text-[13px] text-error">
          {reason}
        </p>
      )}
    </div>
  );
}
