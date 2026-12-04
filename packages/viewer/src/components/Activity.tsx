import { CircleAlert, CircleCheck, CircleHelp, CircleX } from "lucide-react";
import { cn } from "../lib/utils";
import { proofImageUrl } from "../room/api";
import type { ActivityItem } from "../room/types";

const RESULT_LABEL = { succeeded: "Done", failed: "Did not work", uncertain: "Not sure it worked" } as const;

const TONE = {
  succeeded: "border-l-success bg-success/10",
  failed: "border-l-error bg-error/10",
  uncertain: "border-l-attention bg-attention/10",
  rejected: "border-l-border bg-muted",
} as const;

export function Activity({ items }: { items: readonly ActivityItem[] }) {
  if (items.length === 0) return null;
  return (
    <section aria-label="Recent actions" aria-live="polite" className="flex flex-col gap-1.5">
      {items.map((item) => (
        <Row key={item.id} item={item} />
      ))}
    </section>
  );
}

function Row({ item }: { item: ActivityItem }) {
  if (item.kind === "result") {
    const { proof } = item;
    const Icon = proof.result === "succeeded" ? CircleCheck : proof.result === "failed" ? CircleX : CircleHelp;
    return (
      <div className={cn("rounded-md border-l-2 px-3 py-2 text-sm", TONE[proof.result])}>
        <div className="flex items-start gap-2">
          <Icon className="mt-0.5 size-4 shrink-0 opacity-80" aria-hidden="true" />
          <span>
            {item.mine ? "You: " : ""}
            {proof.description} <span className="text-muted-foreground">· {RESULT_LABEL[proof.result]}</span>
          </span>
        </div>
        {(proof.beforeImage || proof.afterImage) && (
          <div className="mt-2 grid grid-cols-2 gap-2">
            {proof.beforeImage && <img className="rounded-md border border-border" alt="Before" src={proofImageUrl(proof.beforeImage)} />}
            {proof.afterImage && <img className="rounded-md border border-border" alt="After" src={proofImageUrl(proof.afterImage)} />}
          </div>
        )}
      </div>
    );
  }
  return (
    <div className={cn("flex items-start gap-2 rounded-md border-l-2 px-3 py-2 text-sm", item.kind === "uncertain" ? TONE.uncertain : TONE.rejected)}>
      <CircleAlert className="mt-0.5 size-4 shrink-0 opacity-80" aria-hidden="true" />
      <span>{item.message}</span>
    </div>
  );
}
