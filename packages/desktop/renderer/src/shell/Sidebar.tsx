// The full Sidebar (window 1100px and wider): brand, Room / History / Settings, the
// Status_Block slot, and a footer with Join a room and the theme toggle (Req 3.1-3.4).
// Layout follows phone-design-1/prototype.html (.side, .brand, .nav, .foot).
import { Moon, Smartphone, Sun } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@phone-harness/ui/lib/utils";
import { JOIN_NAV, MAIN_NAV, type NavItem } from "./nav";
import type { NavId, Route } from "./routes";

/** What the Sidebar and the Icon_Rail both need from the shell. */
export interface ShellNavProps {
  /** The item of the current page, marked with aria-current="page" (Req 3.4). */
  readonly current: NavId;
  /** True while a room is live: the Room item shows a Live badge (Req 3.2). */
  readonly live: boolean;
  /** Whether the dark theme is showing, for the theme toggle's icon and label. */
  readonly dark: boolean;
  readonly onNavigate: (route: Route) => void;
  readonly onToggleTheme: () => void;
  /** The Status_Block (task 3.2) renders here, above the footer. */
  readonly status?: ReactNode;
}

export const navItemClass = cn(
  "flex h-[34px] w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm text-muted-foreground outline-none",
  "hover:bg-sunken hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4 [&_svg]:shrink-0",
  "aria-[current=page]:bg-panel aria-[current=page]:font-medium aria-[current=page]:text-foreground aria-[current=page]:shadow-panel",
  "dark:aria-[current=page]:bg-sunken",
);

export function themeToggleLabel(dark: boolean): string {
  return dark ? "Switch to light mode" : "Switch to dark mode";
}

export function BrandMark() {
  return (
    <span className="brand-mark grid size-6 shrink-0 place-items-center rounded-[7px] [&_svg]:size-3.5" aria-hidden="true">
      <Smartphone />
    </span>
  );
}

function NavButton({ item, current, onNavigate, children }: { item: NavItem; current: NavId; onNavigate: (r: Route) => void; children?: ReactNode }) {
  const Icon = item.icon;
  return (
    <button type="button" className={navItemClass} aria-current={item.id === current ? "page" : undefined} onClick={() => onNavigate(item.route)}>
      <Icon aria-hidden="true" />
      <span className="truncate">{item.label}</span>
      {children}
    </button>
  );
}

/** The Live badge on the Room item: green text with a ringed dot, as in the prototype. */
function LiveBadge() {
  return (
    <span className="ml-auto inline-flex items-center gap-1.5 text-[11px] font-medium text-success">
      <span className="size-1.5 rounded-full bg-current ring-3 ring-current/20" aria-hidden="true" />
      Live
    </span>
  );
}

export function Sidebar({ current, live, dark, onNavigate, onToggleTheme, status }: ShellNavProps) {
  return (
    <aside className="shell-sidebar shell-inset drag-region flex h-full flex-col gap-1 border-r border-border bg-sidebar px-3 pb-3" aria-label="Sidebar">
      <div className="flex items-center gap-2.5 px-2 pb-4 text-[15px] font-medium">
        <BrandMark />
        <span className="truncate">Phone Harness</span>
      </div>
      <nav aria-label="Main" className="flex flex-col gap-1">
        {MAIN_NAV.map((item) => (
          <NavButton key={item.id} item={item} current={current} onNavigate={onNavigate}>
            {item.id === "room" && live ? <LiveBadge /> : null}
          </NavButton>
        ))}
      </nav>
      <div className="flex-1" />
      {status}
      <div className="mt-2 flex gap-1 border-t border-border pt-2">
        <NavButton item={JOIN_NAV} current={current} onNavigate={onNavigate} />
        <button
          type="button"
          className={cn(navItemClass, "w-[34px] flex-none justify-center px-0")}
          aria-label={themeToggleLabel(dark)}
          title={themeToggleLabel(dark)}
          onClick={onToggleTheme}
        >
          {dark ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
        </button>
      </div>
    </aside>
  );
}
