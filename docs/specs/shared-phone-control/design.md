# Design Document

## Overview

Shared Phone Control lets a Host share one physical iPhone with Viewers who join from a browser. The Host runs an Electron Desktop_App. A Coordinator applies the active Admission_Mode. A Policy_Engine checks every Action_Request. Admitted actions run through a backend-neutral Device_Adapter, and each one produces a Proof_Record with an Action_Result of succeeded, failed, or uncertain. The Room web interface reaches Viewers through an Active_Sharing_Path that the Host selects from Tailscale Funnel, Cloudflare Tunnel, and ngrok. Each is implemented behind a provider-neutral SharingProvider interface.

This document contains no code. Interfaces are given as tables of operations, inputs, and outputs. The spike code is Python (SideTap, WDA client, control_owner) and the Desktop_App is Electron (TypeScript). Where the design needs a process boundary, it is stated in prose. Language choices for the new components are left to the tasks phase.

### Design decisions

| Decision | Choice | Reason |
| --- | --- | --- |
| Backend coupling | Coordinator, Policy_Engine, and Room never import SideTap, WDA, or control_owner. They see only the Device_Adapter contract. | Requirement 2. Lets the control backend change later. |
| Phase 1 backend | SideTap_Adapter, built on SideTap, WDA, and the spike's control_owner extension. | Validated on a physical iPhone in the spike. |
| agent-device | Not an adapter in Phase 1. It stays an unvalidated open question. The contract does not assume anything from it. | Requirement 14.4. |
| Single-writer pipeline | One serialized pipeline per Room: policy, admission, observe, execute, observe, classify, record. | The spike showed a process-local lock does not protect across processes. Serialization in one place plus control_owner for cross-process exclusion is the validated approach. |
| Outcome honesty | A device command response is never treated as success. Only a verified post-action screen change yields succeeded. | Spike finding: a tap returned success without navigating. |
| Fail closed | Any unknown state (corrupt ownership, crash with ownership held, failed observation) rejects requests. | Spike control_owner behavior and Requirement 11. |
| Public surface | Only the Room web interface is exposed through the Active_Sharing_Path. WDA (8100) and the raw MJPEG stream (9100) stay on loopback. | Requirements 1.5 and 4.7. |
| Sharing coupling | Room server and Coordinator never import a provider CLI or API. They see only the SharingProvider interface. One exposure plan builder is applied for every provider. | Requirements 4.1 and 4.7. Adding or changing a provider does not change what is exposed. |
| Reachability by evidence | A Sharing_Path is ready only when all five Reachability_Checks pass. The last check is an outside-the-network probe run at setup time. Provider name is never taken as evidence of reachability. | Requirements 4.5 and 4.6. |
| One active path | Exactly one Active_Sharing_Path per Room. Switching stops the previous exposure and invalidates the previous Room_Link before the new link is issued. | Requirement 4.9. |

### Open questions and non-validated items

- agent-device as a Device_Adapter is unvalidated and out of Phase 1 scope.
- WebRTC, multiple simultaneous viewers, rotation, cable recovery, signing renewal, and the 200 ms input-to-visible-response target are not established by the spike.
- Whether browser keyboard typing forwards only the first character is unresolved. Text input uses batched text delivery.
- Automatic notification access is unverified.
- Local access and group chat are labeled not validated and are not offered as Sharing_Paths.
- The three providers are not assumed reachable because of their names. Real-world reachability is verified for each at setup time by the Reachability_Checks. A pass applies to that setup session, not to later network changes, which are caught by the Recovery manager.
- Provider CLI and API behavior (Tailscale, Cloudflare, ngrok) can change between versions. The adapters are tested against mocks, and live behavior is confirmed only by the setup-time checks.

## Architecture

```mermaid
flowchart LR
  subgraph Viewer["Viewer browser"]
    V[Room web UI]
  end
  subgraph Host["Host Mac"]
    D[Desktop_App Electron]
    SG[Setup_Guide]
    R[Room server]
    C[Coordinator]
    P[Policy_Engine]
    PR[Proof_Store]
    CS[Credential store]
    AI[AI gateway optional]
    SPM[Sharing_Path manager]
    EP[Exposure plan builder]
    SP[SharingProvider interface]
    TS[Tailscale Funnel provider]
    CF[Cloudflare Tunnel provider]
    NG[ngrok provider]
    DA[Device_Adapter contract]
    SA[SideTap_Adapter]
    CO[control_owner state]
    W[WDA runner on loopback 8100/9100]
  end
  PV[Sharing_Provider service]
  Phone[(iPhone)]
  V -->|HTTPS| PV --> R
  D --> SG
  D --> R
  SG --> SPM
  R --> C --> P
  C --> DA
  P --> DA
  C --> PR
  C --> AI
  AI --> CS
  SPM --> EP
  SPM --> SP
  SP --> TS
  SP --> CF
  SP --> NG
  TS --> CS
  CF --> CS
  NG --> CS
  TS --> PV
  CF --> PV
  NG --> PV
  DA --> SA --> CO
  SA --> W --> Phone
```

Only the Room server is reachable through the Active_Sharing_Path. The Setup_Guide and Desktop_App UI are local to the Host.

### Action pipeline

For each Action_Request the Room server hands the request to the Coordinator, which runs these stages in order inside a per-Room serialized queue.

1. **Gate check.** Reject if the Room is paused by a failure condition, crash hold, Takeover, or STOP.
2. **Policy check.** The Policy_Engine checks the allowed actions and the ownership state through the adapter. It returns accept or reject with a reason. The verdict does not depend on the Admission_Mode.
3. **Admission.** The Admission_Mode decides whether to admit. Anarchy_Mode admits in order of receipt. Turn_Mode admits only the turn holder and answers others with a not-your-turn reason.
4. **Fresh_Observation.** The adapter captures the screen and UI state. If this fails, nothing executes and the result is failed. For a direct tap, swipe or text while the live screen streams, the latest live frame is the Fresh_Observation (Requirement 8.5): the UI tree is read in the background afterwards, and the result is judged by whether the live frame changed after the command.
5. **Staleness check.** Compare the observation's screen fingerprint with the fingerprint the Viewer acted on. If they differ, reject and tell the Viewer the screen changed.
6. **Before capture, execute, after capture.** The before screenshot is taken before execution and the after screenshot after it.
7. **Classify.** The Result_Classifier produces exactly one Action_Result.
8. **Record.** Write the Proof_Record, including elapsed time from admission to the after observation. Notify as needed.

Turn_Mode is the default when the Host has not chosen a mode.

### Hold state

The Room keeps independent hold flags. Requests are admitted only when all are clear.

| Flag | Set by | Cleared by |
| --- | --- | --- |
| STOP | Host STOP control | Host clearing STOP only. Takeover does not clear it. |
| Takeover | Host Takeover, accepted only when no command is in flight | Host explicitly releasing Takeover |
| Failure hold | USB disconnect, phone lock or sleep, WDA stop or signing expiry, Active_Sharing_Path unreachable (any Reachability_Check failing for the active provider) | Condition clearing, and then a successful Fresh_Observation |
| Crash hold | Desktop_App restart while the persisted ownership marker was set | Host inspecting the phone and explicitly resuming |
| Uncertain hold | An Action_Result of uncertain | A new successful Fresh_Observation |

## Components and Interfaces

### Device_Adapter contract (backend-neutral)

The contract is defined in terms of the product's needs, not any backend's vocabulary. No operation, field, or error exposes a WDA session, a SideTap route, or a control_owner file.

| Operation | Input | Output | Notes |
| --- | --- | --- | --- |
| observe | none | Observation: screenshot, UI state summary, screen fingerprint, timestamp | A fresh capture. Never served from cache. |
| frames | none | Frame source that delivers the current screen | The only way Viewers see the phone. Raw source stays on loopback. |
| tap | point in screen coordinates | CommandReceipt | Receipt reports acceptance only. |
| swipe | start point, end point, duration | CommandReceipt | Same. |
| text | string | CommandReceipt | Delivered as a batch. |
| acquire_ownership | owner identity (the Room) | Ownership result | Fails if another owner holds it. |
| release_ownership | owner identity | Ownership result | |
| get_ownership | none | Current owner and whether a command is in flight | Used by the Policy_Engine and the Host display. |
| revoke_ownership | none | Ownership result | Used by Takeover. Refused while a command is in flight. |
| stop_state | get or set | Boolean | Shared kill switch. |

Errors are a closed set: unsupported-operation, not-owner, stop-engaged, observation-unavailable, device-unreachable, command-in-flight, and unknown. Any operation an implementation does not provide returns unsupported-operation explicitly.

A CommandReceipt is never evidence of success. The adapter reports whether it confirmed a definitive result; when it cannot, it reports unconfirmed.

### SideTap_Adapter (the only Phase 1 implementation)

| Contract operation | Realized by |
| --- | --- |
| observe, frames | SideTap's same-origin stream route and the WDA screenshot and UI tree on loopback |
| tap, swipe, text | SideTap's WDA client gestures; text uses batched text delivery |
| ownership operations | The spike's control_owner extension, which keeps ownership state in the shared state directory |
| stop_state | SideTap's STOP switch |

Properties inherited from the spike and stated limits:

- Ownership protects only cooperative clients that use these launchers. Direct WDA calls and physical touches bypass it.
- Takeover is rejected while a command is in flight, never queued silently.
- A crash leaves ownership set. The design maps this to the Crash hold.
- A clean shutdown releases ownership.
- The adapter does not cancel a command WDA has already accepted and does not determine the outcome of a timed-out command.
- Vendor telemetry from SideTap is not sent to external hosts.

### Android_Adapter (Phase 1, Android phones)

Built on the Android Debug Bridge (`adb`) from the Android SDK platform tools. It runs entirely in the Desktop_App process; there is no bridge process and nothing is installed on the phone.

| Contract operation | Realized by |
| --- | --- |
| observe | `adb exec-out screencap -p` for the screenshot and `adb exec-out uiautomator dump /dev/tty` for the UI tree. The fingerprint hashes the tree without the status bar (`com.android.systemui`). Screen size comes from `wm size`. |
| frames | Repeated `screencap` captures while at least one Viewer watches, about 2 to 4 frames a second, emitted as PNG frames. |
| tap, swipe | `adb shell input tap` and `input swipe`. |
| text | `adb shell input text` with shell escaping; spaces become `%s`. Only printable ASCII is accepted, because `input text` cannot type other characters. |
| ownership operations | A local lock file in the Desktop_App data directory with the same rules as control_owner: in-flight commands block revoke, and an unreadable state fails closed. |
| stop_state | A STOP flag in the same state directory, checked before every command. |

Every adb call names the selected device serial with `-s`. A command that exits 0 is "confirmed" only in the sense that adb delivered it; success still requires a verified screen change. A command that times out is "unconfirmed".

Limits: Android live video is screenshots at a low frame rate, not a video stream; scrcpy could replace it later. `input text` cannot type emoji or non-ASCII text. Ownership protects only cooperative clients using this app; other adb clients and physical touches bypass it.

### Setup_Guide

Presents phone setup steps in this fixed order: connect by USB, trust the Mac, enable Developer Mode, sign the WDA runner, trust the developer certificate, enable UI Automation. Each step has a verifier. The next step is shown only after the current step verifies. A failed verifier yields Recovery_Guidance naming the step and the corrective action. After the last step, the guide shows the phone model and iOS version. It starts WDA with its server and screenshot broadcaster bound to 127.0.0.1 and forwards ports with a loopback-only source address.

After phone setup, the guide hands the Host to the Sharing_Path flow described below.

### Sharing_Path component (provider-neutral)

The Sharing_Path manager owns the choice of Active_Sharing_Path, the lifecycle of its exposure, and the readiness decision. It talks to providers only through the SharingProvider interface.

#### SharingProvider interface

| Operation | Input | Output | Notes |
| --- | --- | --- | --- |
| id | none | Provider identifier: tailscale-funnel, cloudflare-tunnel, or ngrok | Used in guidance text and the UI. |
| setup_steps | none | Ordered list of provider-specific steps, each with a verifier and corrective action | Realizes Requirement 4.2. |
| check | check name (one of five) | CheckResult: pass or fail, plus a failure detail | See the check table below. |
| start | exposure plan | Public URL base, or an error | Exposes only the routes in the plan. |
| stop | none | Result | Removes the exposure. Safe to call when already stopped. |
| status | none | active or inactive, plus the exposed routes as the provider reports them | Used by the checks and by the Recovery manager. |

Provider errors are a closed set: not-installed, not-authenticated, start-failed, stop-failed, status-unavailable, and unknown. Provider CLI or API output never reaches Viewers or logs unfiltered, and the credential values never appear in an error detail.

#### The five Reachability_Checks

The Sharing_Path manager runs the same five checks for every provider, in this order, and reports the result of each.

| Check | Passes when | Failing guidance names |
| --- | --- | --- |
| installed | The provider's client tool is present and runnable | The check and provider, and how to install the client |
| authenticated | The Provider_Credentials are present and accepted | The check and provider, and how to sign in |
| tunnel active | status reports active after start | The check and provider, and how to restart the tunnel |
| only the Room port exposed | The routes the provider reports as exposed equal the exposure plan, which contains only the Room server port | The check and provider, and which route to remove |
| reachable from outside the local network | An outside-network probe of the public URL returns the Room web interface | The check and provider, and provider-specific causes |

The last check is the only evidence of real-world reachability. It runs at setup time and again whenever the Recovery manager re-checks an Active_Sharing_Path. Its result is never inferred from the provider's name, from `status`, or from an earlier session.

#### Provider implementations

| Provider | Realized by | Provider_Credentials |
| --- | --- | --- |
| Tailscale Funnel | The Tailscale CLI: sign-in state, Funnel enablement for the Host, serve and funnel commands for the Room port | Tailscale sign-in session |
| Cloudflare Tunnel | The cloudflared CLI: tunnel login and tunnel run for the Room port | Cloudflare account login and tunnel credentials |
| ngrok | The ngrok CLI or local agent API: auth token and a tunnel to the Room port | ngrok auth token |

Each provider's `setup_steps` are specific to it (for example enabling Funnel for the tailnet, logging in with cloudflared, or adding an ngrok auth token). The contents of those steps are fixed by the tasks phase and by each provider's current documentation.

#### Exposure plan builder

A pure function used for every provider. Input: the set of local ports in the Host's configuration (including WDA 8100 and the raw stream 9100) and the Room server port. Output: an exposure plan containing exactly the Room server port and nothing else. A configuration with no Room server port yields an error, not an empty or widened plan. The plan is passed to `start` and compared against `status` by the "only the Room port exposed" check.

#### Sharing_Path manager behavior

| Event | Behavior |
| --- | --- |
| Host selects a path | Show that provider's `setup_steps`, run its checks, display the five results, and mark the path ready only when all five pass. |
| Check fails | Show Recovery_Guidance naming the failed check and the selected provider. The path is not ready. |
| Room starts | Requires a ready Active_Sharing_Path. Calls `start` with the exposure plan and issues the Room_Link from the public URL. |
| Host switches path | Calls `stop` on the previous provider, invalidates the previous Room_Link, then runs the new provider's setup and checks. A new Room_Link is issued only after the new path is ready. |
| Room ends | Calls `stop` on the Active_Sharing_Path. |
| Periodic or event-driven re-check | Runs the checks on the Active_Sharing_Path. A failure engages the Failure hold with provider-specific Recovery_Guidance. |

The UI labels local access and group chat as not validated and offers neither. It presents the three providers as validated by their Reachability_Checks and not by name.

### Credential store

A local store on the Host's computer, with permissions limited to the OS user. It holds two kinds of secret: AI_Provider credentials and Provider_Credentials for the Sharing_Providers. Providers' own CLIs may keep their sign-in session in their own local locations. The Desktop_App records only what it needs and never copies a secret into a Viewer payload, a Proof_Record, or a log line. Log writers redact stored secret values before output.

### Room server

| Responsibility | Behavior |
| --- | --- |
| Link issuance | Generates a unique, unguessable Room_Link per Room from the Active_Sharing_Path's public URL. |
| Join | A valid link admits a Viewer with no installation. Unknown or expired links show a Room-unavailable message. |
| Fan-out | Delivers the phone's current screen to every Viewer. It offers no historical or per-Viewer app sessions. |
| End Room | Disconnects all Viewers, invalidates the link, and stops exposure on the Active_Sharing_Path. |
| Switch path | Invalidates the previous link when the Active_Sharing_Path changes. |
| Viewer requests | Receives Action_Requests carrying the screen fingerprint the Viewer saw and returns accept, reject with reason, or result. |

### Coordinator and Admission modes

The Coordinator holds the Admission_Mode, the Turn_Mode queue, the current turn holder, and the host-configured turn duration. A timer passes the turn to the next waiting Viewer when the duration elapses. A mode change affects only requests received afterward. The Coordinator reaches the phone only through the Device_Adapter.

### Policy_Engine

Inputs: the Action_Request, the Host's allowed-action rules, and the ownership state from the adapter. It rejects when the action is not allowed, when the Room lacks ownership, or when STOP is engaged. Agent_Task requests go through the same checks. It reaches the phone only through the Device_Adapter.

### Result_Classifier

A pure decision component. Inputs: the CommandReceipt, whether the adapter confirmed a result, whether the after observation was obtained, and whether the expected screen change was verified. Output: exactly one Action_Result.

| Condition | Result |
| --- | --- |
| Fresh_Observation could not be obtained before execution | failed (action not executed) |
| Command definitively failed | failed |
| After observation verifies the expected screen change | succeeded |
| STOP engaged mid-flight without adapter confirmation | uncertain |
| Any other case, including a successful receipt with no verified change | uncertain |

An uncertain result is never retried automatically. It sets the Uncertain hold and notifies the Host and the submitting Viewer.

### Proof_Store

Stores Proof_Records on the Host's computer. A record holds the before screenshot, after screenshot, action description, timestamp, Action_Result, and admission-to-after elapsed time. A projection function builds what Viewers see from the Proof_Visibility setting: full, blurred, or result status only. For blurred and result status only, the unblurred screenshot data is not included in the Viewer payload. The default is result status only.

### AI gateway (optional)

Disabled unless the Host configures an AI_Provider. Credentials are stored in the Credential store and never included in Viewer payloads, Proof_Records, or logs. Screen content is sent only for Agent_Tasks the Host enabled. With no provider, Agent_Task requests are rejected with a no-provider reason. Disabling AI stops all sending. Every other Phase 1 function works without it.

### Recovery manager

Maps failure conditions to Recovery_Guidance and hold flags.

| Condition | Effect | Guidance |
| --- | --- | --- |
| USB cable disconnected | Pause Room, failure hold | Reconnect the iPhone |
| Phone locked or asleep | Failure hold until a Fresh_Observation succeeds | Unlock the phone |
| WDA stopped or signing expired | Failure hold | Restart or re-sign the runner |
| Active_Sharing_Path unreachable (a Reachability_Check fails for the active provider) | Failure hold | Guidance specific to the Sharing_Provider, naming the failed check |
| Restart after crash with ownership marker set | Crash hold | Inspect the phone, then explicitly resume |

When any condition clears, a Fresh_Observation is required before admitting requests. The ownership marker is persisted before the Room acquires ownership. For the sharing condition, clearing means the failed check passes again.

### Android setup and recovery

The Host chooses the Phone_Platform first. For Android the Setup_Guide steps are: Developer options on, USB debugging on, connected by USB, and USB debugging allowed for this Mac. They are verified with `adb devices -l` (device state `device`, `unauthorized`, or absent) and `adb shell getprop`. Because Developer options and USB debugging cannot be read before the phone is authorized, the first two steps are confirmed by the phone appearing in `adb devices` at all, in any state. After the last step the guide shows `ro.product.model` and `ro.build.version.release`.

The Recovery manager uses the same probes as for iPhone: connected means the serial is listed with state `device`; locked means `dumpsys window` reports the keyguard showing or the screen off; runner up is always true because there is no runner.

### Desktop_App documentation and display

The Desktop_App shows who holds ownership (Viewer, agent, none, or Host). It documents that exclusive control protects only cooperative clients using the Device_Adapter, and that Phase 1 does not guarantee 200 ms input-to-visible-response latency. It does not list agent-device as a supported adapter.

### Phase 2 Template engine

Applies only when Templates are enabled. A Template lists allowed actions, deterministic controls, screen preconditions, approvals, and success checks. A matching control runs without calling an AI_Provider. If the current screen fails the precondition, the action pauses with an unsupported-screen report, and it is offered as an Agent_Task only when the Host enabled agent fallback. If a success check fails, the result is failed or uncertain according to the evidence, never succeeded. An approval-required action waits for the Host's approval. Templates still go through the same policy, ownership, observation, and proof pipeline.

## Data Models

| Model | Fields |
| --- | --- |
| Room | id, link token, state (active, paused, ended), Admission_Mode, turn duration, viewers, hold flags, Active_Sharing_Path reference |
| Viewer | id, join time, connection state |
| TurnState | holder, waiting queue in order, turn start time |
| ActionRequest | id, viewer id, kind (tap, swipe, text, agent task), parameters, viewer's screen fingerprint, receipt time |
| PolicyVerdict | accept or reject, reason |
| AdmissionDecision | admitted or rejected, reason |
| Observation | screenshot, UI state summary, screen fingerprint, timestamp |
| CommandReceipt | accepted flag, confirmed flag, error code |
| ProofRecord | request id, action description, before screenshot, after screenshot, timestamp, Action_Result, elapsed admission-to-after |
| SharingPath | provider id, state (unconfigured, checking, ready, active, failed, stopped), exposure plan, public URL base, latest CheckResults |
| CheckResult | check name (one of five), pass or fail, failure detail, provider id, time |
| ExposurePlan | list of exposed routes (only the Room server port) |
| CredentialEntry | kind (AI_Provider or Sharing_Provider), provider id, secret reference in the local store |
| Settings | allowed actions, Proof_Visibility, turn duration, Admission_Mode, AI enablement, selected Sharing_Path |
| OwnershipMarker | persisted owner and set time, used for crash detection |
| SetupProgress | current step, verified steps, last failure |

Persistence is on the Host's computer. Proof screenshots and credentials are kept in the Host's local data directory with permissions limited to the OS user.

## Error Handling

| Failure | Handling |
| --- | --- |
| Policy reject | Reason returned to the submitting Viewer; nothing executes. |
| Not Viewer's turn | Reject with not-your-turn reason. |
| Screen changed | Reject; tell the Viewer the screen changed. |
| Observation unavailable | No execution; result failed; failure hold if the cause is a device condition. |
| Unsupported adapter operation | Explicit unsupported-operation error. |
| Takeover during in-flight command | Reject; ask the Host to wait. |
| STOP during in-flight command | New requests rejected within 1 second; in-flight outcome uncertain unless confirmed. |
| Uncertain result | No auto retry; notify Host and Viewer; Uncertain hold until a Fresh_Observation. |
| Corrupt ownership state | Fail closed; reject requests. |
| Crash while owning | Crash hold until explicit Host resume. |
| Setup verification fails | Guidance naming the step and the corrective action. |
| Reachability_Check fails during setup | Guidance naming the failed check and the selected provider; the path is not ready and no Room can start on it. |
| Provider not installed or not authenticated | Provider error not-installed or not-authenticated, mapped to the installed or authenticated check failing. |
| Provider start fails | start-failed; the path stays not ready; guidance for the provider. |
| Provider stop fails on Room end or path switch | The Room is still ended and the old Room_Link is still invalidated. The Host is shown a warning naming the provider and told the exposure may remain, with the steps to stop it. |
| Exposure plan has no Room port, or the provider reports extra routes | Plan error or "only the Room port exposed" check fails. Nothing is started or the path is marked not ready. |
| Active_Sharing_Path becomes unreachable | Failure hold; provider-specific guidance naming the failed check. |
| Provider_Credentials or AI credentials would appear in an outgoing payload, record, or log | Redacted before output. |
| Invalid Room_Link | Room-unavailable message with no Room detail. |
| No AI_Provider | Reject Agent_Task with a no-provider reason. |

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Setup steps are ordered and gated by verification

For any sequence of step verification outcomes, the Setup_Guide presents steps only in the fixed order, presents a step only after the previous step verified, and reports the phone as ready only when all steps verified.

**Validates: Requirements 1.1, 1.2, 1.4**

### Property 2: Recovery guidance names the failure

For any setup step that fails verification, and for any Sharing_Provider among Tailscale Funnel, Cloudflare Tunnel, and ngrok and any Reachability_Check that fails (during setup or while the path is active), the displayed Recovery_Guidance names the failed step or check, names the provider for a Reachability_Check failure, and includes a non-empty corrective action.

**Validates: Requirements 1.3, 4.4, 11.4**

### Property 3: Ready summary shows device identity

For any phone model string and iOS version string, the ready confirmation contains both.

**Validates: Requirements 1.4**

### Property 4: Forwarding is loopback only

For any forwarding or runner configuration produced by the Setup_Guide, every WDA and screen-stream bind and source address is a loopback address.

**Validates: Requirements 1.5**

### Property 5: Unsupported operations return an explicit error

For any Device_Adapter implementation and any operation it does not provide, invoking that operation returns the unsupported-operation error and has no side effect on the phone.

**Validates: Requirements 2.5**

### Property 6: Room links are unique

For any set of Rooms created by the Host, all Room_Links are distinct.

**Validates: Requirements 3.1**

### Property 7: Link resolution admits only active Rooms

For any Room_Link string, a Viewer is admitted if and only if it maps to an active Room. Every unknown, expired, or ended-Room link yields the Room-unavailable message.

**Validates: Requirements 3.2, 3.3**

### Property 8: Ending a Room clears access and stops exposure

For any Room with any set of connected Viewers and any Active_Sharing_Path among the three providers, ending the Room leaves zero connected Viewers, invalidates the Room_Link, and calls stop on the Active_Sharing_Path so that its status is inactive.

**Validates: Requirements 3.4, 4.8**

### Property 9: Switching the Sharing_Path stops the previous exposure and invalidates the old link

For any ordered pair of distinct Sharing_Providers and any Room with an Active_Sharing_Path, switching from the first to the second stops the first provider's exposure and invalidates the previous Room_Link before any new Room_Link is issued, and the previous link then resolves to the Room-unavailable message.

**Validates: Requirements 4.9, 3.3**

### Property 10: A Sharing_Path is ready only if all five checks pass

For any Sharing_Provider among the three and any outcomes of the five Reachability_Checks (installed, authenticated, tunnel active, only the Room port exposed, reachable from outside the local network), the Desktop_App displays one result for each check and marks the path ready if and only if all five passed. The outcome does not depend on the provider's identity, and a failing outside-network check makes the path not ready even when the other four pass.

**Validates: Requirements 4.3, 4.5, 4.6, 4.13**

### Property 11: Exposure plan contains only the Room interface for every provider

For any port configuration that includes WDA and raw stream ports, and for any Sharing_Provider, the exposure plan contains exactly the Room server port and never the WDA or raw stream ports. For any configuration without a Room server port, no plan is produced.

**Validates: Requirements 4.7**

### Property 12: Anarchy mode admits in receipt order

For any sequence of Action_Requests with arbitrary policy outcomes, while Anarchy_Mode is active the admitted requests are exactly those that passed the Policy_Engine, in order of receipt.

**Validates: Requirements 5.2**

### Property 13: Turn mode admits only the turn holder

For any set of Viewers, turn holder, and request sequence, while Turn_Mode is active every admitted request is from the turn holder, and every request from another Viewer is rejected with the not-your-turn reason.

**Validates: Requirements 5.3, 5.4**

### Property 14: Turn passes in queue order

For any waiting queue and configured duration, when the duration elapses the turn passes to the next waiting Viewer in queue order.

**Validates: Requirements 5.5**

### Property 15: Mode changes apply only to later requests

For any interleaving of Action_Requests and mode changes, each request is evaluated under the Admission_Mode that was active when it was received.

**Validates: Requirements 5.6**

### Property 16: Policy verdict is independent of mode

For any Action_Request, allowed-action rules, and ownership state, the Policy_Engine returns the same verdict under Anarchy_Mode and Turn_Mode. The verdict is a rejection with a non-empty reason if and only if the action is not allowed. Agent_Task requests receive the same verdict as an otherwise identical non-agent request.

**Validates: Requirements 6.2, 6.5, 6.6**

### Property 17: Policy runs before admission

For any Action_Request, the policy check is performed and completes before the Coordinator's admission decision.

**Validates: Requirements 6.1**

### Property 18: Blocked states reject every request

For any Action_Request and any Room state where STOP is engaged, Takeover is held, the Room lacks ownership, a failure hold is active (including an unreachable Active_Sharing_Path), or a crash hold is active, the request is rejected and nothing is sent to the phone.

**Validates: Requirements 6.3, 6.4, 7.5, 11.1, 11.2, 11.3, 11.4, 11.5**

### Property 19: Takeover respects in-flight commands

For any Room state, Takeover revokes ownership if and only if no command is in flight. When a command is in flight, Takeover is rejected, ownership is unchanged, and the wait message is shown.

**Validates: Requirements 7.3, 7.4**

### Property 20: Hold flags clear only by explicit action

For any sequence of events, STOP stays engaged until the Host clears it, including after Takeover, and admission resumes after Takeover only after the Host explicitly releases it.

**Validates: Requirements 7.6, 7.7**

### Property 21: In-flight action at STOP is uncertain unless confirmed

For any action in flight when STOP is engaged, the Action_Result is uncertain unless the Device_Adapter confirms a result.

**Validates: Requirements 7.2**

### Property 22: Ownership display reflects state

For any ownership state, the Desktop_App display names the holder kind (Viewer, agent, Host, or none).

**Validates: Requirements 7.8**

### Property 23: Observation precedes execution and gates it

For any admitted Action_Request, a Fresh_Observation taken after admission precedes execution. If the observation fails, the action is not executed and the result is failed. If the observation's screen fingerprint differs from the fingerprint the Viewer acted on, the request is rejected with a screen-changed notice, and otherwise it proceeds.

**Validates: Requirements 8.1, 8.2, 8.3**

### Property 24: Results are classified from evidence

For any CommandReceipt, confirmation flag, and pair of observations, the Result_Classifier returns exactly one of succeeded, failed, or uncertain. It returns succeeded only when the post-action observation verifies the expected screen change, regardless of how successful the command receipt looks. It returns uncertain when the outcome cannot be determined.

**Validates: Requirements 8.4, 9.2, 9.3, 9.4**

### Property 25: Executed actions have before and after proof

For any executed Action_Request, the Proof_Record contains a before screenshot captured prior to execution and an after screenshot captured following execution, and its elapsed time equals the after observation time minus the admission time.

**Validates: Requirements 9.1, 12.1**

### Property 26: Uncertain results are not retried and gate the next action

For any Action_Request whose result is uncertain, the action is executed exactly once, the Host and the submitting Viewer are notified, and no later action is admitted until a new Fresh_Observation succeeds. The same gate applies after any failure condition clears, including a recovered Active_Sharing_Path.

**Validates: Requirements 9.5, 9.6, 11.6**

### Property 27: Proof records round trip through local storage

For any Proof_Record, storing it and reading it back produces an equivalent record, and the stored files are under the Host's local data directory.

**Validates: Requirements 9.7**

### Property 28: Viewer proof follows Proof_Visibility

For any Proof_Record and any Proof_Visibility setting (including unset, which means result status only), the Viewer payload matches the setting. For blurred, the payload contains no unblurred screenshot bytes. For result status only, the payload contains the Action_Result and no screenshot bytes.

**Validates: Requirements 9.9, 9.10, 9.11**

### Property 29: Rooms work without an AI_Provider

For any sequence of non-agent Action_Requests in either Admission_Mode with no AI_Provider configured, the System processes them as it would with one configured, and no AI call is made.

**Validates: Requirements 10.1**

### Property 30: AI data flows only when configured and enabled

For any AI configuration state and any Action_Request, screen content reaches the AI_Provider only for an Agent_Task the Host enabled while AI is on. With no AI_Provider, Agent_Task requests are rejected with a no-provider reason. After the Host disables AI, no screen content is sent.

**Validates: Requirements 10.3, 10.4, 10.5**

### Property 31: Credentials stay local

For any AI_Provider credentials and any Provider_Credentials of Tailscale, Cloudflare, or ngrok, the secret appears in the Host's local credential store and in no Viewer payload, Proof_Record, or log output, including log output produced by provider errors.

**Validates: Requirements 4.10, 4.11, 10.2**

### Property 32: Templates avoid AI for matching controls

For any Template and any Action_Request matching a Template control whose screen precondition holds, the control executes with zero AI_Provider calls.

**Validates: Requirements 13.2**

### Property 33: Template preconditions, fallback, and approvals

For any Template, screen state, fallback setting, and approval decision, the action pauses with an unsupported-screen report if and only if the precondition fails, is offered as an Agent_Task only when the precondition fails and agent fallback is enabled, and does not execute before required approval is given.

**Validates: Requirements 13.3, 13.4, 13.6**

### Property 34: Failed success checks are never succeeded

For any Template control whose success check does not pass, the recorded Action_Result is failed or uncertain and never succeeded.

**Validates: Requirements 13.5**

## Testing Strategy

Two kinds of tests, used together.

**Property tests** cover the pure and in-memory logic: the setup state machine, link registry, exposure plan builder, Sharing_Path manager (readiness, switching, ending), Admission_Modes, Policy_Engine, hold-flag state machine, Result_Classifier, proof projection and storage, credential store and log redaction, AI gateway gating, Recovery manager, and Template engine. They run against a fake Device_Adapter whose observations, receipts, confirmations, ownership, and failures are generated, a fake SharingProvider whose check outcomes are generated, a fake clock, and a spy AI provider. Each property test runs at least 100 iterations. Each test carries the tag **Feature: shared-phone-control, Property N: {property text}**. Each property is implemented by one property-based test, using the property-testing library of the chosen implementation language.

**Example tests** cover specific cases: default Turn_Mode, the two-mode list, the default Proof_Visibility, the list of exactly three Sharing_Paths, the not-validated labels for local access and group chat, the documented limits text, the 1 second STOP rejection time against the fake adapter, the Phase 1 adapter list excluding agent-device, and the absence of voting, credit modes, and payments.

**Mocked provider tests.** Each provider implementation (Tailscale Funnel, Cloudflare Tunnel, ngrok) is tested against a mock of its CLI or API. The mocks return canned output for installed, signed-out, tunnel running, extra routes exposed, start failure, and stop failure. These tests check that each provider maps raw output to the right CheckResult and provider error, builds the right start and stop commands from the exposure plan, and never writes credentials to output. No test calls a real provider service.

**Contract test suites.** Two reusable suites keep both seams neutral:

- The Device_Adapter suite checks every operation and the error set. It runs against the fake adapter always. It runs against the SideTap_Adapter on a physical iPhone only when no user or agent is using the viewer, as the spike's integration tests require.
- The SharingProvider suite checks `setup_steps`, all five `check` names, `start`, `stop` (including stop when already stopped), `status`, and the error set. It runs against the fake provider and against all three provider implementations (using their mocks). A future provider must pass the same suite.

**Integration and smoke checks, not property tests.** These use one to three examples against real systems: the live screen reaching two Viewers, reachability from outside the local network through each of the three providers on the Host's own accounts, loopback-only listening sockets for WDA and the raw stream, outbound traffic capture showing no SideTap vendor telemetry, the absence of a historical-session route in the Room API, and the dependency check that the Coordinator, Policy_Engine, and Room server import only the Device_Adapter and SharingProvider contracts.

**Not established by tests in Phase 1.** Latency to 200 ms, WebRTC, cable recovery on hardware, signing renewal, and long-term behavior of provider CLIs across versions are measured or documented, not asserted.
