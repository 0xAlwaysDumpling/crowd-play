import { Image, MessageSquare, Smartphone } from "lucide-react";
import type { ReactNode } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@phone-harness/ui/components/ui/tabs";
import { cn } from "@phone-harness/ui/lib/utils";
import type { TabId } from "../room/layout";
import type { RoomTheme } from "../room/types";

interface Props {
  readonly tabs: readonly TabId[];
  readonly active: TabId;
  readonly onChange: (tab: TabId) => void;
  /** Unread chat entries, shown as a badge on the Chat tab (Requirement 16.5). */
  readonly unread: number;
  readonly wide: boolean;
  readonly panes: Partial<Record<TabId, ReactNode>>;
  /** Swipe night marks the selected tab in coral (Requirement 8.2); default uses no coral (8.4). */
  readonly theme?: RoomTheme;
}

const LABEL = { controls: "Controls", chat: "Chat", shots: "Shots" } as const;
const ICON = { controls: Smartphone, chat: MessageSquare, shots: Image } as const;
const COLS = { 1: "grid-cols-1", 2: "grid-cols-2", 3: "grid-cols-3" } as const;
// Swipe night only: coral selected-tab indicator. Wide tabs get a coral tint; bottom tabs a
// coral bar along the top edge of the selected tab.
const CORAL_WIDE = "data-[active]:bg-coral-soft! data-[active]:text-coral";
const CORAL_NARROW = "before:absolute before:inset-x-[28%] before:top-0 before:h-0.5 before:rounded-full data-[active]:text-coral data-[active]:before:bg-coral";

/**
 * Under 900px a bottom tab bar switches Controls, Chat and Shots; at 900px+ Chat and
 * Shots are tabs at the top of the side panel (Requirements 17.6, 17.7). The Tabs root
 * is `display: contents` so the panel and the bottom bar sit in the page grid.
 */
export function ViewerTabs({ tabs, active, onChange, unread, wide, panes, theme = "default" }: Props) {
  const coral = theme === "swipe-night";
  const badge = unread > 0 ? (unread > 99 ? "99+" : String(unread)) : null;
  const triggers = tabs.map((t) => {
    const Icon = ICON[t];
    const label = t === "chat" && badge ? `${LABEL[t]}, ${unread} unread` : LABEL[t];
    return (
      <TabsTrigger
        key={t}
        value={t}
        aria-label={label}
        className={
          wide
            ? cn("h-11 flex-none rounded-lg px-3 data-[active]:bg-sunken data-[active]:shadow-none!", coral && CORAL_WIDE)
            : cn(
                "relative h-auto min-h-11 flex-col gap-0.5 rounded-none pt-2 pb-2.5 text-[11px] data-[active]:bg-transparent data-[active]:font-normal data-[active]:shadow-none! [&_svg]:size-[18px]",
                coral && CORAL_NARROW,
              )
        }
      >
        {!wide && <Icon aria-hidden="true" />}
        {LABEL[t]}
        {t === "chat" && badge && (
          <span
            aria-hidden="true"
            className={cn(
              "grid h-4 min-w-4 place-items-center rounded-lg bg-primary px-1 text-[10px] font-semibold text-primary-foreground",
              !wide && "absolute top-1 left-[calc(50%+6px)]",
            )}
          >
            {badge}
          </span>
        )}
      </TabsTrigger>
    );
  });
  return (
    <Tabs value={active} onValueChange={(v) => onChange(v as TabId)} className="contents">
      <section
        aria-label={LABEL[active]}
        className={cn(
          "flex min-h-0 flex-col bg-panel text-panel-foreground",
          wide ? "col-start-2 row-start-2 row-end-5 border-l border-border" : cn("border-t border-border", active !== "controls" && "h-[44dvh]"),
        )}
      >
        {wide && (
          <TabsList aria-label="Panel" className="flex h-auto w-full gap-1 rounded-none border-b border-border bg-transparent px-3 py-1.5">
            {triggers}
          </TabsList>
        )}
        {tabs.map((t) => (
          // Chat and Controls stay mounted so half-typed text survives a tab switch.
          <TabsContent key={t} value={t} keepMounted={t !== "shots"} className="flex min-h-0 flex-1 flex-col">
            {panes[t]}
          </TabsContent>
        ))}
      </section>
      {!wide && (
        <TabsList
          aria-label="Views"
          className={cn("grid h-auto w-full gap-0 rounded-none border-t border-border bg-panel p-0 pb-[env(safe-area-inset-bottom)]", COLS[tabs.length as 1 | 2 | 3])}
        >
          {triggers}
        </TabsList>
      )}
    </Tabs>
  );
}
