// Step 2 Go online, after phone-design-1 prototype.html `#t-setup-online` (Req 8.11,
// 8.12, 8.14): the task column (ngrok tokens, sharing checks, Back / Continue) and the
// Setup_Preview sharing map. The panels live in setup/online/.
import { Globe, Smartphone, SlidersHorizontal } from "lucide-react";
import { Button } from "@phone-harness/ui/components/ui/button";
import { phoneNameOf } from "@/shell/status";
import { ChecksPanel } from "./online/ChecksPanel";
import { footHintOf, sharingMapOf, type MapNode } from "./online/onlineSetup";
import { TokenPanel } from "./online/TokenPanel";
import { SetupHero } from "./SetupHero";
import type { SetupStepProps } from "./types";
export function StepOnline({ state, call, openStep }: SetupStepProps) {
  const sh = state.sharing;
  return (
    <div className="setup-task">
      <SetupHero title="Get a link for your friends">
        ngrok gives your room a public link. Only the room page is shared, never the phone connection.
      </SetupHero>
      {!sh.selected && sh.offered.length ? (
        <div className="s1-bar">
          <span className="text-sm">Choose how to share the room.</span>
          {sh.offered.map((p) => (
            <Button key={p.id} size="sm" className="ml-auto" disabled={state.room.active} onClick={() => void call("selectProvider", p.id)}>
              Use {p.displayName}
            </Button>
          ))}
        </div>
      ) : null}
      <TokenPanel state={state} call={call} />
      <ChecksPanel state={state} call={call} />
      <div className="s1-bar">
        <Button variant="ghost" size="sm" onClick={() => openStep("phone")}>
          Back
        </Button>
        {sh.ready ? null : <span className="ml-auto text-xs text-muted-foreground">{footHintOf(state)}</span>}
        <Button className={sh.ready ? "ml-auto" : undefined} disabled={!sh.ready} onClick={() => openStep("start")}>
          Continue
        </Button>
      </div>
    </div>
  );
}
const NODE_ICONS = { friends: Globe, mac: SlidersHorizontal, phone: Smartphone } as const;
function MapNodeView({ node }: { readonly node: MapNode }) {
  const Icon = NODE_ICONS[node.id];
  return (
    <li className="s2-node" data-node={node.id}>
      <span className="s2-node-glyph" aria-hidden="true">
        <Icon />
      </span>
      <span className="flex min-w-0 flex-col">
        <strong className="font-medium">{node.title}</strong>
        <span>{node.detail}</span>
      </span>
    </li>
  );
}
/** The sharing map (Req 8.12): friends' browsers reach the room page over a public HTTPS link; the phone stays on the cable. */
export function StepOnlinePreview({ state }: SetupStepProps) {
  const map = sharingMapOf(state, phoneNameOf(state.setup.summary));
  const [friends, mac, phone] = map.nodes;
  return (
    <ol className="s2-map" aria-label="How friends reach the room">
      <MapNodeView node={friends} />
      <li className="s2-wire" data-wire="public">
        {map.links[0]}
      </li>
      <MapNodeView node={mac} />
      <li className="s2-wire" data-wire="local">
        {map.links[1]}
      </li>
      <MapNodeView node={phone} />
    </ol>
  );
}
