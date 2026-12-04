// The Icon_Rail: the 60px Sidebar shown below 1100px (Req 18.3). Icons only, each label as
// a tooltip on hover (Req 18.7), and the Status_Block's dots in the status slot.
import { Moon, Sun } from "lucide-react";
import type { ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@phone-harness/ui/components/ui/tooltip";
import { cn } from "@phone-harness/ui/lib/utils";
import { JOIN_NAV, MAIN_NAV, type NavItem } from "./nav";
import type { NavId, Route } from "./routes";
import { BrandMark, type ShellNavProps, navItemClass, themeToggleLabel } from "./Sidebar";

const railItemClass = cn(navItemClass, "relative size-10 justify-center px-0");

/** One rail button with its label as a tooltip on the right. */
export function RailButton({ label, current, onClick, children }: { label: string; current?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger className={railItemClass} aria-label={label} aria-current={current ? "page" : undefined} onClick={onClick}>
        {children}
      </TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

function RailNav({ item, current, onNavigate, children }: { item: NavItem; current: NavId; onNavigate: (r: Route) => void; children?: ReactNode }) {
  const Icon = item.icon;
  return (
    <RailButton label={item.label} current={item.id === current} onClick={() => onNavigate(item.route)}>
      <Icon aria-hidden="true" />
      {children}
    </RailButton>
  );
}

export function IconRail({ current, live, dark, onNavigate, onToggleTheme, status }: ShellNavProps) {
  return (
    <aside className="shell-rail shell-inset drag-region flex h-full w-[60px] flex-col items-center gap-1 border-r border-border bg-sidebar px-2 pb-2.5" aria-label="Sidebar">
      <div className="pb-4">
        <BrandMark />
      </div>
      <nav aria-label="Main" className="flex flex-col items-center gap-1">
        {MAIN_NAV.map((item) => (
          <RailNav key={item.id} item={item} current={current} onNavigate={onNavigate}>
            {item.id === "room" && live ? (
              <>
                <span className="absolute top-2 right-2 size-1.5 rounded-full bg-success" aria-hidden="true" />
                <span className="sr-only">Live</span>
              </>
            ) : null}
          </RailNav>
        ))}
      </nav>
      <div className="flex-1" />
      {status}
      <div className="mt-2 flex flex-col items-center gap-1 border-t border-border pt-2">
        <RailNav item={JOIN_NAV} current={current} onNavigate={onNavigate} />
        <RailButton label={themeToggleLabel(dark)} onClick={onToggleTheme}>
          {dark ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
        </RailButton>
      </div>
    </aside>
  );
}
