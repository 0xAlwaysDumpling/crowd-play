import { type FormEvent, useId, useState } from "react";
import { Badge } from "@phone-harness/ui/components/ui/badge";
import { Button } from "@phone-harness/ui/components/ui/button";
import { Input } from "@phone-harness/ui/components/ui/input";
import { cn } from "@phone-harness/ui/lib/utils";
import { joinPrompt, joinTitle, rulesSummary } from "../room/layout";
import { type Lobby, normalizeTheme } from "../room/types";

interface Props {
  readonly lobby: Lobby | null;
  /** Why the last join failed, e.g. "This room is full." */
  readonly error: string | null;
  readonly wide: boolean;
  readonly onJoin: (name: string) => void;
}

/** Matches the Room server's name limit. */
const NAME_MAX = 32;

/**
 * The join sheet (Requirements 17.1, 17.2): a bottom sheet on phones and a centred
 * dialog at 900px+, asking for a display name with the head count and rules.
 */
export function JoinSheet({ lobby, error, wide, onJoin }: Props) {
  const [name, setName] = useState("");
  const titleId = useId();
  const theme = normalizeTheme(lobby?.rules.roomTheme);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim()) onJoin(name);
  };
  return (
    <div className={cn("fixed inset-0 z-50 grid bg-black/55 backdrop-blur-[3px]", wide ? "place-items-center" : "items-end")}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={cn(
          "flex flex-col gap-3.5 bg-panel px-5 pt-[22px] text-panel-foreground",
          wide ? "w-[420px] rounded-[20px] pb-5" : "rounded-t-[20px] pb-[calc(20px+env(safe-area-inset-bottom))]",
        )}
      >
        <h2 id={titleId} className="m-0 text-[22px] leading-7 font-semibold tracking-[-0.01em]">
          {joinTitle(theme)}
        </h2>
        <p className="m-0 text-muted-foreground">{joinPrompt(lobby?.viewers ?? null, theme)}</p>
        <form className="flex gap-2" onSubmit={submit}>
          <Input
            // A dialog that opens on page load: focusing the name field is what the user came for.
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={NAME_MAX}
            autoComplete="nickname"
            placeholder="Your name"
            aria-label="Your name"
            className="h-11 flex-1 rounded-xl px-3.5 text-base"
          />
          <Button type="submit" className="h-11 rounded-xl px-4 text-[15px]" disabled={!name.trim()}>
            Join
          </Button>
        </form>
        {error && (
          <p role="alert" className="m-0 text-[13px] text-error">
            {error}
          </p>
        )}
        {lobby && (
          <ul aria-label="Room rules" className="m-0 flex list-none flex-wrap gap-1.5 p-0">
            {rulesSummary(lobby.rules).map((r) => (
              <li key={r}>
                <Badge variant="secondary" className="h-[26px] px-2.5 text-[13px] font-normal">
                  {r}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
