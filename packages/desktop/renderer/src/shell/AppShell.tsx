// The Host shell: Sidebar (or Icon_Rail below 1100px) on the left, the current page on the
// right filling the rest of the window (Req 3, 18.3, 18.6). Which sidebar shows is decided
// in index.css (.app-shell, .shell-sidebar, .shell-rail), not in JS.
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { TooltipProvider } from "@phone-harness/ui/components/ui/tooltip";
import { cn } from "@phone-harness/ui/lib/utils";
import { IconRail } from "./IconRail";
import { type ShellNavProps, Sidebar } from "./Sidebar";

export interface AppShellProps extends Omit<ShellNavProps, "status"> {
  /** Renders the Status_Block: full for the Sidebar, compact (dots only) for the Icon_Rail. */
  readonly renderStatus?: (compact: boolean) => ReactNode;
  /** The latest failed call, shown over the page until dismissed (app.js's banner). */
  readonly error?: string | null;
  readonly onDismissError?: () => void;
  /** The current page: a Toolbar followed by PageContent. */
  readonly children: ReactNode;
}

export function AppShell({ renderStatus, error, onDismissError, children, ...nav }: AppShellProps) {
  return (
    <TooltipProvider>
      <div className="app-shell h-full bg-ground text-foreground">
        <Sidebar {...nav} status={renderStatus?.(false)} />
        <IconRail {...nav} status={renderStatus?.(true)} />
        <main className="relative flex h-full min-w-0 flex-col overflow-hidden">
          {children}
          {error ? (
            <div role="alert" className="absolute top-16 right-6 left-6 z-50 ml-auto flex max-w-md items-start gap-3 rounded-xl border border-border bg-panel px-4 py-3 text-sm shadow-panel">
              <span className="flex-1 text-error">{error}</span>
              <button type="button" aria-label="Dismiss" className="text-muted-foreground hover:text-foreground [&_svg]:size-4" onClick={onDismissError}>
                <X aria-hidden="true" />
              </button>
            </div>
          ) : null}
        </main>
      </div>
    </TooltipProvider>
  );
}

/** The scrolling area under a page's Toolbar. It fills the full width: no centred column (Req 18.6). */
export function PageContent({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={cn("min-h-0 w-full flex-1 overflow-auto p-6", className)}>{children}</div>;
}
