# Requirements Document

## Introduction

Shared Phone Control lets a host share one physical iPhone with friends who join from a browser without installing anything. The host runs an Electron desktop app that guides nontechnical setup. A coordinator decides which viewer actions reach the phone. Each admitted action passes policy and ownership checks, is executed through a swappable device-control adapter, and produces before/after proof and a result of succeeded, failed, or uncertain.

Phase 1 delivers guided phone setup for an iPhone or an Android phone, a working shared room, direct/anarchy and turn-taking admission, Host-selectable sharing paths (Tailscale Funnel, Cloudflare Tunnel, and ngrok), each with guided setup and named reachability checks, proof capture, optional bring-your-own AI provider, and recovery guidance. Phase 2 adds reusable app-specific templates that avoid LLM calls. Voting, credit bids, and other sharing paths are deferred.

Facts carried from the device spike (spikes/README.md): WDA and SideTap browser viewing and control are validated on a physical iPhone. MCP-based control in this product and WebRTC are not validated. The existing exclusive-control extension is cooperative and local only. The sub-200 ms input-to-visible-response target is not established. All viewers follow the phone's current screen.

## Glossary

- **Host**: The person who owns the iPhone and runs the Desktop_App.
- **Viewer**: A friend who joins a Room from a browser.
- **Desktop_App**: The Electron application run by the Host.
- **Setup_Guide**: The Desktop_App component that walks the Host through phone setup.
- **Room**: A shared session in which Viewers watch and act on the Host's phone.
- **Room_Link**: The URL a Viewer opens in a browser to join a Room.
- **Coordinator**: The component that applies the active Admission_Mode and decides which Action_Requests are admitted.
- **Admission_Mode**: The rule the Coordinator uses to admit actions. Phase 1 modes are Anarchy_Mode and Turn_Mode.
- **Anarchy_Mode**: Admission_Mode in which every Viewer may submit actions at any time.
- **Turn_Mode**: Admission_Mode in which only the Viewer holding the current turn may act.
- **Action_Request**: A request from a Viewer to perform one action on the phone.
- **Policy_Engine**: The component that checks an Action_Request against the Host's allowed actions and ownership state.
- **Device_Adapter**: The swappable interface through which the System observes and controls the phone.
- **SideTap_Adapter**: The Phase 1 Device_Adapter implementation for iPhone, built on SideTap, WDA, and control_owner.
- **Android_Adapter**: The Phase 1 Device_Adapter implementation for Android phones, built on the Android Debug Bridge (adb).
- **Phone_Platform**: The kind of phone the Host shares: iPhone or Android.
- **Fresh_Observation**: A new capture of the phone's screen and UI state taken after the Action_Request is admitted and before the action executes. While the phone's live screen is streaming, a live frame received after admission also counts: it shows the screen as it is now, and its frame fingerprint stands in for the UI fingerprint.
- **Proof_Record**: The before and after screenshots, action description, timestamp, and Action_Result for one Action_Request.
- **Proof_Visibility**: The Host's setting for what Viewers see of a Proof_Record: full, blurred, or result status only.
- **Action_Result**: One of succeeded, failed, or uncertain.
- **STOP**: The Host's control that blocks all phone input from Viewers and agents.
- **Takeover**: The Host's explicit action to revoke control from Viewers or an agent and operate the phone directly.
- **AI_Provider**: An optional language-model service that the Host configures with the Host's own credentials.
- **Agent_Task**: An Action_Request executed by an AI_Provider rather than by a deterministic control.
- **Sharing_Path**: A network route that makes the Room_Link reachable by Viewers. Phase 1 supports three Sharing_Paths: Tailscale Funnel, Cloudflare Tunnel, and ngrok.
- **Sharing_Provider**: The third-party service behind a Sharing_Path: Tailscale, Cloudflare, or ngrok.
- **Active_Sharing_Path**: The Sharing_Path the Host has selected and started for the current Room.
- **Provider_Credentials**: The Host's account, sign-in session, or authentication token for a Sharing_Provider.
- **Reachability_Check**: One named verification of a Sharing_Path. The checks are installed, authenticated, tunnel active, only the Room port exposed, and reachable from outside the local network.
- **Recovery_Guidance**: Host-facing instructions for resolving a named failure condition.
- **Template**: A Phase 2 reusable app-specific definition of allowed actions, deterministic controls, screen preconditions, approvals, and success checks.
- **System**: The Desktop_App, Coordinator, Policy_Engine, Device_Adapter, and Room web interface together.

## Requirements

### Requirement 1: Guided Phone Setup

**User Story:** As a Host, I want a guided setup in the desktop app, so that I can prepare my iPhone without technical knowledge.

#### Acceptance Criteria

1. WHEN the Host starts setup, THE Setup_Guide SHALL present each setup step in order: connect the iPhone by USB, trust the Mac, enable Developer Mode, sign the WDA runner, trust the developer certificate, and enable UI Automation.
2. WHEN the Host completes a setup step, THE Setup_Guide SHALL verify the step's result before presenting the next step.
3. IF a setup step verification fails, THEN THE Setup_Guide SHALL display Recovery_Guidance naming the failed step and the corrective action.
4. WHEN all setup steps verify, THE Setup_Guide SHALL confirm that the phone is ready and display the phone model and iOS version.
5. THE Setup_Guide SHALL keep WDA and screen-stream forwarding bound to loopback addresses only.

### Requirement 2: Swappable Device Adapter

**User Story:** As a Host, I want the room and coordinator to be independent of a specific control backend, so that I can change how the phone is controlled later.

#### Acceptance Criteria

1. THE Device_Adapter SHALL define operations for fresh observation, screen frames, tap, swipe, text input, ownership acquisition, ownership release, and STOP state.
2. THE System SHALL ship the SideTap_Adapter for iPhone and the Android_Adapter for Android as the only Device_Adapter implementations in Phase 1.
3. THE Coordinator SHALL invoke the phone only through the Device_Adapter interface.
4. THE Policy_Engine SHALL invoke the phone only through the Device_Adapter interface.
5. WHEN a Device_Adapter operation is unsupported by the active implementation, THE Device_Adapter SHALL return an explicit unsupported-operation error.

### Requirement 3: Room and Join Link

**User Story:** As a Host, I want to start a room and share a link, so that friends can join from their browsers.

#### Acceptance Criteria

1. WHEN the Host starts a Room, THE Desktop_App SHALL generate a unique Room_Link.
2. WHEN a Viewer opens a valid Room_Link in a browser, THE System SHALL admit the Viewer to the Room without requiring any software installation.
3. IF a Viewer opens an expired or unknown Room_Link, THEN THE System SHALL display a message that the Room is unavailable.
4. WHEN the Host ends a Room, THE System SHALL disconnect all Viewers and invalidate the Room_Link.
5. THE Room SHALL display to every Viewer the phone's current screen.

### Requirement 4: Host-Selectable Sharing Paths

**User Story:** As a Host, I want to choose among Tailscale Funnel, Cloudflare Tunnel, and ngrok, so that friends outside my network can join through the provider I already use or prefer.

#### Acceptance Criteria

1. THE Desktop_App SHALL offer Tailscale Funnel, Cloudflare Tunnel, and ngrok as Sharing_Paths and let the Host choose which one to use for a Room.
2. WHEN the Host selects a Sharing_Path, THE Setup_Guide SHALL guide the Host through the setup steps specific to that Sharing_Provider.
3. WHEN the Host completes setup for a Sharing_Path, THE Setup_Guide SHALL run the installed, authenticated, tunnel active, only the Room port exposed, and reachable from outside the local network Reachability_Checks for that Sharing_Path and display the result of each check.
4. IF a Reachability_Check fails, THEN THE Setup_Guide SHALL display Recovery_Guidance naming the failed check and the selected Sharing_Provider.
5. THE Desktop_App SHALL mark a Sharing_Path as ready only when all of its Reachability_Checks pass.
6. THE Desktop_App SHALL verify real-world reachability of a Sharing_Path at setup time and SHALL not assume reachability from the Sharing_Provider's name alone.
7. THE Desktop_App SHALL expose only the Room web interface through the Active_Sharing_Path, and SHALL keep the WDA control endpoint and the raw screen stream on loopback.
8. WHEN the Host ends a Room, THE Desktop_App SHALL stop exposing the Room web interface through the Active_Sharing_Path.
9. WHEN the Host changes the Active_Sharing_Path, THE Desktop_App SHALL stop exposing the Room web interface through the previous Sharing_Path and invalidate the previous Room_Link.
10. THE Desktop_App SHALL store Provider_Credentials only on the Host's computer.
11. THE System SHALL exclude Provider_Credentials from Viewer payloads, Proof_Records, and logs.
12. THE Desktop_App SHALL label local access and group chat as not validated in Phase 1 and SHALL not offer either as a validated Sharing_Path.
13. THE Desktop_App SHALL present Tailscale Funnel, Cloudflare Tunnel, and ngrok as validated by their Reachability_Checks.
14. WHEN the Host chooses "Set up for me", THE Desktop_App SHALL install the selected provider's tool where this needs no administrator password, open the provider's own sign-in, consent, or token page for steps only the Host can do, keep checking until setup completes, and then run the Reachability_Checks without further input.
15. THE Desktop_App SHALL open only https pages on the providers' own hosts during automatic setup.

### Requirement 5: Admission Modes

**User Story:** As a Host, I want to choose how actions are admitted, so that I can set the style of play for my friends.

#### Acceptance Criteria

1. THE Coordinator SHALL offer Anarchy_Mode and Turn_Mode as the Admission_Modes in Phase 1.
2. WHILE Anarchy_Mode is active, THE Coordinator SHALL admit each Action_Request that passes the Policy_Engine, in order of receipt.
3. WHILE Turn_Mode is active, THE Coordinator SHALL admit Action_Requests only from the Viewer holding the current turn.
4. WHILE Turn_Mode is active, WHEN a Viewer who does not hold the current turn submits an Action_Request, THE Coordinator SHALL reject the request and report to that Viewer that it is not that Viewer's turn.
5. WHILE Turn_Mode is active, WHEN the turn duration configured by the Host elapses, THE Coordinator SHALL pass the turn to the next waiting Viewer.
6. WHEN the Host changes the Admission_Mode, THE Coordinator SHALL apply the new mode to Action_Requests received after the change.
7. WHERE the Host has not selected an Admission_Mode, THE Coordinator SHALL use Turn_Mode.

### Requirement 6: Policy and Ownership Checks

**User Story:** As a Host, I want every action checked against my rules and ownership, so that no input reaches my phone without permission.

#### Acceptance Criteria

1. WHEN an Action_Request is received, THE Policy_Engine SHALL check the request against the Host's allowed actions and the current ownership state before the Coordinator admits the request.
2. IF an Action_Request is not within the Host's allowed actions, THEN THE Policy_Engine SHALL reject the request and report the reason to the submitting Viewer.
3. IF the Device_Adapter does not hold ownership of the phone for the Room, THEN THE Policy_Engine SHALL reject the Action_Request.
4. WHILE STOP is engaged, THE Policy_Engine SHALL reject every Action_Request.
5. WHERE an Agent_Task is requested, THE Policy_Engine SHALL apply the same checks as for any other Action_Request.
6. THE Policy_Engine SHALL apply the Host's allowed-action rules identically in Anarchy_Mode and Turn_Mode.

### Requirement 7: STOP and Takeover

**User Story:** As a Host, I want STOP and explicit takeover, so that I can always regain control of my phone.

#### Acceptance Criteria

1. WHEN the Host engages STOP, THE System SHALL reject new Action_Requests within 1 second.
2. WHEN the Host engages STOP while an action is in flight, THE System SHALL report that action's outcome as uncertain unless the Device_Adapter confirms a result.
3. WHEN the Host initiates Takeover, THE Device_Adapter SHALL revoke the Room's ownership of the phone.
4. IF the Host initiates Takeover while a command is in flight, THEN THE System SHALL reject the Takeover and display a message asking the Host to wait for the command to finish.
5. WHILE the Host holds Takeover, THE System SHALL reject every Action_Request.
6. WHEN the Host holds Takeover, THE System SHALL resume admitting Action_Requests only after the Host explicitly releases Takeover.
7. THE System SHALL keep STOP engaged until the Host clears STOP, including after Takeover.
8. WHILE a Viewer or an agent holds ownership, THE Desktop_App SHALL display that state to the Host.

### Requirement 8: Fresh Observation

**User Story:** As a Host, I want each action to be based on what is on the screen right now, so that stale views do not cause wrong taps.

#### Acceptance Criteria

1. WHEN the Coordinator admits an Action_Request, THE System SHALL take a Fresh_Observation before executing the action.
2. IF the Fresh_Observation cannot be obtained, THEN THE System SHALL not execute the action and SHALL record the Action_Result as failed.
3. IF the screen state in the Fresh_Observation differs from the screen state the Viewer acted on, THEN THE System SHALL reject the Action_Request and notify the Viewer that the screen changed.
4. THE System SHALL treat a successful device command response as insufficient evidence that the action succeeded.
5. WHERE the Fresh_Observation is a live frame, THE System SHALL treat the screen as changed when the live screen changed after the Action_Request was received or within a short grace period before it (600 ms by default), since the Viewer could not yet have seen the new screen.
6. WHEN a Viewer's Action_Request waits behind another action and the screen changes before its turn, THE System SHALL reject it as screen-changed rather than apply it to the new screen.

### Requirement 9: Proof and Action Results

**User Story:** As a Host, I want before and after proof of each action with a clear result, so that I know what happened on my phone.

#### Acceptance Criteria

1. WHEN an Action_Request is executed, THE System SHALL capture a before screenshot prior to execution and an after screenshot following execution.
2. WHEN an Action_Request completes, THE System SHALL record exactly one Action_Result of succeeded, failed, or uncertain in the Proof_Record.
3. THE System SHALL record the Action_Result as succeeded only when a post-action observation verifies the expected screen change.
4. IF the System cannot determine the outcome of an action, THEN THE System SHALL record the Action_Result as uncertain.
5. IF the Action_Result is uncertain, THEN THE System SHALL not retry the action automatically.
6. WHEN the Action_Result is uncertain, THE System SHALL notify the Host and the submitting Viewer and require a new Fresh_Observation before admitting another action.
7. THE System SHALL store every Proof_Record on the Host's computer.
8. THE Desktop_App SHALL let the Host set Proof_Visibility to full, blurred, or result status only.
9. WHEN a Proof_Record is shown to a Viewer, THE System SHALL present it according to the Host's Proof_Visibility setting.
10. WHEN the Host's Proof_Visibility is blurred or result status only, THE System SHALL withhold the unblurred screenshots from Viewers.
11. WHERE the Host has not set Proof_Visibility, THE System SHALL use result status only.

### Requirement 10: Optional AI Provider

**User Story:** As a Host, I want AI to be optional and use my own provider, so that the room works without AI and I control any AI cost and data sharing.

#### Acceptance Criteria

1. THE System SHALL operate every Phase 1 room function, including Anarchy_Mode and Turn_Mode, without an AI_Provider configured.
2. WHERE the Host configures an AI_Provider, THE Desktop_App SHALL store the Host's credentials on the Host's computer.
3. WHERE no AI_Provider is configured, THE System SHALL reject Agent_Task requests and report that no AI_Provider is configured.
4. WHERE an AI_Provider is configured, THE System SHALL send screen content to the AI_Provider only for Agent_Tasks the Host has enabled.
5. WHEN the Host disables AI, THE System SHALL stop sending screen content to the AI_Provider.
6. WHERE the Host has a Claude or ChatGPT subscription, THE Desktop_App SHALL let the Host connect it as the AI_Provider by signing in through the vendor CLI (Claude Code or Codex), without reading or changing the Host's own CLI sign-in.
7. THE Desktop_App SHALL open only the vendor's sign-in page (claude.ai/claude.com OAuth or auth.openai.com device page) during that sign-in, and SHALL keep the resulting credential encrypted in the CredentialStore and out of logs and the Host UI.
8. WHEN the System plans an Agent_Task through a subscription CLI, THE System SHALL run the CLI with no tools, no MCP servers, no settings files, and no saved session, in a private temporary directory that is removed afterwards.

### Requirement 11: Recovery Guidance

**User Story:** As a Host, I want clear recovery steps when something breaks, so that I can get back to a working room without technical help.

#### Acceptance Criteria

1. IF the USB cable is disconnected, THEN THE Desktop_App SHALL pause the Room, reject Action_Requests, and display Recovery_Guidance for reconnecting the iPhone.
2. IF the phone locks or sleeps, THEN THE Desktop_App SHALL display Recovery_Guidance for unlocking the phone and SHALL reject Action_Requests until a Fresh_Observation succeeds.
3. IF the WDA runner stops or its signing expires, THEN THE Desktop_App SHALL display Recovery_Guidance for restarting or re-signing the runner.
4. IF the Active_Sharing_Path becomes unreachable, THEN THE Desktop_App SHALL display Recovery_Guidance specific to the Sharing_Provider of the Active_Sharing_Path, naming the failed Reachability_Check.
5. IF the Desktop_App restarts after a crash while ownership was held, THEN THE Desktop_App SHALL keep Action_Requests rejected until the Host inspects the phone and explicitly resumes the Room.
6. WHEN a failure condition clears, THE Desktop_App SHALL require a Fresh_Observation before admitting Action_Requests.

### Requirement 12: Stated Limits and Latency Measurement

**User Story:** As a Host, I want the system to state its limits and measure its latency, so that I understand what has and has not been proven.

#### Acceptance Criteria

1. THE System SHALL record the elapsed time between Action_Request admission and the after observation for each Proof_Record.
2. THE Desktop_App SHALL document that the exclusive-control mechanism protects only cooperative clients that use the Device_Adapter, and does not block direct WDA calls or physical touches.
3. THE Desktop_App SHALL document that Phase 1 does not guarantee an input-to-visible-response latency of 200 ms or less.
4. THE Room SHALL show Viewers the phone's current screen only, and SHALL not offer independent app sessions from historical screenshots.
5. THE System SHALL send no vendor telemetry from the SideTap_Adapter to external hosts.

### Requirement 13: Phase 2 Templates

**User Story:** As a Host, I want reusable app-specific templates in Phase 2, so that routine actions run without LLM calls and with checks.

#### Acceptance Criteria

1. WHERE Phase 2 Templates are enabled, THE System SHALL let the Host select a Template that defines allowed actions, deterministic controls, screen preconditions, approvals, and success checks.
2. WHERE a Template is active, WHEN an Action_Request matches a Template control, THE System SHALL execute the control without calling an AI_Provider.
3. WHERE a Template is active, WHEN the current screen does not satisfy the control's screen precondition, THE System SHALL pause the action and report that the screen state is unsupported.
4. WHERE a Template is active and the Host has enabled agent fallback, WHEN the current screen state is unsupported, THE System SHALL offer the action as an Agent_Task.
5. WHERE a Template is active, WHEN a control's success check does not pass, THE System SHALL record the Action_Result as failed or uncertain according to the evidence.
6. WHERE a Template requires approval for an action, THE System SHALL wait for the Host's approval before executing the action.

### Requirement 15: Android Phones

**User Story:** As a Host with an Android phone and a Mac, I want to share my Android phone the same way as an iPhone, so that my friends can play on it.

#### Acceptance Criteria

1. WHEN the Host starts setup, THE Setup_Guide SHALL let the Host choose the Phone_Platform: iPhone or Android.
2. WHERE the Phone_Platform is Android, THE Setup_Guide SHALL present these steps in order: turn on Developer options, turn on USB debugging, connect the phone by USB, and allow USB debugging for this Mac.
3. WHERE the Phone_Platform is Android, THE Setup_Guide SHALL verify each step through adb before presenting the next step, and SHALL display Recovery_Guidance naming the failed step.
4. WHERE the Phone_Platform is Android, WHEN all steps verify, THE Setup_Guide SHALL display the phone model and Android version.
5. THE Android_Adapter SHALL implement every Device_Adapter operation, including fresh observation, live frames, tap, swipe, text input, ownership, and STOP.
6. THE Android_Adapter SHALL reach the phone only over a USB connection and SHALL not open a network listener on the phone or on the Host's computer.
7. IF more than one Android phone is connected, THEN THE Setup_Guide SHALL ask the Host to disconnect the phones that are not being shared.
8. WHERE the Phone_Platform is Android, IF the USB connection is lost or USB debugging is no longer authorized, THEN THE Desktop_App SHALL pause the Room and display Recovery_Guidance.
9. WHERE the Phone_Platform is Android, IF the phone's screen is off or locked, THEN THE Desktop_App SHALL pause the Room and display Recovery_Guidance.
10. THE Coordinator, Policy_Engine, Room server, and Sharing_Paths SHALL behave identically for both Phone_Platforms.
11. THE Desktop_App SHALL document that Android live video is delivered as screenshots at a lower frame rate than the iPhone stream.
12. WHERE the Phone_Platform is Android, THE Setup_Guide SHALL check the steps automatically at least every 2 seconds and advance without the Host pressing a check button.
13. THE Setup_Guide SHALL show the instructions for the current step before any check runs, for both Phone_Platforms.
14. WHERE the phone is visible on the Host's USB bus but not to adb, THE Setup_Guide SHALL tell the Host that USB debugging is off.
15. WHERE the Phone_Platform is Android and the phone's screen does not stay on while plugged in, THE Setup_Guide SHALL explain that the Room pauses when the phone locks and SHALL offer to turn on Stay awake, changing the setting only when the Host chooses it.

### Requirement 14: Deferred Capabilities

**User Story:** As a product owner, I want deferred capabilities recorded, so that Phase 1 scope stays clear.

#### Acceptance Criteria

1. THE System SHALL exclude voting and credit-bid Admission_Modes from Phase 1.
2. THE System SHALL exclude group chat and local access as validated Sharing_Paths from Phase 1.
3. THE System SHALL exclude payment processing from Phase 1.
4. THE Desktop_App SHALL not present agent-device as a supported Device_Adapter in Phase 1.
