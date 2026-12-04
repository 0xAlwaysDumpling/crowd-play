// Step 1 Phone type (Req 8.5), after prototype.html `#t-setup-device`: iPhone and Android
// as two selectable cards listing what each needs. Picking one calls `setPlatform` (as
// app.js's platform radios did); Continue opens the next Step 1 screen.
import { Smartphone } from "lucide-react";
import { Button } from "@phone-harness/ui/components/ui/button";
import { SetupHero } from "../SetupHero";
import { nextPhoneStage } from "../steps";
import type { SetupStepProps } from "../types";
import { nextHintOf, PLATFORM_CHOICES } from "./phoneSetup";

export function PlatformPane({ state, call, setPhoneStage }: SetupStepProps) {
  const platform = state.platform;
  const next = nextPhoneStage(platform, "platform");
  return (
    <div className="setup-task">
      <SetupHero title="Which phone are you sharing?">You can switch later. The app walks you through the rest for the one you pick.</SetupHero>
      <div className="s1-platforms" role="radiogroup" aria-label="Phone type">
        {PLATFORM_CHOICES.map((choice) => {
          const selected = choice.id === platform;
          return (
            <button
              key={choice.id}
              type="button"
              role="radio"
              aria-checked={selected}
              className="s1-platform"
              disabled={state.room.active}
              onClick={() => {
                if (!selected) void call("setPlatform", choice.id);
              }}
            >
              <span className="s1-radio" aria-hidden="true" />
              <span className="s1-glyph" aria-hidden="true">
                <Smartphone />
              </span>
              <strong className="font-medium">{choice.title}</strong>
              <ul>
                {choice.needs.map((n) => (
                  <li key={n}>{n}</li>
                ))}
              </ul>
            </button>
          );
        })}
      </div>
      <div className="s1-bar">
        <span className="text-xs text-muted-foreground">{nextHintOf(platform)}</span>
        <Button className="ml-auto" onClick={() => next && setPhoneStage(next)}>
          Continue
        </Button>
      </div>
    </div>
  );
}
