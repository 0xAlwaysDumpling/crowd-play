import type { ComponentProps } from "react";

import { cn } from "../../lib/utils";

// React 19 passes `ref` as a prop, so ComponentProps<"input"> forwards it.
export function Input({ className = "", ...rest }: ComponentProps<"input">) {
  return (
    <input
      {...rest}
      className={cn(
        // 44px tall with a 16px font, so phones do not zoom on focus (Requirements 17.10, 17.11).
        "h-11 w-full min-w-0 rounded-xl border border-border bg-background px-3.5 text-base text-foreground placeholder:text-muted-foreground",
        "outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
        className,
      )}
    />
  );
}
