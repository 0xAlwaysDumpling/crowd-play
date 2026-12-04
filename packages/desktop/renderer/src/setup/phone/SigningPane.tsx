// Step 1 Apple signing, iPhone only (Req 8.6), after prototype.html `#t-setup-signing`:
// the signing teams found on this Mac as a radio list with each team's ID and expiry, an
// Enter a Team ID option, and the runner bundle ID prefilled with a suggestion. Ports
// app.js renderSigning / pickTeam / the team dialog / the signing form: the same
// `refreshSigningTeams` and `setSigningInfo` calls, the bundle ID following the picked
// team until the Host types their own, and Save moving on to Connect and check.
import { useEffect, useState } from "react";
import { Button } from "@phone-harness/ui/components/ui/button";
import { Card, CardAction, CardHeader, CardTitle } from "@phone-harness/ui/components/ui/card";
import { Input } from "@phone-harness/ui/components/ui/input";
import { SetupHero } from "../SetupHero";
import { previousPhoneStage } from "../steps";
import type { SetupStepProps } from "../types";
import {
  initialSigningDraft,
  isCustomTeam,
  isTeamId,
  normalizeTeamId,
  pickTeam,
  type Signing,
  type SigningDraft,
  suggestedBundleOf,
  TEAM_ID_ERROR,
  teamDetailOf,
} from "./phoneSetup";

export function SigningPane(props: SetupStepProps) {
  const g = props.state.setup.signing;
  return (
    <div className="setup-task">
      <SetupHero title="Sign the control runner">
        iPhones only run apps signed by an Apple developer account. The app signs a small runner with yours.
      </SetupHero>
      {g ? <SigningForm {...props} signing={g} /> : <p className="m-0 text-sm text-muted-foreground">Loading signing teams…</p>}
    </div>
  );
}

function SigningForm({ state, call, setPhoneStage, signing: g }: SetupStepProps & { readonly signing: Signing }) {
  /** The Host's edits; null until they change something, so saved values keep showing (app.js signingDirty). */
  const [edited, setEdited] = useState<SigningDraft | null>(null);
  /** True while the Enter a Team ID option is picked and its field is open. */
  const [customOpen, setCustomOpen] = useState(false);
  const [customText, setCustomText] = useState("");
  const [customError, setCustomError] = useState<string | null>(null);
  const [looking, setLooking] = useState(false);
  const [saving, setSaving] = useState(false);
  /** Set by Save; cleared once the saved values show up in state, then the Host moves on. */
  const [awaitingSave, setAwaitingSave] = useState<SigningDraft | null>(null);

  const draft = edited ?? initialSigningDraft(g);
  const team = normalizeTeamId(draft.teamId);
  const custom = isCustomTeam(g, team);
  const suggestion = suggestedBundleOf(g, team);

  useEffect(() => {
    if (!awaitingSave || state.setup.needsSigningInfo) return;
    if (g.teamId !== normalizeTeamId(awaitingSave.teamId) || g.bundleId !== awaitingSave.bundleId.trim()) return;
    setAwaitingSave(null);
    setEdited(null);
    setPhoneStage("connect");
  }, [awaitingSave, g.teamId, g.bundleId, state.setup.needsSigningInfo, setPhoneStage]);

  const edit = (next: SigningDraft) => {
    setAwaitingSave(null);
    setEdited(next);
  };
  const chooseTeam = (teamId: string) => {
    setCustomOpen(false);
    setCustomError(null);
    edit(pickTeam(g, draft, teamId));
  };
  const openCustom = () => {
    setCustomOpen(true);
    setCustomError(null);
    setCustomText(custom ? team : "");
  };
  const applyCustom = () => {
    if (!isTeamId(customText)) {
      setCustomError(TEAM_ID_ERROR);
      return;
    }
    chooseTeam(normalizeTeamId(customText));
  };
  const lookAgain = async () => {
    setLooking(true);
    try {
      await call("refreshSigningTeams");
    } finally {
      setLooking(false);
    }
  };
  const save = async () => {
    setSaving(true);
    try {
      setAwaitingSave(draft);
      await call("setSigningInfo", draft.teamId, draft.bundleId);
    } finally {
      setSaving(false);
    }
  };
  const back = previousPhoneStage(state.platform, "signing");
  const customChecked = customOpen || custom;

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Card>
        <CardHeader>
          <CardTitle id="s1-team-label">Signing team</CardTitle>
          <span className="text-xs text-muted-foreground">Found on this Mac</span>
          <CardAction>
            <Button variant="ghost" size="sm" disabled={looking} onClick={() => void lookAgain()}>
              {looking ? "Looking…" : "Look again"}
            </Button>
          </CardAction>
        </CardHeader>
        <div className="s1-options" role="radiogroup" aria-labelledby="s1-team-label" aria-busy={looking || undefined}>
          {g.teams.map((t) => (
            <label key={t.teamId} className="s1-option">
              <input
                type="radio"
                name="s1-team"
                value={t.teamId}
                checked={!customOpen && t.teamId === team}
                onChange={() => chooseTeam(t.teamId)}
              />
              <span className="min-w-0">
                <span className="block font-medium">{t.name}</span>
                <span className="block font-mono text-xs text-muted-foreground">{teamDetailOf(t)}</span>
              </span>
            </label>
          ))}
          {g.teams.length === 0 ? <p className="s1-option-note">No signing certificate found on this Mac yet.</p> : null}
          <label className="s1-option">
            <input type="radio" name="s1-team" value="" checked={customChecked} onChange={openCustom} onClick={() => custom && !customOpen && openCustom()} />
            <span className="min-w-0">
              <span className="block font-medium">{custom && !customOpen ? "Other team" : "Enter a Team ID"}</span>
              <span className={custom && !customOpen ? "block font-mono text-xs text-muted-foreground" : "block text-xs text-muted-foreground"}>
                {custom && !customOpen ? `${team} · click to change` : "Type one in yourself"}
              </span>
            </span>
          </label>
          {customOpen ? (
            <div className="s1-custom">
              <p className="m-0 text-xs text-muted-foreground">
                A 10-character code for your Apple developer account. Find it in Xcode › Settings › Accounts: select your Apple ID and it is listed under Team.
              </p>
              <div className="flex gap-2">
                <Input
                  aria-label="Team ID"
                  className="font-mono"
                  maxLength={10}
                  placeholder="ABCDE12345"
                  autoComplete="off"
                  spellCheck={false}
                  autoFocus
                  value={customText}
                  onChange={(e) => {
                    setCustomText(e.target.value);
                    setCustomError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      applyCustom();
                    }
                  }}
                />
                <Button variant="outline" onClick={applyCustom}>
                  Use this team
                </Button>
              </div>
              {customError ? (
                <p className="m-0 text-xs text-error" role="alert">
                  {customError}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      </Card>
      <Card className="gap-2 p-4">
        <label htmlFor="s1-bundle" className="text-sm font-medium">
          Runner bundle ID{" "}
          <span className="text-xs font-normal text-muted-foreground">You make it up. It must be unique, so it includes your name and team.</span>
        </label>
        <div className="flex gap-2">
          <Input
            id="s1-bundle"
            className="font-mono"
            maxLength={100}
            placeholder="com.yourname.phoneharness"
            autoComplete="off"
            spellCheck={false}
            value={draft.bundleId}
            onChange={(e) => edit({ ...draft, bundleId: e.target.value })}
          />
          {draft.bundleId !== suggestion ? (
            <Button variant="outline" onClick={() => edit({ ...draft, bundleId: suggestion })}>
              Use suggested
            </Button>
          ) : null}
        </div>
      </Card>
      <div className="s1-bar">
        {back ? (
          <Button variant="ghost" size="sm" onClick={() => setPhoneStage(back)}>
            Back
          </Button>
        ) : null}
        <span className="ml-auto text-xs text-muted-foreground">Saved on this Mac</span>
        <Button type="submit" disabled={saving || !team}>
          {saving ? "Saving…" : "Save and continue"}
        </Button>
      </div>
    </form>
  );
}

/** Signing help for the Setup_Preview (Req 8.7), from app.js's signing help dialog. */
export function SigningHelp() {
  return (
    <>
      <div className="s1-info">
        <strong>No developer account yet?</strong>
        <span>Any Apple ID works. A free account gives you a Personal Team.</span>
        <ol>
          <li>Install Xcode from the Mac App Store and open it once.</li>
          <li>Xcode › Settings › Accounts, press + and sign in with your Apple ID.</li>
          <li>Manage Certificates › + › Apple Development.</li>
          <li>Come back and press Look again.</li>
        </ol>
      </div>
      <div className="s1-info">
        <strong>Free team: 7 days</strong>
        <span>
          With a free Personal Team, Apple makes the runner&apos;s signature last 7 days. When it runs out, the phone connection stops: come back
          here and run Sign the phone control runner again.
        </span>
      </div>
    </>
  );
}
