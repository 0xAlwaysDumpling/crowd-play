import type { ReactNode } from "react";

import { cn } from "../../lib/utils";

export type Tone = "neutral" | "success" | "error" | "attention";

const TONES: Record<Tone, string> = {
  neutral: "bg-muted text-muted-foreground",
  success: "bg-success/12 text-success",
  error: "bg-error/12 text-error",
  attention: "bg-attention/14 text-attention",
};

export function StatusPill({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span role="status" aria-live="polite" className={cn("inline-flex max-w-[60vw] items-center gap-1.5 rounded-full px-2.5 text-xs leading-5", TONES[tone])}>
      <span className="size-1.5 shrink-0 rounded-full bg-current" aria-hidden="true" />
      <span className="truncate">{children}</span>
    </span>
  );
}
