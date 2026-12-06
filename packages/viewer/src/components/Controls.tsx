import { Hand, Heart, Keyboard, WandSparkles, X } from "lucide-react";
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
  /** Which way the box starts when both are allowed. */
  readonly initialMode?: "type" | "ai";
  /** Focus the box when it appears (the phone dock opens it on demand). */
  readonly autoFocus?: boolean;
}

/**
 * One input for typing into the phone and for asking the AI. A two-way switch above it
 * says which one a message goes to (Requirement 17.8); in AI mode the whole box is tinted
 * and marked with the wand. The switch is hidden when the room has no AI (17.9).
 */
export function PhoneComposer({ canType, canAsk, disabled, keyboard, onAction, className, initialMode = "type", autoFocus = false }: ComposerProps) {
  // Typing is the default; with typing not allowed the box asks the AI.
  const [mode, setMode] = useState<"type" | "ai">(initialMode);
  const [value, setValue] = useState("");
  const ai = canAsk && (mode === "ai" || !canType);
  if (!canType && !canAsk) return null;
  // When the room has the AI, typed words always go through it: it finds the text field,
  // taps it and types them, whatever the phone shows. Without the AI the words go straight
  // in, which needs the phone's keyboard up.
  const viaAi = !ai && canAsk;
  const noKeyboard = !ai && !viaAi && keyboard === false;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!value.trim() || disabled || noKeyboard) return;
    onAction(
      ai
        ? { kind: "agent-task", instruction: value.trim() }
        : viaAi
          ? { kind: "agent-task", instruction: typeInstruction(value) }
          : { kind: "text", value },
    );
    setValue("");
  };
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      {canAsk && canType && (
        <div className="flex self-start rounded-xl bg-sunken p-1" role="group" aria-label="Send to">
          <button
            type="button"
            aria-pressed={!ai}
            onClick={() => setMode("type")}
            className={cn("flex h-8 items-center gap-1.5 rounded-lg px-3 text-[13px] text-muted-foreground", !ai && "bg-surface font-medium text-foreground shadow-sm")}
          >
            <Keyboard className="size-4" aria-hidden="true" />
            Type into phone
          </button>
          <button
            type="button"
            aria-pressed={ai}
            onClick={() => setMode("ai")}
            className={cn("flex h-8 items-center gap-1.5 rounded-lg px-3 text-[13px] text-muted-foreground", ai && "bg-ai font-medium text-white shadow-sm")}
          >
            <WandSparkles className="size-4" aria-hidden="true" />
            Ask AI
          </button>
        </div>
      )}
      <form className="flex gap-2" onSubmit={submit}>
        <div className="relative min-w-0 flex-1">
          {ai && <WandSparkles className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ai" aria-hidden="true" />}
          <Input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            maxLength={ai ? 300 : viaAi ? TYPE_VIA_AI_MAX : 500}
            disabled={noKeyboard}
            className={cn(ai && "border-ai/60 bg-ai/8 pl-9 focus-visible:border-ai focus-visible:ring-ai/30")}
            placeholder={ai ? "Ask the AI to do something…" : noKeyboard ? "Tap a text field on the phone to type" : "Type into the phone"}
            aria-label={ai ? "Ask the AI to do something on the phone" : "Text to type into the phone"}
            enterKeyHint="send"
            autoFocus={autoFocus}
          />
        </div>
        <Button type="submit" size="touch" className={cn(ai && "bg-ai text-white hover:bg-ai/90")} disabled={disabled || noKeyboard || !value.trim()}>
          {ai && <WandSparkles aria-hidden="true" />}
          {ai ? "Ask AI" : "Send"}
        </Button>
      </form>
    </div>
  );
}

/** The longest text the AI types for a friend: its instruction must stay within 300 characters. */
export const TYPE_VIA_AI_MAX = 240;

/** What the AI is asked when a friend types words into the phone. */
export function typeInstruction(text: string): string {
  return `Tap the text field and type exactly: ${text.slice(0, TYPE_VIA_AI_MAX)}`;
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
