import type { ComponentProps } from "react";
import { cn } from "../../lib/utils";

// shadcn Card, used as the redesign's raised panel: bg-panel with a border and the panel
// shadow, a header row separated by a rule, and a padded body.
export function Card({ className, ...props }: ComponentProps<"section">) {
  return (
    <section
      data-slot="card"
      className={cn("flex flex-col rounded-xl border border-border bg-panel text-panel-foreground shadow-panel", className)}
      {...props}
    />
  );
}

export function CardHeader({ className, ...props }: ComponentProps<"header">) {
  return <header data-slot="card-header" className={cn("flex items-center gap-2.5 border-b border-border px-4 py-3.5", className)} {...props} />;
}

export function CardTitle({ className, ...props }: ComponentProps<"h2">) {
  return <h2 data-slot="card-title" className={cn("m-0 text-sm font-medium", className)} {...props} />;
}

export function CardDescription({ className, ...props }: ComponentProps<"p">) {
  return <p data-slot="card-description" className={cn("m-0 text-xs text-muted-foreground", className)} {...props} />;
}

/** Pushes header actions to the right edge. */
export function CardAction({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="card-action" className={cn("ml-auto flex items-center gap-2", className)} {...props} />;
}

export function CardContent({ className, ...props }: ComponentProps<"div">) {
  return <div data-slot="card-content" className={cn("p-4", className)} {...props} />;
}

export function CardFooter({ className, ...props }: ComponentProps<"footer">) {
  return <footer data-slot="card-footer" className={cn("flex items-center gap-2 border-t border-border px-4 py-3", className)} {...props} />;
}
