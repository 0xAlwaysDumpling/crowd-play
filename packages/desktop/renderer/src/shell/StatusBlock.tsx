// The Status_Block: Phone, Sharing and AI, each a dot and a word, in the Sidebar above the
// footer (Req 4). Clicking an entry opens the screen where that subsystem is set up or fixed.
// The compact form for the Icon_Rail shows the dots only, with "Label: word" as the tooltip.
// Layout follows phone-design-1/prototype.html (.side h6, .health, .dot).
import { cn } from "@phone-harness/ui/lib/utils";
import type { HostState } from "../lib/bridge";
import { RailButton } from "./IconRail";
import type { Route } from "./routes";
import { navItemClass } from "./Sidebar";
import { type StatusTone, statusEntries, statusOf } from "./status";

export interface StatusBlockProps {
  readonly state: HostState | null | undefined;
  readonly onNavigate: (route: Route) => void;
  /** Dots only, for the Icon_Rail. */
  readonly compact?: boolean;
}

/** Brand green is kept for the ok tone; waiting uses the attention colour; off is an empty ring. */
const DOT_CLASS: Readonly<Record<StatusTone, string>> = {
  ok: "bg-live",
  waiting: "bg-attention",
  off: "border-[1.5px] border-muted-foreground bg-transparent",
};

export function StatusDot({ tone }: { tone: StatusTone }) {
  return <span className={cn("size-2 shrink-0 rounded-full", DOT_CLASS[tone])} data-tone={tone} aria-hidden="true" />;
}

export function StatusBlock({ state, onNavigate, compact = false }: StatusBlockProps) {
  const entries = statusEntries(statusOf(state));
  if (compact) {
    return (
      <div role="group" aria-label="Status" className="flex flex-col items-center gap-1">
        {entries.map((e) => (
          <RailButton key={e.id} label={`${e.label}: ${e.word}`} onClick={() => onNavigate(e.target)}>
            <StatusDot tone={e.tone} />
          </RailButton>
        ))}
      </div>
    );
  }
  return (
    <div role="group" aria-labelledby="status-block-heading" className="flex flex-col gap-1">
      <h6 id="status-block-heading" className="mx-2.5 mt-3 mb-1.5 text-xs font-medium text-muted-foreground">
        Status
      </h6>
      {entries.map((e) => (
        <button key={e.id} type="button" className={cn(navItemClass, "h-[30px] text-[13px]")} title={`${e.label}: ${e.word}`} onClick={() => onNavigate(e.target)}>
          <StatusDot tone={e.tone} />
          <span className="truncate">{e.label}</span>
          <span className="ml-auto min-w-0 truncate text-xs text-muted-foreground">{e.word}</span>
        </button>
      ))}
    </div>
  );
}
