// The Settings_Page (Req 11; phone-design-1 prototype "t-settings"): a section list (AI,
// Appearance, About) beside the selected section, which is the only one shown. Each setting
// saves as it changes (settings/useAutoSave.ts), so the Toolbar says "Changes save automatically"
// in place of a Save button. Room rules are not here: they are set from the Room screen. app.js's "History and data" settings and stated limits live in About, so nothing is lost.
import { Check } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@phone-harness/ui/components/ui/button";
import { Card } from "@phone-harness/ui/components/ui/card";
import { Select } from "@phone-harness/ui/components/ui/select";
import { Switch } from "@phone-harness/ui/components/ui/switch";
import { SegmentedControl } from "@phone-harness/ui/components/ui/toggle-group";
import { cn } from "@phone-harness/ui/lib/utils";
import { bridge } from "@/lib/bridge";
import { type ThemeChoice, useTheme } from "@/lib/useTheme";
import { AiSection } from "@/settings/AiSection";
import { formatUsage, HISTORY_DAYS_OPTIONS } from "@/settings/historyData";
import { SettingRow } from "@/settings/SettingRow";
import { type AutoSave, useAutoSave } from "@/settings/useAutoSave";
import { PageContent } from "@/shell/AppShell";
import { PAGE_TITLES, type SettingsSection } from "@/shell/routes";
import { Toolbar } from "@/shell/Toolbar";
import type { PageProps } from "./types";

const SECTIONS: readonly {
  readonly id: SettingsSection;
  readonly title: string;
}[] = [
  { id: "ai", title: "AI" },
  { id: "appearance", title: "Appearance" },
  { id: "about", title: "About" },
];

const THEME_ITEMS: readonly { value: ThemeChoice; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

function Group({ id, title, children }: { id: SettingsSection; title: string; children: ReactNode }) {
  return (
    <section id={`settings-${id}`} aria-labelledby={`settings-${id}-title`} className="settings-group flex flex-col gap-2.5">
      <h2 id={`settings-${id}-title`} className="m-0 text-[15px] font-medium">
        {title}
      </h2>
      {children}
    </section>
  );
}

export function SettingsPage({ state, call, route, navigate }: PageProps) {
  const current: SettingsSection = route.nav === "settings" ? (route.section ?? "ai") : "ai";
  const autoSave = useAutoSave(state?.settings ?? null);
  const { theme, setTheme } = useTheme();

  return (
    <>
      <Toolbar
        title={PAGE_TITLES.settings}
        actions={
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Check aria-hidden="true" className="size-3.5 text-success" />
            Changes save automatically
          </span>
        }
      />
      <PageContent>
        <div className="settings-layout">
          <nav aria-label="Settings sections" className="settings-subnav">
            {SECTIONS.map((s) => (
              <button
                key={s.id}
                type="button"
                aria-current={current === s.id ? "true" : undefined}
                onClick={() => navigate({ nav: "settings", section: s.id })}
                className={cn(
                  "rounded-lg px-2.5 py-[7px] text-left whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
                  current === s.id && "bg-sunken font-medium text-foreground",
                )}
              >
                {s.title}
              </button>
            ))}
          </nav>

          <div className="flex min-w-0 flex-col gap-7">
            {current === "ai" && (
              <Group id="ai" title="AI">
                <AiSection state={state} call={call} navigate={navigate} autoSave={autoSave} />
              </Group>
            )}

            {current === "appearance" && (
              <Group id="appearance" title="Appearance">
                <Card>
                  <SettingRow
                    labelId="settings-theme"
                    label="Theme"
                    description="System follows your Mac's appearance."
                    control={<SegmentedControl ariaLabel="Theme" value={theme} onValueChange={setTheme} items={THEME_ITEMS} />}
                  />
                </Card>
              </Group>
            )}

            {current === "about" && (
              <Group id="about" title="About">
                <Card>
                  <SettingRow label="Version" control={<span className="text-sm text-muted-foreground tabular-nums">{state?.version ?? "…"}</span>} />
                  <SettingRow label="Phone connections" control={<span className="text-right text-sm text-muted-foreground">{state ? state.adapters.join(", ") : "…"}</span>} />
                </Card>
                <HistoryAndData autoSave={autoSave} onClear={() => call("clearHistory")} />
                <h3 className="m-0 mt-3 text-sm font-medium">What this version does not promise</h3>
                <Card>
                  <ul className="m-0 flex list-disc flex-col gap-2 py-3.5 pr-4 pl-8 text-[13px] text-muted-foreground">
                    {(state?.limits ?? []).map((l) => (
                      <li key={l}>{l}</li>
                    ))}
                  </ul>
                </Card>
              </Group>
            )}
          </div>
        </div>
      </PageContent>
    </>
  );
}

/** app.js's "History and data" card: what is kept, for how long, and Delete all history. */
function HistoryAndData({ autoSave, onClear }: { autoSave: AutoSave; onClear: () => Promise<unknown> }) {
  const [usage, setUsage] = useState<string>("…");
  const [hasHistory, setHasHistory] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [clearing, setClearing] = useState(false);

  const loadUsage = async () => {
    try {
      const u = await bridge().invoke("historyUsage");
      setUsage(formatUsage(u));
      setHasHistory(u.count > 0);
    } catch {
      setUsage("Could not read the history folder.");
    }
  };
  useEffect(() => {
    void loadUsage();
  }, []);

  const keepHistory = autoSave.value("keepHistory");
  const keepScreenshots = autoSave.value("keepScreenshots");
  const historyDays = autoSave.value("historyDays");
  const loaded = keepHistory !== undefined;

  return (
    <>
      <h3 className="m-0 mt-3 text-sm font-medium">History and data</h3>
      <Card>
        <SettingRow
          labelId="settings-keep-history"
          label="Save history"
          description="Each action friends take is recorded with before and after screenshots as proof. Off: actions are kept only until you quit the app."
          error={autoSave.error("keepHistory")}
          control={
            <Switch
              aria-labelledby="settings-keep-history"
              checked={keepHistory ?? false}
              disabled={!loaded}
              onCheckedChange={(checked) => void autoSave.save("keepHistory", checked)}
            />
          }
        />
        <SettingRow
          labelId="settings-keep-screenshots"
          label="Save screenshots"
          description="Off: only what happened is saved, not the screen."
          error={autoSave.error("keepScreenshots")}
          control={
            <Switch
              aria-labelledby="settings-keep-screenshots"
              checked={keepScreenshots ?? false}
              disabled={!keepHistory}
              onCheckedChange={(checked) => void autoSave.save("keepScreenshots", checked)}
            />
          }
        />
        <SettingRow
          labelId="settings-history-days"
          label="Delete history after"
          description="Older actions are deleted automatically."
          error={autoSave.error("historyDays")}
          control={
            <Select
              id="settings-history-days-select"
              ariaLabel="Delete history after"
              className="w-32"
              value={String(historyDays ?? 0)}
              disabled={!keepHistory}
              items={HISTORY_DAYS_OPTIONS}
              onValueChange={(v) => void autoSave.save("historyDays", Number(v)).then(loadUsage)}
            />
          }
        />
        <SettingRow
          label="Stored on this Mac"
          description={usage}
          control={
            confirming ? (
              <>
                <span className="text-xs text-muted-foreground">Delete every saved action and screenshot?</span>
                <Button variant="ghost" size="sm" onClick={() => setConfirming(false)} disabled={clearing}>
                  Cancel
                </Button>
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={clearing}
                  onClick={async () => {
                    setClearing(true);
                    await onClear();
                    setClearing(false);
                    setConfirming(false);
                    await loadUsage();
                  }}
                >
                  Delete history
                </Button>
              </>
            ) : (
              <Button variant="outline" size="sm" disabled={!hasHistory} onClick={() => setConfirming(true)}>
                Delete all history
              </Button>
            )
          }
        />
      </Card>
    </>
  );
}
