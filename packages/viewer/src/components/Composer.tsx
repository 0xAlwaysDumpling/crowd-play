import { Keyboard, Sparkles } from "lucide-react";
import { type FormEvent, useState } from "react";
import { Button } from "@phone-harness/ui/components/ui/button";
import { Input } from "@phone-harness/ui/components/ui/input";
import { cn } from "@phone-harness/ui/lib/utils";
import type { ComposerMode } from "../room/layout";

interface Props {
  /** The modes on offer; the toggle shows only when both are (Requirements 17.8, 17.9). */
  readonly modes: readonly ComposerMode[];
  readonly disabled: boolean;
  readonly onType: (value: string) => void;
  readonly onAsk: (instruction: string) => void;
  readonly className?: string;
}

const MODE = {
  type: { placeholder: "Type into the phone", label: "Text to type into the phone", submit: "Send", maxLength: 500 },
  ai: { placeholder: "Ask the AI, e.g. open Settings", label: "Ask the AI to do one step", submit: "Ask AI", maxLength: 300 },
} as const;

/** One input for typing into the phone and for Ask the AI, with a mode toggle. */
export function Composer({ modes, disabled, onType, onAsk, className }: Props) {
  const [chosen, setChosen] = useState<ComposerMode>("type");
  const [value, setValue] = useState("");
  if (modes.length === 0) return null;
  const mode = modes.includes(chosen) ? chosen : modes[0]!;
  const m = MODE[mode];
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!value.trim() || disabled) return;
    if (mode === "ai") onAsk(value);
    else onType(value);
    setValue("");
  };
  const other = mode === "ai" ? "type" : "ai";
  return (
    <form className={cn("flex gap-2", className)} onSubmit={submit}>
      {modes.length > 1 && (
        <Button
          variant="outline"
          className="size-11 rounded-xl p-0 [&_svg]:size-[18px]"
          aria-pressed={mode === "ai"}
          aria-label={other === "ai" ? "Switch to Ask the AI" : "Switch to typing into the phone"}
          title={other === "ai" ? "Switch to Ask the AI" : "Switch to typing into the phone"}
          onClick={() => setChosen(other)}
        >
          {other === "ai" ? <Sparkles className="text-[#D97757]" aria-hidden="true" /> : <Keyboard aria-hidden="true" />}
        </Button>
      )}
      <Input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        maxLength={m.maxLength}
        placeholder={m.placeholder}
        aria-label={m.label}
        className="h-11 flex-1 rounded-xl px-3.5 text-base"
      />
      <Button type="submit" className="h-11 rounded-xl px-4 text-[15px]" disabled={disabled || !value.trim()}>
        {mode === "ai" && <Sparkles aria-hidden="true" />}
        {m.submit}
      </Button>
    </form>
  );
}
