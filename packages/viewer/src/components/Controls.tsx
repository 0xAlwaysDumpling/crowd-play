import { Hand, Heart, Star, X } from "lucide-react";
import { type FormEvent, useState } from "react";
import { cn } from "../lib/utils";
import { swipeAcross } from "../room/stream";
import type { ActionParams } from "../room/types";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

interface ComposerProps {
  readonly canType: boolean;
  readonly canAsk: boolean;
  readonly disabled: boolean;
  /** False when the phone shows no keyboard: typing has nowhere to go until a text field is tapped. */
  readonly keyboard?: boolean | null;
  readonly onAction: (params: ActionParams) => void;
  readonly className?: string;
}

/**
 * One input for typing into the phone and for asking the AI, with the star button as the
 * mode toggle (Requirement 17.8). The toggle is hidden when the room has no AI (17.9).
 */
export function PhoneComposer({ canType, canAsk, disabled, keyboard, onAction, className }: ComposerProps) {
  // Typing is the default; with typing not allowed the box asks the AI.
  const [mode, setMode] = useState<"type" | "ai">("type");
  const [value, setValue] = useState("");
  const ai = canAsk && (mode === "ai" || !canType);
  if (!canType && !canAsk) return null;
  const noKeyboard = !ai && keyboard === false;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!value.trim() || disabled || noKeyboard) return;
    onAction(ai ? { kind: "agent-task", instruction: value.trim() } : { kind: "text", value });
    setValue("");
  };
  return (
    <form className={cn("flex gap-2", className)} onSubmit={submit}>
      {canAsk && canType && (
        <Button
          variant="outline"
          size="touch-icon"
          aria-pressed={ai}
          title={ai ? "Switch to typing into the phone" : "Switch to Ask the AI"}
          aria-label={ai ? "Switch to typing into the phone" : "Switch to Ask the AI"}
          className={cn("text-ai", ai && "border-ai/60 bg-ai/12")}
          onClick={() => setMode(ai ? "type" : "ai")}
        >
          <Star aria-hidden="true" className={cn(ai && "fill-current")} />
        </Button>
      )}
      <Input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        maxLength={ai ? 300 : 500}
        disabled={noKeyboard}
        placeholder={ai ? "Ask the AI, e.g. open Settings" : noKeyboard ? "Tap a text field on the phone to type" : "Type into the phone"}
        aria-label={ai ? "Ask the AI to do one step" : "Text to type into the phone"}
        enterKeyHint="send"
      />
      <Button type="submit" size="touch" disabled={disabled || noKeyboard || !value.trim()}>
        {ai ? "Ask" : "Send"}
      </Button>
    </form>
  );
}

/** Swipe Night: the room allows only swipes, so two big buttons swipe the card. */
export function SwipeButtons({
  screenSize,
  disabled,
  onAction,
  className,
}: {
  screenSize: { width: number; height: number } | null;
  disabled: boolean;
  onAction: (params: ActionParams) => void;
  className?: string;
}) {
  const swipe = (dir: "left" | "right") => screenSize && onAction(swipeAcross(dir, screenSize));
  return (
    <div className={cn("flex gap-2", className)}>
      <Button variant="outline" size="touch" className="flex-1 text-coral hover:text-coral" disabled={disabled || !screenSize} onClick={() => swipe("left")}>
        <X aria-hidden="true" />
        Swipe left
      </Button>
      <Button size="touch" className="flex-1 bg-coral text-white hover:bg-coral/90" disabled={disabled || !screenSize} onClick={() => swipe("right")}>
        <Heart aria-hidden="true" className="fill-current" />
        Swipe right
      </Button>
    </div>
  );
}

export function Hint({ children }: { children: string }) {
  return (
    <p className="m-0 flex items-center gap-2 text-[13px] text-muted-foreground">
      <Hand aria-hidden="true" className="size-4 shrink-0" />
      {children}
    </p>
  );
}
