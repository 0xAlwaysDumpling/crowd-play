// The History_View (Req 13), app.js's "history" view inside the shell: its own Toolbar with
// Refresh, the Actions panel listing the last HISTORY_LIMIT `proofHistory` records (result,
// actor, description, time, duration, before/after screenshots) and the Messages panel
// listing `state().notices`. Panels follow the Room screen's Activity panel.
import { RotateCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Badge } from "@phone-harness/ui/components/ui/badge";
import { Button } from "@phone-harness/ui/components/ui/button";
import { Card, CardAction, CardHeader, CardTitle } from "@phone-harness/ui/components/ui/card";
import { cn } from "@phone-harness/ui/lib/utils";
import { HISTORY_LIMIT, historyRow, type HistoryItem } from "@/history/historyView";
import type { HostState } from "@/lib/bridge";
import { PageContent } from "@/shell/AppShell";
import { PAGE_TITLES } from "@/shell/routes";
import { Toolbar } from "@/shell/Toolbar";
import type { PageProps } from "./types";

export interface HistoryPageProps extends PageProps {
  /** Reads past actions. Defaults to `call("proofHistory", limit)`, which shows failures in the shell banner. */
  readonly loadHistory?: (limit: number) => Promise<readonly HistoryItem[] | undefined>;
  /** The first list to show before any read finishes (tests render with this). */
  readonly initialItems?: readonly HistoryItem[] | null;
}

const RESULT_VARIANT = { success: "success", error: "error", attention: "attention", secondary: "secondary" } as const;

export function HistoryPage({ state, call, loadHistory, initialItems = null }: HistoryPageProps) {
  const [items, setItems] = useState<readonly HistoryItem[] | null>(initialItems);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);
  const load = useCallback(async () => {
    const mine = ++seq.current;
    setLoading(true);
    const next = await (loadHistory ? loadHistory(HISTORY_LIMIT).catch(() => undefined) : call("proofHistory", HISTORY_LIMIT));
    if (mine !== seq.current) return;
    setLoading(false);
    // app.js listed nothing when the read failed; the shell banner shows the error.
    setItems((next as readonly HistoryItem[] | undefined) ?? []);
  }, [call, loadHistory]);
  // app.js read the list each time the History view opened.
  useEffect(() => {
    void load();
  }, [load]);
  return (
    <>
      <Toolbar
        title={PAGE_TITLES.history}
        meta={<span className="hide-narrow truncate text-xs text-muted-foreground">Every action with its result. Proof stays on this Mac.</span>}
        actions={
          <Button variant="outline" size="sm" disabled={loading} onClick={() => void load()}>
            <RotateCw aria-hidden="true" className={cn(loading && "animate-spin")} />
            Refresh
          </Button>
        }
      />
      <PageContent>
        <div className="history-layout">
          <ActionsPanel items={items} />
          <MessagesPanel notices={state?.notices ?? []} />
        </div>
      </PageContent>
    </>
  );
}

/** Actions: every field app.js's History list showed, with the screenshots under each row. */
function ActionsPanel({ items }: { items: readonly HistoryItem[] | null }) {
  const now = Date.now();
  const rows = (items ?? []).map((item) => historyRow(item, now));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Actions</CardTitle>
        {items ? (
          <CardAction>
            <span className="text-xs text-muted-foreground">
              {rows.length} action{rows.length === 1 ? "" : "s"}
            </span>
          </CardAction>
        ) : null}
      </CardHeader>
      {rows.length ? (
        <ul className="m-0 list-none p-0">
          {rows.map((r) => (
            <li key={r.id} className="border-t border-border px-4 py-3 first:border-t-0">
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
                <div className="min-w-0">
                  <div className="truncate font-medium">
                    {r.actor} <span className="font-normal text-muted-foreground">·</span> {r.action}
                  </div>
                  <div className="flex items-center gap-1 text-xs text-muted-foreground">
                    <Badge variant={RESULT_VARIANT[r.resultTone]}>{r.resultLabel}</Badge>
                    {r.duration ? <span>· {r.duration}</span> : null}
                  </div>
                </div>
                <span className="text-right text-xs whitespace-nowrap text-muted-foreground">
                  <span className="font-mono">{r.time}</span>
                  <span className="block">{r.when}</span>
                </span>
              </div>
              {r.shots.length ? (
                <div className="mt-3 flex flex-wrap gap-3">
                  {r.shots.map((s) => (
                    <figure key={s.label} className="m-0">
                      <img src={s.src} alt={`${s.label}: ${r.action}`} className="history-shot" />
                      <figcaption className="mt-1 text-xs text-muted-foreground">{s.label}</figcaption>
                    </figure>
                  ))}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 px-4 py-3 text-sm text-muted-foreground">{items ? "No actions yet." : "Loading…"}</p>
      )}
    </Card>
  );
}

/** Messages: app.js's notices list, newest first, with warnings in the attention colour. */
function MessagesPanel({ notices }: { notices: HostState["notices"] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Messages</CardTitle>
      </CardHeader>
      {notices.length ? (
        <ul className="m-0 list-none p-0">
          {notices.map((n, i) => (
            <li key={`${n.at}-${i}`} className="flex gap-3 border-t border-border px-4 py-2.5 text-sm first:border-t-0">
              <time className="shrink-0 font-mono text-xs leading-5 text-muted-foreground" dateTime={new Date(n.at).toISOString()}>
                {new Date(n.at).toLocaleTimeString()}
              </time>
              <span className={cn("min-w-0", n.level === "warning" && "text-attention")}>{n.message}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 px-4 py-3 text-sm text-muted-foreground">No messages.</p>
      )}
    </Card>
  );
}
