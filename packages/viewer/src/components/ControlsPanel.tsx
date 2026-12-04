import { Hand } from "lucide-react";
import type { ReactNode } from "react";
import type { RoomTheme } from "../room/types";

/** Under swipe night the hint sits under the phone screen (swipe-night Requirement 5.7). */
export const SWIPE_HINT = "Drag left or right on the card to swipe.";

interface Props {
  /** The combined input (type box / Ask the AI). */
  readonly children: ReactNode;
  readonly theme?: RoomTheme;
  /** The Swipe_Controls; when given they replace the type box (swipe-night Requirement 5.1). */
  readonly swipe?: ReactNode;
}

/** The Controls tab under 900px: the gesture hint and the combined input (Requirement 17.6). */
export function ControlsPanel({ children, theme = "default", swipe }: Props) {
  return (
    <div className="flex flex-col gap-2.5 px-4 py-3.5">
      <GestureHint theme={theme} />
      {swipe ?? children}
    </div>
  );
}

/** The gesture hint line; the swipe night wording under that theme. */
export function GestureHint({ theme = "default" }: { readonly theme?: RoomTheme }) {
  return (
    <p className="m-0 flex items-center gap-2 text-[13px] text-muted-foreground [&_svg]:size-4">
      <Hand aria-hidden="true" />
      {theme === "swipe-night" ? SWIPE_HINT : "Tap the screen to tap. Drag to swipe."}
    </p>
  );
}
