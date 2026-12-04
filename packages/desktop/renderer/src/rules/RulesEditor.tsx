// The shared Rules_Editor (platform-redesign Req 7.5, 7.7-7.9, 9.1-9.4): Setup step 3 shows it
// with the preset row; the Room screen's "Edit rules" shows it in place with its own header.
// Every change goes to `onUpdate` (the caller passes `updateSettings`), and the selected preset
// is recomputed with `matchPreset`, so it clears once the rules stop matching a preset.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@phone-harness/ui/components/ui/button";
import { Card } from "@phone-harness/ui/components/ui/card";
import { Input } from "@phone-harness/ui/components/ui/input";
import { Switch } from "@phone-harness/ui/components/ui/switch";
import { SegmentedControl } from "@phone-harness/ui/components/ui/toggle-group";
import { cn } from "@phone-harness/ui/lib/utils";
import { applyPreset, matchPreset, RULES_PRESET_NAMES, rulesEqual, type RoomRules, type RulesPresetName } from "./presets";
import {
  ACTION_CHIPS,
  changeRules,
  MAX_TURN_SECONDS,
  MIN_TURN_SECONDS,
  parseTurnSeconds,
  pickRules,
  PRESET_LABELS,
  showSwipePaceWarning,
  SWIPE_PACE_WARNING,
  themeChange,
  toggleAction,
  type RulesChange,
} from "./rulesEdit";

export interface RulesEditorProps {
  /** The current Room_Rules, usually `state().settings`. */
  readonly rules: RoomRules;
  /** `state().ai.configured`. When false, Ask the AI is unavailable and Connect AI is offered (Req 7.9). */
  readonly aiConfigured: boolean;
  /** Persists a change; the caller passes `call("updateSettings", patch)` (Req 7.5). */
  readonly onUpdate: (patch: Partial<RoomRules>) => unknown;
  /** Opens Settings at the AI section ({ nav: "settings", section: "ai" }). */
  readonly onConnectAi: () => void;
  /**
   * Called with the editor's rules whenever its local copy changes (a Host edit, a preset or
   * refreshed state), before `onUpdate` has round-tripped. Setup step 3's Friends_Preview
   * follows it so it updates at once (Req 9.6).
   */
  readonly onRulesChange?: (rules: RoomRules) => void;
  /** Shows the "Start from" preset row (Setup step 3). Defaults to true. */
  readonly showPresets?: boolean;
  /** An optional header row, e.g. the Room screen's "Changes apply right away" and Done. */
  readonly header?: ReactNode;
  readonly className?: string;
}

function Chip({ pressed, disabled, onClick, children }: { pressed: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-full border px-2.5 text-[13px] whitespace-nowrap outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
        pressed ? "border-transparent bg-primary text-primary-foreground" : "border-border bg-panel text-muted-foreground hover:text-foreground",
        "disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:text-muted-foreground",
      )}
    >
      {children}
    </button>
  );
}

function Setting({ label, hint, control, id }: { label: string; hint: ReactNode; control: ReactNode; id?: string }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 border-t border-border px-4 py-3 first:border-t-0">
      <div className="min-w-0">
        <div id={id} className="text-sm font-medium">
          {label}
        </div>
        <div className="text-xs text-muted-foreground">{hint}</div>
      </div>
      {control}
    </div>
  );
}

export function RulesEditor({
  rules: incoming,
  aiConfigured,
  onUpdate,
  onConnectAi,
  onRulesChange,
  showPresets = true,
  header,
  className,
}: RulesEditorProps) {
  // Local copy so the controls answer at once while updateSettings is in flight; it follows
  // `incoming` whenever the Host state reports different rules.
  const [rules, setRules] = useState<RoomRules>(() => pickRules(incoming));
  const [selectedPreset, setSelectedPreset] = useState<RulesPresetName | null>(() => matchPreset(incoming));
  const [turnText, setTurnText] = useState(() => String(Math.round(incoming.turnDurationMs / 1000)));
  const [turnError, setTurnError] = useState<string | null>(null);
  const turnFocused = useRef(false);

  const incomingKey = JSON.stringify(pickRules(incoming));
  useEffect(() => {
    const next: RoomRules = JSON.parse(incomingKey);
    setRules((cur) => (rulesEqual(cur, next) ? cur : next));
    setSelectedPreset(matchPreset(next));
    // While the Host is typing in the field, their text wins over refreshed state.
    if (!turnFocused.current) setTurnText(String(Math.round(next.turnDurationMs / 1000)));
  }, [incomingKey]);
  // Callers pass a stable function (Setup step 3 passes its draft store's setter).
  useEffect(() => {
    onRulesChange?.(rules);
  }, [rules, onRulesChange]);

  const commit = (change: RulesChange, patch: Partial<RoomRules>) => {
    setRules(change.rules);
    setSelectedPreset(change.selectedPreset);
    void onUpdate(patch);
  };
  const update = (patch: Partial<RoomRules>) => commit(changeRules(rules, patch), patch);
  const onThemeChange = (roomTheme: RoomRules["roomTheme"]) => {
    const change = themeChange(rules, roomTheme);
    commit(change, change.patch);
  };

  const pickPreset = (name: RulesPresetName) => {
    const applied = applyPreset(name);
    setRules(applied.rules);
    setSelectedPreset(applied.selectedPreset);
    setTurnText(String(Math.round(applied.rules.turnDurationMs / 1000)));
    setTurnError(null);
    void onUpdate(applied.rules);
  };

  const onTurnChange = (text: string) => {
    setTurnText(text);
    const parsed = parseTurnSeconds(text, rules.turnDurationMs);
    if (parsed.ok) {
      setTurnError(null);
      if (parsed.turnDurationMs !== rules.turnDurationMs) update({ turnDurationMs: parsed.turnDurationMs });
    } else {
      setTurnError(parsed.message);
    }
  };

  const onTurnBlur = () => {
    turnFocused.current = false;
    // The field falls back to the last valid value once the Host leaves it (Req 7.8).
    setTurnText(String(Math.round(rules.turnDurationMs / 1000)));
    setTurnError(null);
  };

  return (
    <Card className={cn("overflow-hidden", className)} aria-label="Room rules">
      {header}
      {showPresets && (
        <div role="group" aria-label="Rules presets" className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
          <span className="mr-1 text-xs text-muted-foreground">Start from</span>
          {RULES_PRESET_NAMES.map((name) => (
            <Chip key={name} pressed={selectedPreset === name} onClick={() => pickPreset(name)}>
              {PRESET_LABELS[name]}
            </Chip>
          ))}
        </div>
      )}
      <div>
        <Setting
          label="Room theme"
          hint="Swipe night adds swipe buttons and dating app reactions for friends."
          control={
            <SegmentedControl
              ariaLabel="Room theme"
              value={rules.roomTheme}
              onValueChange={onThemeChange}
              items={[
                { value: "default", label: "Standard" },
                { value: "swipe-night", label: "Swipe night" },
              ]}
            />
          }
        />
        <Setting
          label="How friends take part"
          hint="Take turns gives one friend the phone at a time."
          control={
            <SegmentedControl
              ariaLabel="How friends take part"
              value={rules.admissionMode}
              onValueChange={(admissionMode) => update({ admissionMode })}
              items={[
                { value: "turn", label: "Take turns" },
                { value: "anarchy", label: "Anyone, any time" },
              ]}
            />
          }
        />
        <Setting
          id="rules-turn-length"
          label="Turn length"
          hint={
            turnError ? (
              <span role="alert" className="text-error">
                {turnError}
              </span>
            ) : (
              `Seconds each friend gets, ${MIN_TURN_SECONDS} to ${MAX_TURN_SECONDS}.`
            )
          }
          control={
            <div className="flex items-center gap-2">
              <Input
                type="number"
                inputMode="numeric"
                min={MIN_TURN_SECONDS}
                max={MAX_TURN_SECONDS}
                step={1}
                aria-labelledby="rules-turn-length"
                aria-invalid={turnError !== null}
                value={turnText}
                onChange={(e) => onTurnChange(e.target.value)}
                onFocus={() => {
                  turnFocused.current = true;
                }}
                onBlur={onTurnBlur}
                className={cn("h-8 w-[72px] text-right", turnError && "border-error")}
              />
              <span className="text-xs text-muted-foreground">sec</span>
            </div>
          }
        />
        {showSwipePaceWarning(rules) && (
          <p role="status" className="m-0 border-t border-border px-4 py-2.5 text-xs text-attention">
            {SWIPE_PACE_WARNING}
          </p>
        )}
        <Setting
          label="Allowed actions"
          hint={aiConfigured ? "What friends can do on the phone." : "Ask the AI needs an AI account. Connect one in Settings → AI."}
          control={
            <div role="group" aria-label="Allowed actions" className="flex flex-wrap justify-end gap-1.5">
              {ACTION_CHIPS.map((chip) => {
                const unavailable = chip.kind === "agent-task" && !aiConfigured;
                return (
                  <Chip
                    key={chip.kind}
                    pressed={!unavailable && rules.allowedActions.includes(chip.kind)}
                    disabled={unavailable}
                    onClick={() => update({ allowedActions: toggleAction(rules.allowedActions, chip.kind) })}
                  >
                    {chip.label}
                  </Chip>
                );
              })}
            </div>
          }
        />
        <Setting
          label="What friends see of each action"
          hint="Screenshots stay on this Mac either way."
          control={
            <SegmentedControl
              ariaLabel="What friends see of each action"
              value={rules.proofVisibility}
              onValueChange={(proofVisibility) => update({ proofVisibility })}
              items={[
                { value: "result-only", label: "Result only" },
                { value: "blurred", label: "Blurred" },
                { value: "full", label: "Full" },
              ]}
            />
          }
        />
        <Setting
          id="rules-screenshots"
          label="Friends can save screenshots"
          hint="Shots stay in each friend's browser until they save them."
          control={
            <Switch
              aria-labelledby="rules-screenshots"
              checked={rules.screenshotPermission}
              onCheckedChange={(screenshotPermission) => update({ screenshotPermission })}
            />
          }
        />
        <Setting
          id="rules-chat-mute"
          label="Mute room chat"
          hint="Friends can read the chat but not send messages or reactions."
          control={<Switch aria-labelledby="rules-chat-mute" checked={rules.chatMute} onCheckedChange={(chatMute) => update({ chatMute })} />}
        />
        <Setting
          id="rules-ai"
          label="Let friends ask the AI"
          hint={aiConfigured ? "The AI does one step on the phone per request." : "Connect Claude or ChatGPT in Settings → AI to turn this on."}
          control={
            aiConfigured ? (
              <Switch aria-labelledby="rules-ai" checked={rules.aiEnabled} onCheckedChange={(aiEnabled) => update({ aiEnabled })} />
            ) : (
              <Button variant="outline" size="sm" onClick={onConnectAi}>
                Connect AI
              </Button>
            )
          }
        />
      </div>
    </Card>
  );
}
