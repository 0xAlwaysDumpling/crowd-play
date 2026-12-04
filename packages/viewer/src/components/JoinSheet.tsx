import { type FormEvent, useEffect, useRef, useState } from "react";
import { friendlyPhoneName, isSwipeOnly, rulesSummary } from "../room/stream";
import type { RoomRules } from "../room/types";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

interface Props {
  readonly phoneName: string | null;
  readonly present: number;
  readonly rules: RoomRules | null;
  readonly defaultName: string;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onJoin: (name: string) => void;
}

/** Asks for a display name, with who is here and the room rules (Requirements 17.1, 17.2). */
export function JoinSheet({ phoneName, present, rules, defaultName, busy, error, onJoin }: Props) {
  const [name, setName] = useState(defaultName);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus({ preventScroll: true }), []);
  const swipe = rules ? isSwipeOnly(rules.allowedActions) : false;
  const verb = swipe ? "swiping" : "here";
  const who =
    present === 0
      ? `You're the first one here. Pick a name so friends know who's ${swipe ? "swiping" : "tapping"}.`
      : `${present} ${present === 1 ? "friend is" : "friends are"} ${verb}. Pick a name so they know who's ${swipe ? "swiping" : "tapping"}.`;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!busy) onJoin(name);
  };
  return (
    <div className="fixed inset-0 z-10 grid items-end bg-black/55 backdrop-blur-[3px] wide:items-center wide:justify-items-center">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="join-title"
        className="flex flex-col gap-3.5 rounded-t-[20px] bg-surface px-5 pt-[22px] pb-[calc(20px+env(safe-area-inset-bottom))] wide:w-[420px] wide:rounded-[20px] wide:pb-5"
      >
        <h2 id="join-title" className="m-0 text-[22px] font-semibold tracking-[-0.01em]">
          Join {friendlyPhoneName(phoneName)}
        </h2>
        <p className="m-0 text-muted-foreground">{who}</p>
        <form className="flex gap-2" onSubmit={submit}>
          <Input ref={input} value={name} onChange={(e) => setName(e.target.value)} maxLength={32} placeholder="Your name" aria-label="Your name" autoComplete="nickname" enterKeyHint="go" />
          <Button type="submit" size="touch" disabled={busy}>
            {busy ? "Joining…" : "Join"}
          </Button>
        </form>
        {error && (
          <p role="alert" className="m-0 text-[13px] text-error">
            {error}
          </p>
        )}
        {rules && (
          <ul className="m-0 flex list-none flex-wrap gap-1.5 p-0" aria-label="Room rules">
            {rulesSummary(rules).map((r) => (
              <li key={r} className="inline-flex h-[26px] items-center rounded-full bg-sunken px-2.5 text-[13px] whitespace-nowrap text-muted-foreground">
                {r}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
