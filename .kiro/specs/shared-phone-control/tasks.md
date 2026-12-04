# Implementation Plan: Shared Phone Control

## Overview

New components (Electron Desktop_App, Room server, Coordinator, Policy_Engine, Proof_Store, Credential store, Sharing_Path manager with three SharingProvider implementations, AI gateway, Recovery manager, Template engine, and the Device_Adapter contract) are implemented in TypeScript. The existing Python spike code (SideTap, WDA client, control_owner) is not rewritten. The SideTap_Adapter wraps it behind a separate process boundary. Sharing is provider-neutral: the Room server and Coordinator see only the SharingProvider interface, and Tailscale Funnel, Cloudflare Tunnel, and ngrok are three implementations of it. Provider tests use mocked CLIs only. Each task builds on the previous ones and ends with wiring. Phase 2 Templates come last. agent-device is not implemented and is not offered as an adapter in Phase 1.

## Tasks

- [x] 1. Set up project foundation and the Device_Adapter contract
  - [x] 1.1 Scaffold the TypeScript workspace and record the language decision
    - State the implementation language decision in the project README and a code comment at the workspace root: TypeScript for the Electron app, Room server, Coordinator, Policy_Engine, Sharing_Path manager, and all other new components. The existing Python spike code (SideTap, WDA client, control_owner) is wrapped by the SideTap_Adapter as a separate process boundary.
    - Create packages for desktop app, room server, core (coordinator, policy, classifier, holds), adapter contract, sidetap adapter, sharing (provider contract, manager, providers), and credential store
    - Set up the test runner and fast-check, with a default of at least 100 iterations per property test
    - Add a lint or dependency rule that core packages import only the Device_Adapter and SharingProvider contract packages, never the SideTap_Adapter or a provider implementation
    - _Requirements: 2.2, 2.3, 2.4_

  - [x] 1.2 Define the Device_Adapter contract, shared data models, and a fake adapter
    - Define operations: observe, frames, tap, swipe, text, acquire_ownership, release_ownership, get_ownership, revoke_ownership, stop_state
    - Define the closed error set (unsupported-operation, not-owner, stop-engaged, observation-unavailable, device-unreachable, command-in-flight, unknown) and CommandReceipt with an unconfirmed state
    - Define data models: Room, Viewer, TurnState, ActionRequest, PolicyVerdict, AdmissionDecision, Observation, ProofRecord, SharingPath, CheckResult, ExposurePlan, CredentialEntry, Settings, OwnershipMarker, SetupProgress
    - Build a configurable fake adapter (generated observations, receipts, confirmations, ownership, failures) and a fake clock
    - _Requirements: 2.1, 2.5_

  - [ ]* 1.3 Write property test for unsupported operations
    - **Property 5: Unsupported operations return an explicit error**
    - **Validates: Requirements 2.5**

- [x] 2. Implement the SideTap_Adapter
  - [x] 2.1 Build the Python bridge process around the spike code
    - Expose the spike's SideTap, WDA client, and control_owner behind a local loopback-only request interface (stdio or loopback socket) covering every contract operation
    - Return an explicit unsupported-operation error for anything not provided
    - Make sure no vendor telemetry is sent to external hosts
    - _Requirements: 2.2, 2.5, 12.5_

  - [x] 2.2 Implement the TypeScript SideTap_Adapter client
    - Implement the Device_Adapter contract by calling the bridge process, and manage its lifecycle (start, health, shutdown that releases ownership)
    - Map bridge failures to the closed error set and report unconfirmed receipts honestly
    - Make this the only Device_Adapter registered in Phase 1
    - _Requirements: 2.1, 2.2, 2.3, 14.4_

  - [ ]* 2.3 Write the reusable Device_Adapter contract test suite
    - Cover every contract operation and error code; run it against the fake adapter always
    - Run it against the SideTap_Adapter on a physical iPhone only when explicitly enabled and no user or agent is using the viewer
    - _Requirements: 2.1, 2.5_

- [x] 3. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 4. Implement the phone Setup_Guide
  - [x] 4.1 Implement the Setup_Guide state machine and verifiers
    - Fixed step order: USB connect, trust Mac, Developer Mode, sign WDA runner, trust developer certificate, enable UI Automation
    - Gate each step on its verifier; produce Recovery_Guidance naming the failed step and corrective action
    - Show the phone model and iOS version on completion
    - Start WDA and forwarding bound to loopback addresses only
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5_

  - [ ]* 4.2 Write property test for ordered and gated setup steps
    - **Property 1: Setup steps are ordered and gated by verification**
    - **Validates: Requirements 1.1, 1.2, 1.4**

  - [ ]* 4.3 Write property test for ready summary device identity
    - **Property 3: Ready summary shows device identity**
    - **Validates: Requirements 1.4**

  - [ ]* 4.4 Write property test for loopback-only forwarding
    - **Property 4: Forwarding is loopback only**
    - **Validates: Requirements 1.5**

- [x] 5. Implement the Credential store and provider-neutral Sharing_Path
  - [x] 5.1 Implement the Credential store and log redaction
    - Store AI_Provider credentials and Provider_Credentials in the Host's local data directory with OS-user-only permissions
    - Provide a log writer that redacts stored secret values, including inside provider error details
    - Never copy a secret into a Viewer payload or a Proof_Record
    - _Requirements: 4.10, 4.11, 10.2_

  - [x] 5.2 Define the SharingProvider interface, check runner, and a fake provider
    - Operations: id, setup_steps, check, start, stop, status; closed provider error set (not-installed, not-authenticated, start-failed, stop-failed, status-unavailable, unknown)
    - Implement the shared Reachability_Check runner that runs the five checks in order (installed, authenticated, tunnel active, only the Room port exposed, reachable from outside the local network) and returns one CheckResult per check
    - Build Recovery_Guidance that names the failed check and the selected provider
    - Build a fake SharingProvider with generated check outcomes
    - _Requirements: 4.2, 4.3, 4.4, 4.6_

  - [x] 5.3 Implement the exposure plan builder
    - Pure function: from the local ports (including WDA 8100 and raw stream 9100) and the Room server port, return a plan containing exactly the Room server port
    - Return an error, not an empty or widened plan, when no Room server port is configured
    - Used for every provider and compared against provider status by the "only the Room port exposed" check
    - _Requirements: 4.7_

  - [x] 5.4 Implement the Tailscale Funnel provider
    - Wrap the Tailscale CLI for sign-in state, Funnel enablement, and serve and funnel commands for the Room port
    - Provide Tailscale-specific setup_steps, check mapping, start, stop (safe when already stopped), and status
    - Map raw CLI output to CheckResults and provider errors without writing credentials to output
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.7, 4.10, 4.11_

  - [x] 5.5 Implement the Cloudflare Tunnel provider
    - Wrap the cloudflared CLI for tunnel login and tunnel run for the Room port
    - Provide Cloudflare-specific setup_steps, check mapping, start, stop (safe when already stopped), and status
    - Map raw CLI output to CheckResults and provider errors without writing credentials to output
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.7, 4.10, 4.11_

  - [x] 5.6 Implement the ngrok provider
    - Wrap the ngrok CLI or local agent API for the auth token and a tunnel to the Room port
    - Provide ngrok-specific setup_steps, check mapping, start, stop (safe when already stopped), and status
    - Map raw CLI output to CheckResults and provider errors without writing credentials to output
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.7, 4.10, 4.11_

  - [ ]* 5.7 Write mocked-CLI tests for the Tailscale Funnel provider
    - Canned output for installed, signed-out, Funnel running, extra routes exposed, start failure, and stop failure
    - Check the start and stop commands built from the exposure plan and that no credential appears in output
    - _Requirements: 4.2, 4.3, 4.4, 4.7, 4.11_

  - [ ]* 5.8 Write mocked-CLI tests for the Cloudflare Tunnel provider
    - Same canned scenarios as 5.7 against a mocked cloudflared
    - _Requirements: 4.2, 4.3, 4.4, 4.7, 4.11_

  - [ ]* 5.9 Write mocked-CLI tests for the ngrok provider
    - Same canned scenarios as 5.7 against a mocked ngrok
    - _Requirements: 4.2, 4.3, 4.4, 4.7, 4.11_

  - [ ]* 5.10 Write the reusable SharingProvider contract test suite
    - Cover setup_steps, all five check names, start, stop (including when already stopped), status, and the provider error set
    - Run it against the fake provider and against all three provider implementations using their mocks, so a future provider must pass the same suite
    - _Requirements: 4.1, 4.2, 4.3, 4.8_

  - [x] 5.11 Implement the Sharing_Path manager
    - Select a provider, show its setup_steps, run the five checks, display each result, and mark the path ready only when all five pass
    - Start the Active_Sharing_Path with the exposure plan when a Room starts and require a ready path; stop it when the Room ends
    - On a path switch, stop the previous provider, invalidate the previous Room_Link, then run the new provider's setup and checks before issuing a new link
    - Warn the Host naming the provider when stop fails, while still ending the Room and invalidating the link
    - Offer only the three providers; mark local access and group chat as not validated
    - _Requirements: 3.4, 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9, 4.12, 4.13_

  - [ ]* 5.12 Write property test for credentials staying local
    - **Property 31: Credentials stay local**
    - **Validates: Requirements 4.10, 4.11, 10.2**

  - [ ]* 5.13 Write property test for readiness requiring all five checks
    - **Property 10: A Sharing_Path is ready only if all five checks pass**
    - **Validates: Requirements 4.3, 4.5, 4.6, 4.13**

  - [ ]* 5.14 Write property test for the exposure plan
    - **Property 11: Exposure plan contains only the Room interface for every provider**
    - **Validates: Requirements 4.7**

  - [ ]* 5.15 Write property test for recovery guidance naming the failure
    - **Property 2: Recovery guidance names the failure**
    - **Validates: Requirements 1.3, 4.4, 11.4**

- [x] 6. Implement hold state, Policy_Engine, and Result_Classifier
  - [x] 6.1 Implement the Room hold-flag state machine
    - Flags: STOP, Takeover, failure hold (including unreachable Active_Sharing_Path), crash hold, uncertain hold, with the clear rules from the design
    - STOP is cleared only by the Host, including after Takeover; Takeover is rejected while a command is in flight
    - Persist the OwnershipMarker before acquiring ownership; fail closed on corrupt state
    - _Requirements: 7.1, 7.3, 7.4, 7.5, 7.6, 7.7, 11.5_

  - [x] 6.2 Implement the Policy_Engine
    - Check allowed actions, ownership via the adapter, and STOP; return a verdict with a reason
    - Apply identical rules in both modes and to Agent_Task requests
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6_

  - [x] 6.3 Implement the Result_Classifier
    - Pure function from receipt, confirmation, observation availability, and verified screen change to exactly one Action_Result
    - Never return succeeded from a receipt alone
    - _Requirements: 8.4, 9.2, 9.3, 9.4_

  - [ ]* 6.4 Write property test for mode-independent policy verdicts
    - **Property 16: Policy verdict is independent of mode**
    - **Validates: Requirements 6.2, 6.5, 6.6**

  - [ ]* 6.5 Write property test for blocked states
    - **Property 18: Blocked states reject every request**
    - **Validates: Requirements 6.3, 6.4, 7.5, 11.1, 11.2, 11.3, 11.4, 11.5**

  - [ ]* 6.6 Write property test for Takeover and in-flight commands
    - **Property 19: Takeover respects in-flight commands**
    - **Validates: Requirements 7.3, 7.4**

  - [ ]* 6.7 Write property test for explicit hold clearing
    - **Property 20: Hold flags clear only by explicit action**
    - **Validates: Requirements 7.6, 7.7**

  - [ ]* 6.8 Write property test for STOP during an in-flight action
    - **Property 21: In-flight action at STOP is uncertain unless confirmed**
    - **Validates: Requirements 7.2**

  - [ ]* 6.9 Write property test for evidence-based classification
    - **Property 24: Results are classified from evidence**
    - **Validates: Requirements 8.4, 9.2, 9.3, 9.4**

- [x] 7. Implement the Proof_Store
  - [x] 7.1 Implement Proof_Store and the Viewer projection
    - Store records (screenshots, description, timestamp, result, elapsed time) in the Host's local data directory with OS-user-only permissions
    - Projection by Proof_Visibility (full, blurred, result status only); default result status only; withhold unblurred bytes for the other two
    - _Requirements: 9.7, 9.8, 9.9, 9.10, 9.11, 12.1_

  - [ ]* 7.2 Write property test for proof storage round trip
    - **Property 27: Proof records round trip through local storage**
    - **Validates: Requirements 9.7**

  - [ ]* 7.3 Write property test for Proof_Visibility projection
    - **Property 28: Viewer proof follows Proof_Visibility**
    - **Validates: Requirements 9.9, 9.10, 9.11**

- [x] 8. Implement the Coordinator and action pipeline
  - [x] 8.1 Implement Admission_Modes and turn management
    - Anarchy_Mode and Turn_Mode, default Turn_Mode, Host-configured turn duration with timer-driven turn passing in queue order
    - Not-your-turn rejection; mode changes affect only later requests
    - Access the phone only through the Device_Adapter
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 2.3_

  - [ ]* 8.2 Write property test for Anarchy_Mode ordering
    - **Property 12: Anarchy mode admits in receipt order**
    - **Validates: Requirements 5.2**

  - [ ]* 8.3 Write property test for Turn_Mode admission
    - **Property 13: Turn mode admits only the turn holder**
    - **Validates: Requirements 5.3, 5.4**

  - [ ]* 8.4 Write property test for turn passing
    - **Property 14: Turn passes in queue order**
    - **Validates: Requirements 5.5**

  - [ ]* 8.5 Write property test for mode changes
    - **Property 15: Mode changes apply only to later requests**
    - **Validates: Requirements 5.6**

  - [x] 8.6 Implement the serialized per-Room action pipeline
    - Stages: gate check, policy, admission, Fresh_Observation, staleness check, before capture, execute, after capture, classify, record
    - Reject on observation failure (result failed) and on a changed screen fingerprint
    - Record admission-to-after elapsed time; never retry uncertain results; set the uncertain hold and notify the Host and Viewer
    - Require a new Fresh_Observation before the next action after uncertain results or cleared failures
    - _Requirements: 6.1, 8.1, 8.2, 8.3, 8.4, 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 11.6, 12.1_

  - [ ]* 8.7 Write property test for policy before admission
    - **Property 17: Policy runs before admission**
    - **Validates: Requirements 6.1**

  - [ ]* 8.8 Write property test for observation gating
    - **Property 23: Observation precedes execution and gates it**
    - **Validates: Requirements 8.1, 8.2, 8.3**

  - [ ]* 8.9 Write property test for before and after proof and elapsed time
    - **Property 25: Executed actions have before and after proof**
    - **Validates: Requirements 9.1, 12.1**

  - [ ]* 8.10 Write property test for uncertain results
    - **Property 26: Uncertain results are not retried and gate the next action**
    - **Validates: Requirements 9.5, 9.6, 11.6**

- [x] 9. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 10. Implement the Room server and Viewer web interface
  - [x] 10.1 Implement the Room server
    - Unique, unguessable Room_Links built from the Active_Sharing_Path's public URL; join with no installation; Room-unavailable message for unknown, expired, or invalidated links
    - Fan out the phone's current screen to all Viewers only; no historical or per-Viewer sessions
    - Accept Action_Requests carrying the Viewer's screen fingerprint and return accept, reject with reason, or result, filtered by Proof_Visibility
    - End Room: disconnect Viewers, invalidate the link, and stop the Active_Sharing_Path through the Sharing_Path manager; invalidate the previous link on a path switch
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 4.8, 4.9, 12.4_

  - [x] 10.2 Implement the Viewer browser UI
    - Live screen, tap, swipe, and text input, turn status, and reject, uncertain, and result notices
    - _Requirements: 3.2, 3.5, 5.4, 8.3, 9.6, 9.9_

  - [ ]* 10.3 Write property test for unique Room links
    - **Property 6: Room links are unique**
    - **Validates: Requirements 3.1**

  - [ ]* 10.4 Write property test for link resolution
    - **Property 7: Link resolution admits only active Rooms**
    - **Validates: Requirements 3.2, 3.3**

  - [ ]* 10.5 Write property test for ending a Room
    - **Property 8: Ending a Room clears access and stops exposure**
    - **Validates: Requirements 3.4, 4.8**

  - [ ]* 10.6 Write property test for switching the Sharing_Path
    - **Property 9: Switching the Sharing_Path stops the previous exposure and invalidates the old link**
    - **Validates: Requirements 4.9, 3.3**

- [x] 11. Implement the optional AI gateway
  - [x] 11.1 Implement the AI gateway
    - Disabled by default; credentials kept in the Credential store and excluded from Viewer payloads, Proof_Records, and logs
    - Reject Agent_Task with a no-provider reason when unconfigured; send screen content only for Host-enabled Agent_Tasks; stop on disable
    - Route Agent_Tasks through the same policy and pipeline
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 6.5_

  - [ ]* 11.2 Write property test for operation without an AI_Provider
    - **Property 29: Rooms work without an AI_Provider**
    - **Validates: Requirements 10.1**

  - [ ]* 11.3 Write property test for AI data flow gating
    - **Property 30: AI data flows only when configured and enabled**
    - **Validates: Requirements 10.3, 10.4, 10.5**

- [x] 12. Implement the Recovery manager
  - [x] 12.1 Implement the Recovery manager with Sharing_Path re-checks
    - Map USB disconnect, phone lock or sleep, WDA stop or signing expiry, and crash-with-ownership to hold flags and Recovery_Guidance
    - Re-run the Reachability_Checks on the Active_Sharing_Path periodically and on events; on failure engage the failure hold and show guidance specific to the provider, naming the failed check; clearing requires the failed check to pass again
    - Require a Fresh_Observation when a condition clears; crash hold needs an explicit Host resume
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.5, 11.6_

- [x] 13. Build the Desktop_App and wire everything together
  - [x] 13.1 Build the Electron shell, setup UI, and sharing UI
    - Phone Setup_Guide flow, Room start and end
    - Sharing provider selection (Tailscale Funnel, Cloudflare Tunnel, ngrok), the per-provider setup flow, and display of the five Reachability_Check results with failure guidance
    - Show a path as ready only when all five checks pass; allow switching the Active_Sharing_Path
    - Label local access and group chat as not validated and do not offer them; do not list agent-device as an adapter
    - _Requirements: 1.1, 1.4, 3.1, 4.1, 4.2, 4.3, 4.4, 4.5, 4.9, 4.12, 4.13, 14.2, 14.4_

  - [x] 13.2 Build the Host controls, settings, and documentation screens
    - STOP, Takeover and release, ownership holder display, Admission_Mode, turn duration, allowed actions, Proof_Visibility, AI settings, provider credential entry, and proof history
    - Document the cooperative-only limit of exclusive control and the absence of a 200 ms latency guarantee
    - Exclude voting, credit bids, and payments
    - _Requirements: 7.1, 7.3, 7.8, 9.8, 12.2, 12.3, 14.1, 14.3, 14.4_

  - [ ]* 13.3 Write property test for the ownership display
    - **Property 22: Ownership display reflects state**
    - **Validates: Requirements 7.8**

  - [x] 13.4 Wire all components end to end
    - Connect the Desktop_App, Room server, Coordinator, Policy_Engine, Proof_Store, Credential store, Sharing_Path manager with its three providers, AI gateway, Recovery manager, and SideTap_Adapter; start and stop the bridge with the app
    - _Requirements: 2.3, 2.4, 3.5, 4.1, 6.1, 9.7, 11.1_

  - [ ]* 13.5 Write example tests
    - Default Turn_Mode, two-mode list, default Proof_Visibility, exactly three Sharing_Paths offered, not-validated labels for local access and group chat, documented limits text, exposure stopped on Room end against mocked providers, STOP rejection within 1 second on the fake adapter, adapter list excludes agent-device, no voting, credit, or payment features
    - _Requirements: 4.1, 4.8, 4.12, 5.1, 5.7, 7.1, 9.11, 12.2, 12.3, 14.1, 14.2, 14.3, 14.4_

  - [ ]* 13.6 Write integration and smoke checks using mocked providers
    - Live screen reaching two Viewers, loopback-only listening sockets for WDA and the raw stream, only the Room port in each provider's exposure plan, no historical-session route, core packages import only the adapter and provider contracts, no vendor telemetry from the bridge
    - _Requirements: 1.5, 2.3, 2.4, 3.5, 4.7, 12.4, 12.5_

  - [ ]* 13.7 Write an opt-in real-provider reachability smoke script
    - A script that runs the five Reachability_Checks against a real Sharing_Provider using the Host's own account
    - Disabled unless the user explicitly enables it with an environment flag; never part of the default test run
    - _Requirements: 4.3, 4.6_

- [x] 14. Implement Phase 2 Templates
  - [x] 14.1 Implement the Template engine
    - Templates define allowed actions, deterministic controls, screen preconditions, approvals, and success checks
    - Run matching controls without AI calls; pause on failed preconditions with an unsupported-screen report; offer Agent_Task only when the Host enabled fallback
    - Wait for Host approval where required; failed success checks yield failed or uncertain
    - Run through the same policy, ownership, observation, and proof pipeline
    - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.5, 13.6_

  - [ ]* 14.2 Write property test for AI-free template controls
    - **Property 32: Templates avoid AI for matching controls**
    - **Validates: Requirements 13.2**

  - [ ]* 14.3 Write property test for preconditions, fallback, and approvals
    - **Property 33: Template preconditions, fallback, and approvals**
    - **Validates: Requirements 13.3, 13.4, 13.6**

  - [ ]* 14.4 Write property test for failed success checks
    - **Property 34: Failed success checks are never succeeded**
    - **Validates: Requirements 13.5**

- [x] 15. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 16. Implement the Android_Adapter
  - [x] 16.1 Implement the adb runner, ownership lock, and STOP flag
    - Every adb call uses `-s <serial>`, a timeout, and argument arrays (no shell strings built from Viewer input except escaped `input text`)
    - Local lock file with control_owner's rules: in-flight blocks revoke, unreadable state fails closed
    - _Requirements: 15.5, 15.6_
  - [x] 16.2 Implement observe, frames, tap, swipe, and text on adb
    - screencap plus uiautomator dump, fingerprint without the status bar, screen size from `wm size`
    - Screenshot polling frame source while Viewers watch
    - Text limited to printable ASCII with shell escaping
    - _Requirements: 15.5, 15.6, 15.11_
  - [ ]* 16.3 Run the Device_Adapter contract suite against the Android_Adapter with a mocked adb
    - _Requirements: 15.5_

- [x] 17. Implement Android setup and recovery
  - [x] 17.1 Implement the Android Setup_Guide verifiers and phone identity
    - Steps in order: Developer options, USB debugging, USB connected, USB debugging allowed; multiple phones rejected
    - _Requirements: 15.2, 15.3, 15.4, 15.7_
  - [x] 17.2 Implement Android recovery probes
    - Connected and authorized from `adb devices`; locked or screen off from `dumpsys window`
    - _Requirements: 15.8, 15.9_

- [x] 18. Add the Phone_Platform choice to the Desktop_App
  - [x] 18.1 Let the Host choose iPhone or Android and wire the matching adapter, setup, and recovery
    - Persist the choice; show Android limits in the documentation screen
    - _Requirements: 15.1, 15.10, 15.11, 2.2_
  - [x] 18.2 Checkpoint - Ensure all tests pass
    - Ensure all tests pass, ask the user if questions arise.

- [x] 19. Automatic setup
  - [x] 19.1 Show current-step instructions and poll Android setup automatically
    - _Requirements: 15.12, 15.13, 15.14_
  - [x] 19.2 Add "Set up for me" for Tailscale Funnel, Cloudflare Tunnel, and ngrok
    - Homebrew installs for cloudflared and ngrok; Tailscale's download, sign-in, and Funnel consent pages; ngrok token page; polling until ready, then the five checks
    - _Requirements: 4.14, 4.15_

- [x] 20. Fixes from live testing on a Samsung Galaxy A32 (Android 13)
  - [x] 20.1 Keep system UI (lock screen, shade, dialogs) in Android fingerprints; ignore only clock, date, battery, and status icons
  - [x] 20.2 Faster Android observation: raw screencap, UI dump reused while pixels below the status bar are unchanged, wait for the screen to settle after input
  - [x] 20.3 Offer "Keep screen on" (Stay awake) during Android setup
    - _Requirements: 15.15_
  - [x] 20.4 ngrok: saved token in a private temporary config; report a rejected token on the "Signed in" check
  - [x] 20.5 Cloudflare: report Quick Tunnel rate limiting; ignore the API host
  - [x] 20.6 Stop an exposed sharing path when the app quits
  - [x] 20.7 Restyle the Host app and Viewer page with shadcn/ui design tokens, Rubik, and light/dark themes

- [x] 21. Apple signing help
  - [x] 21.1 Detect usable Apple Development teams from the Mac's certificates (Team ID from the certificate OU) and suggest a unique bundle ID
  - [x] 21.2 Info tags for Team ID and bundle ID, a team picker, and steps for Hosts without an Apple developer account
    - _Requirements: 1.1, 1.3_

- [x] 22. Home screen built around hosting one room
  - [x] 22.1 Main page is the three-step host flow (Phone, Sharing, Start); finished steps fold to a summary with "Change"
  - [x] 22.2 While a room is live, the main page shows the room: link, copy and open, viewers, phone, controls, recent actions, End room
  - [x] 22.3 "Join room" in the top right opens a pasted room link in the browser, after checking it is a room link
  - [x] 22.4 Settings and History move to icon buttons in the header
- [x] 23. Friend Viewer as a React app
  - [x] 23.1 `packages/viewer`: Vite + React + Tailwind 4 with shadcn/ui tokens and Rubik; typed room client (`useRoom`) for join, events, stream, action, refresh
  - [x] 23.2 Live screen with tap and swipe by pointer, gesture markers, text and Ask AI inputs (shown only when allowed), activity list with proof images, room-ended page, reconnect after a dropped key
  - [x] 23.3 Room server serves the build at /r/<token> and /r/<token>/assets/<file> (flat names, known types, live room only) with CSP script-src 'self' and style-src 'self'; a missing build shows "not ready"
  - [x] 23.4 `npm run build:viewer`, `npm run dev:viewer` (Vite proxy to the room on PHONE_HARNESS_ROOM_PORT); `build:desktop` builds and copies the viewer into dist/viewer
  - _Requirements: 3.2, 3.3, 3.5, 5.4, 8.3, 9.6, 9.9_
- [x] 24. Connect your AI with a subscription
  - [x] 24.1 CLI discovery and isolated environment (`ai/cli.ts`); node-pty sign-in for `claude setup-token` and `codex login --device-auth` with URL, code, and credential parsing and validation (`ai/subscription-login.ts`)
  - [x] 24.2 `AiConnections` state machine (disconnected, starting, pending, connected, error), one sign-in at a time, credentials in the CredentialStore as `ai-subscription`, secrets added to the Redactor
  - [x] 24.3 Plan runners (`ai/subscription-runtime.ts`): `claude -p` stream-json with the screenshot and no tools, MCP, or settings; `codex app-server` thread with read-only sandbox, approvals never, features off, and token refresh saved back
  - [x] 24.4 AiGateway providers claude and chatgpt alongside the API keys; empty model uses the CLI default
  - [x] 24.5 Settings: "Connect your AI" list, sign-in panel (device code, Claude code paste, reopen, cancel), provider choice; IPC methods aiConnect, aiSubmitCode, aiReopen, aiCancel, aiDisconnect
  - _Requirements: 10.2, 10.3, 10.4, 10.5, 10.6, 10.7, 10.8_

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP
- Each task references specific requirements for traceability
- Property tests validate universal correctness properties; each of the 34 properties has its own sub-task and test file
- Provider tests use mocked CLIs only; real-provider reachability is an opt-in manual smoke script
- Hardware tests against the SideTap_Adapter run only when explicitly enabled and the viewer is not in use
- Latency to 200 ms, WebRTC, cable recovery on hardware, signing renewal, and provider CLI behavior across versions are measured or documented, not asserted

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["1.3", "2.1", "4.1", "5.1", "5.2", "5.3", "6.1", "6.3", "7.1"] },
    { "id": 3, "tasks": ["2.2", "4.2", "4.3", "4.4", "5.4", "5.5", "5.6", "5.12", "5.14", "6.2", "6.6", "6.7", "6.8", "6.9", "7.2", "7.3", "11.1"] },
    { "id": 4, "tasks": ["2.3", "5.7", "5.8", "5.9", "5.10", "5.11", "6.4", "6.5", "8.1", "11.2", "11.3"] },
    { "id": 5, "tasks": ["5.13", "5.15", "8.2", "8.3", "8.4", "8.5", "8.6", "10.1"] },
    { "id": 6, "tasks": ["8.7", "8.8", "8.9", "8.10", "10.2", "10.3", "10.4", "10.5", "10.6", "12.1", "14.1"] },
    { "id": 7, "tasks": ["13.1", "14.2", "14.3", "14.4"] },
    { "id": 8, "tasks": ["13.2"] },
    { "id": 9, "tasks": ["13.3", "13.4"] },
    { "id": 10, "tasks": ["13.5", "13.6", "13.7"] }
  ]
}
```
