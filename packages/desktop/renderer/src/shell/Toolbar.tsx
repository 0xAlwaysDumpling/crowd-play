// One Toolbar per page (Req 3.5): the page title, optional details next to it, and the page
// actions on the right. The bar drags the window (Req 3.7); index.css keeps its buttons,
// inputs and links clickable with no-drag.
import type { ReactNode } from "react";

export interface ToolbarProps {
  readonly title: string;
  /** Shown right after the title, e.g. a Live pill or "Step 1 of 3". */
  readonly meta?: ReactNode;
  /** Page actions, aligned right. */
  readonly actions?: ReactNode;
}

export function Toolbar({ title, meta, actions }: ToolbarProps) {
  return (
    <header className="drag-region flex h-14 shrink-0 items-center gap-3 border-b border-border px-6">
      <h1 className="m-0 truncate text-base font-medium">{title}</h1>
      {meta}
      <span className="flex-1" />
      {actions ? <div className="flex items-center gap-2">{actions}</div> : null}
    </header>
  );
}
