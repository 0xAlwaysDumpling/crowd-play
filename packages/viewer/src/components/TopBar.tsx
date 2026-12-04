import { cn } from "../lib/utils";
import { avatarTone, initial } from "../room/stream";
import type { Person } from "../room/types";

export function Avatar({ person, size = "sm", className }: { person: Person; size?: "sm" | "md"; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "grid shrink-0 place-items-center rounded-full font-semibold text-white",
        size === "sm" ? "size-6 text-[11px]" : "size-7 text-xs",
        avatarTone(person.id),
        className,
      )}
    >
      {initial(person.name)}
    </span>
  );
}

const SHOWN = 3;

/** Phone name, Live pill and the faces of the friends present (Requirement 17.3). */
export function TopBar({ phoneName, people, live, className }: { phoneName: string; people: readonly Person[]; live: boolean; className?: string }) {
  const shown = people.slice(0, SHOWN);
  const more = people.length - shown.length;
  const label = people.length === 0 ? "Nobody else is here yet" : `Here: ${people.map((p) => p.name).join(", ")}`;
  return (
    <header className={cn("flex items-center gap-2.5 px-4 py-2.5 wide:px-5 wide:py-3", className)}>
      <span className="size-[22px] shrink-0 rounded-[7px] bg-brand" aria-hidden="true" />
      <h1 className="m-0 truncate text-[15px] font-medium">{phoneName}</h1>
      <span className="inline-flex h-[26px] shrink-0 items-center gap-1.5 rounded-full bg-sunken px-2.5 text-[13px] text-muted-foreground">
        <span className={cn("size-[7px] rounded-full", live ? "bg-destructive" : "bg-muted-foreground")} aria-hidden="true" />
        {live ? "Live" : "Offline"}
      </span>
      <span className="flex-1" />
      <span className="flex pl-1.5" role="img" aria-label={label} title={label}>
        {shown.map((p) => (
          <Avatar key={p.id} person={p} className="-ml-1.5 ring-2 ring-background" />
        ))}
        {more > 0 && (
          <span className="-ml-1.5 grid size-6 place-items-center rounded-full bg-slate-600 text-[11px] font-semibold text-white ring-2 ring-background" aria-hidden="true">
            +{more}
          </span>
        )}
      </span>
    </header>
  );
}
