// The Friends_Preview (Req 9.5, 9.6): a small browser window showing what the Viewer_Page
// will offer under the current Room_Rules, after phone-design-1 prototype.html
// `#t-setup-start` `.browser` and viewer-prototype.html (turn bar, controls, tab bar).
// It renders from the rules it is given, so it follows the Rules_Editor as the Host edits.
import { Check, Heart, MessageSquareOff, X } from "lucide-react";
import type { RoomRules } from "@/rules/presets";
import { friendsPreviewOf } from "./start/startSetup";

export interface FriendsPreviewProps {
  readonly rules: RoomRules;
  readonly aiConfigured: boolean;
  /** The browser bar address, e.g. "a1b2.ngrok-free.app/r/…". */
  readonly address: string;
}

export function FriendsPreview({ rules, aiConfigured, address }: FriendsPreviewProps) {
  const m = friendsPreviewOf(rules, aiConfigured);
  const swipe = m.swipeNight;
  // Under swipe night the coral Swipe_Controls stand in for the plain Swipe chip (swipe-night Req 2.9).
  const chips = swipe ? m.actions.filter((a) => a.kind !== "swipe") : m.actions;
  return (
    <figure className="s3-browser" aria-label="What friends will see">
      <div className="s3-browser-bar" aria-hidden="true">
        <i />
        <i />
        <i />
        <span>{address}</span>
      </div>
      <div className="s3-browser-body">
        <div className="s3-mini-phone" aria-hidden="true">
          <div />
        </div>
        {m.turn.mode === "turn" ? (
          <div className="s3-turnbar" data-mode="turn" aria-label={`Take turns, ${m.turn.seconds} seconds each`}>
            <span>{m.turn.holder}</span>
            <span className="s3-meter" aria-hidden="true">
              <i />
            </span>
            <span className="font-mono">{m.turn.clock}</span>
          </div>
        ) : (
          <div className="s3-turnbar" data-mode="anarchy">
            <span>{m.turn.text}</span>
          </div>
        )}
        {swipe ? (
          <ul className="s3-swipe-btns" aria-label="Swipe controls friends get">
            {swipe.controls.map((c) => (
              <li
                key={c.dir}
                data-dir={c.dir}
                data-on={c.on}
                className={c.dir === "right" ? "border-coral bg-coral text-white" : "border-coral text-coral"}
              >
                {c.dir === "right" ? <Heart aria-hidden="true" /> : <X aria-hidden="true" />}
                {c.label}
                {c.on ? null : <span className="sr-only"> (off)</span>}
              </li>
            ))}
          </ul>
        ) : null}
        {chips.length > 0 ? (
          <ul className="s3-mini-btns" aria-label="Controls friends get">
            {chips.map((a) => (
              <li key={a.kind} data-on={a.on}>
                {a.label}
                {a.on ? null : <span className="sr-only"> (off)</span>}
              </li>
            ))}
          </ul>
        ) : null}
        <div className="s3-proof" data-proof={m.proof.mode}>
          {m.proof.mode === "result-only" ? (
            <Check className="s3-proof-icon" aria-hidden="true" />
          ) : (
            <span className="s3-proof-thumb" aria-hidden="true" />
          )}
          <span>{m.proof.text}</span>
        </div>
        <p className="s3-note" data-chat={rules.chatMute ? "muted" : "on"}>
          {rules.chatMute ? <MessageSquareOff aria-hidden="true" /> : null}
          {m.chat}
        </p>
        {m.shots ? <p className="s3-note">{m.shots}</p> : null}
        {swipe ? (
          <ul className="s3-reactions" aria-label="Reactions friends get">
            {swipe.reactions.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        ) : null}
        {swipe?.note ? (
          <p className="s3-note" data-preset="swipe-night">
            {swipe.note}
          </p>
        ) : null}
      </div>
      <ul className="s3-tabs" aria-label="Tabs friends get">
        {m.tabs.map((t) => (
          <li key={t.id} data-tab={t.id} aria-current={t.id === "controls" ? "page" : undefined} data-muted={t.muted ? "true" : undefined}>
            {t.label}
            {t.muted ? <span className="s3-tab-muted"> · muted</span> : null}
          </li>
        ))}
      </ul>
    </figure>
  );
}
