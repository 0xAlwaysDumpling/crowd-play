// The Room screen's rules summary: one pill per rule (prototype "rules-sum"), e.g.
// "Take turns · 30 s", "Tap, swipe, type", "Blurred screenshots", "AI off".
import { Badge } from "@phone-harness/ui/components/ui/badge";
import { cn } from "@phone-harness/ui/lib/utils";
import type { RoomRules } from "./presets";
import { summarizeRules } from "./rulesEdit";

export function RulesSummary({ rules, aiConfigured, className }: { rules: RoomRules; aiConfigured: boolean; className?: string }) {
  return (
    <ul aria-label="Current room rules" className={cn("m-0 flex list-none flex-wrap items-center gap-2 p-0", className)}>
      {summarizeRules(rules, aiConfigured).map((text) => (
        <li key={text}>
          <Badge variant="secondary">{text}</Badge>
        </li>
      ))}
    </ul>
  );
}
