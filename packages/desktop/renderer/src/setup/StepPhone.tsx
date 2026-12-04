// Step 1 Connect your phone: the task column and the Setup_Preview for its three screens
// (Phone type, Apple signing on iPhone, Connect and check), after phone-design-1
// prototype.html `#t-setup-device`, `#t-setup-signing` and `#t-setup` (Req 8.5-8.7,
// 8.9, 8.10, 8.13, 8.14). view.phoneStage picks the screen; the panes live in setup/phone/.
import { Check, Plug } from "lucide-react";
import { phoneNameOf } from "@/shell/status";
import { ConnectPane } from "./phone/ConnectPane";
import { phonePreviewOf } from "./phone/phoneSetup";
import { PlatformPane } from "./phone/PlatformPane";
import { SigningHelp, SigningPane } from "./phone/SigningPane";
import type { SetupStepProps } from "./types";

export function StepPhone(props: SetupStepProps) {
  switch (props.view.phoneStage) {
    case "platform":
      return <PlatformPane {...props} />;
    case "signing":
      return <SigningPane {...props} />;
    default:
      return <ConnectPane {...props} />;
  }
}

/** Signing help on the Apple signing screen (Req 8.7), else a phone saying what setup waits for (Req 8.13). */
export function StepPhonePreview({ state, view }: SetupStepProps) {
  if (view.phoneStage === "signing" && state.platform === "ios") return <SigningHelp />;
  const p = phonePreviewOf(state, view.phoneStage, phoneNameOf(state.setup.summary));
  return (
    <>
      <div className="phone-mirror phone-mirror-waiting s1-phone" role="status" data-kind={p.kind}>
        <span className="s1-island" aria-hidden="true" />
        {p.kind === "waiting" ? <span className="phone-mirror-ring" aria-hidden="true" /> : null}
        {p.kind === "plug" ? <Plug className="s1-phone-icon" aria-hidden="true" /> : null}
        {p.kind === "ready" ? <Check className="s1-phone-icon s1-phone-ready" aria-hidden="true" /> : null}
        <strong className="font-medium">{p.title}</strong>
        <span className="text-[13px] opacity-60">{p.detail}</span>
      </div>
      {view.phoneStage === "connect" && !state.setup.ready ? (
        <p className="m-0 text-center text-xs text-muted-foreground">Your phone appears here once it is connected.</p>
      ) : null}
    </>
  );
}
