# Physical phone feasibility spike

## Product direction

The [Crowdplay desktop app implementation plan](https://chatgpt.com/space/page_f1b6b634042c819195a0e30d959ccb04)
is the current product plan. This README records the underlying device spike.
Reuse SideTap for iPhone viewing and MCP control; build only demonstrated gaps.
The host uses an Electron desktop app with guided setup for nontechnical users.
Friends join through a browser or group chat without installing the desktop app.
The coordinator admits actions through direct/anarchy, turn-taking, voting, or
later credit-based bids, independently of direct, agent-assisted, or hybrid
execution. AI is optional; all inputs still pass through policy and ownership
checks. The owner retains STOP and explicit takeover.

Browser rooms and asynchronous group chats share the same decision engine,
app-specific action presets, permissions, executors, and evidence records.
Presets define allowed actions, deterministic controls or agent tasks, approvals, and success
checks. Each selected action requires fresh observation, before/after proof under
the owner's sharing policy, and a succeeded, failed, or uncertain result. Unknown
outcomes must not trigger blind mutation retries.

Phase 1 delivers guided phone setup and a working shared room, optional
bring-your-own AI provider, one validated sharing path, proof, and recovery
guidance. Planned sharing choices include local access, Tailscale private/Funnel,
Cloudflare Tunnel, ngrok, and group chat. Phase 2 builds reusable app-specific
templates so routine controls avoid LLM calls, with screen preconditions and
verification. Unsupported states pause or use an explicitly enabled agent fallback.

All viewers follow the phone's current screen; historical screenshots are not
independent live app sessions. Automatic notification access remains unverified.
Bidding starts with noncash room credits; actual payments are outside initial
scope. Existing ownership work is a spike extension, not a completed room or
desktop installer. The app will reuse and guide backend signing/setup workflows.

## Spike objective

Prove a physical iPhone can expose its UI, accept an intentional test gesture,
and supply continuous frames before building the shared service.

## Host baseline

Checked 2026-11-03:

- Apple silicon Mac, macOS 26.5.1; Xcode selected at `/Applications/Xcode.app`.
- ADB installed; no Android device attached.
- iPhone 17 Pro Max on iOS 26.6.2 is now available over wired USB, paired,
  unlocked, and has Developer Mode and developer disk image services enabled.
- Argent 0.20.0 installed; its tool-server is stopped with stale state.
- `scrcpy` and `ios` (go-ios) were not found on PATH.
- Installed libusbmuxd 2.1.1_1 for loopback USB forwarding through `iproxy`.

WDA installation, native UI inspection, a navigation tap, screenshots, and MJPEG
delivery are now validated on the connected iPhone. SideTap browser display,
taps, swipes, and batched text input are also validated. MCP and WebRTC remain
unvalidated.
Argent's installed version predates the documented v0.24.0 physical iOS addition;
evaluate a pinned newer version in isolation if needed, rather than silently
upgrading the global installation.

## WDA preparation result

Downloaded `appium-webdriveragent@16.17.8` with package scripts disabled into
ignored `.spike/wda/`. Package SHA-1: `37310594d5db30a7d8ab2b686a0afb5fb37d1866`.
The package includes BSD-licensed native source and an Xcode project.
An unsigned `build-for-testing` for generic iOS completed successfully with
Xcode 26.6. This validates compilation only; it does not validate device execution.

The first signed device build failed because Xcode had no account configured and
no matching development provisioning profile. After signing in to the selected
Apple developer account, `build-for-testing` succeeded and the runner installed as
`com.example.phoneharness.wda.xctrunner`.

The first launch was blocked by iOS because the developer certificate was not
trusted. Trusting the developer entry in Settings → General → VPN & Device
Management resolved it. The next launch timed out enabling automation mode;
enabling UI Automation on the phone resolved that. The subsequent launch reached
`WebDriverAgent is ready to accept commands`.

WDA supports `USE_IP` for binding both its HTTP server and screenshot broadcaster.
Configure that to `127.0.0.1` in the test runner environment. Forward only localhost
ports with `iproxy --udid DEVICE_UDID --source 127.0.0.1 8100:8100 9100:9100`.
Do not assume setting the host's environment alone propagates into the test runner.

## First physical device results

Measured 2026-11-03 on the iPhone 17 Pro Max, iOS 26.6.2, over USB with
Xcode 26.6 and WDA 16.17.8:

| Probe | Result |
| --- | --- |
| WDA status request | Approximately 6 ms |
| Create Settings session | 2,450 ms |
| Initial native UI tree | 194 nodes in 1,190 ms |
| Screenshot requests, 10 samples | p50 115 ms; p95 193 ms |
| MJPEG at default 10 FPS target | 95 frames / 10.04 seconds = 9.46 FPS |
| MJPEG at 30 FPS target | 277 frames / 10.017 seconds = 27.65 FPS |
| Frame-batch gaps at 30 FPS target | p50 36.13 ms; p95 38.63 ms |
| Navigation tap | Settings → Battery verified through a fresh UI tree |
| Successful tap command duration | 1,558 ms, not input-to-visible-response latency |

Capture used the default MJPEG quality of 25 and scale of 100. A captured full
screenshot was 1320 × 2868 pixels. The MJPEG cadence counts received frames,
including repeated content; it does not measure unique visual changes.

The first attempt to tap General returned successfully but did not navigate.
Inspection showed the row partly covered by Settings' floating search bar even
though the native tree marked it visible. A fresh observation and a fully exposed
Battery row produced a verified navigation. Do not treat `visible=true` or a
successful tap response as proof of a successful interaction.

The browser automation tool returned `ERR_BLOCKED_BY_CLIENT` for direct local
MJPEG URLs in both available browser paths. Embedding the stream through SideTap's
same-origin `/stream` route subsequently worked. A video-only stream is available while the spike processes run at
`http://127.0.0.1:8766`; the WDA control endpoint remains at port 8100 and the
primary MJPEG forward at 9100. Use `http://127.0.0.1:8770` for the interactive
SideTap viewer. These processes are temporary, not managed services.

## SideTap viewer result

Tested upstream commit `05b05c1da96f7fe3e720f49e033be1455d52810a`
(MIT, copyright 2026 Wes Sander). The ignored clone is `.spike/sidetap`.
`spikes/run_sidetap.py` reuses its viewer HTML, gesture handlers, and WDA client;
Xcode and USB forwarding remain externally managed. Its Windows-oriented
setup, healing, syslog, clipboard extraction, and messaging workflows are not
started or exposed by this launcher. Some upstream labels still mention Windows.

With the existing runner and forwards active:

```sh
uv venv .spike/sidetap-venv
uv pip install --python .spike/sidetap-venv/bin/python requests==2.32.5
.spike/sidetap-venv/bin/python spikes/run_sidetap.py
```

Open `http://127.0.0.1:8770`. Capture targets 30 FPS, JPEG quality 70, scale 50;
the earlier capture benchmark used different quality/scale settings and must not
be treated as a benchmark of this viewer.

Verified through the browser against the physical phone:

- Live video renders through the same-origin MJPEG proxy.
- Clicking Battery navigates Settings → Battery.
- Dragging upward scrolls Battery content and reveals the lower settings.
- Clicking the back arrow and search field works.
- The Send text box delivers a complete text batch; `Battery` appeared in the
  phone's search field. The temporary query was cleared afterward.
- Direct automated keyboard typing forwarded only its first character. Whether
  this is input automation or viewer behavior remains unresolved; use Send text
  for now. Full keyboard handling is not validated.
- Foreign Origin and Host headers receive 403; disabled setup route receives 404.

Local action metadata is written to `.spike/sidetap-state/agent_activity.log`
and displayed in the Activity panel. This is an upstream activity feed, not a
complete audit log or latency trace. WDA runner output is in `.spike/wda-sidetap.log`.
The state directory is private to the local OS user. No full outbound-traffic
audit has been completed; `DO_NOT_TRACK=1` alone is not evidence of zero telemetry.

This proves reuse of SideTap's browser controls on macOS with external WDA.
It does not yet prove shared MCP/browser control leases, remote authentication,
WebRTC, multiple viewers, rotation, cable recovery, signing renewal, or the
sub-200 ms end-to-end target. WDA required a manual runner restart before this
test after its earlier process connection was invalidated.

Results are a short feasibility sample, not a performance guarantee. The
sub-200 ms input-to-visible-response target has not been established. No device
settings were changed by the navigation taps. Setup required the user to enable
developer trust and UI Automation; WDA itself may configure keyboard preferences
as part of XCTest setup.

## MCP alongside the viewer

Tested 2026-11-03 using SideTap's existing stdio MCP server and MCP SDK 1.30.0
in the isolated spike environment. No Claude configuration was changed and no
running Claude session was attached. This was a real MCP initialization,
tool-discovery, and tool-call test using the SDK client, not direct helper calls.

- Server advertised 31 tools. `screen_info`, `current_app`, `screenshot`, and
  `find_text` succeeded against the live phone.
- During those calls the viewer's `/stream` delivered 222 JPEG starts in 8.02 s
  (27.7 received frames/s, about 22.3 MB). This short sample is not a sustained
  reliability or end-to-end latency benchmark.
- Engaging STOP through the viewer API blocked MCP `press_home` in 3 ms with an
  explicit STOP error. MCP screenshots still worked. STOP was restored to off.
- MCP `tap_text("Battery", exact=True)` navigated into Battery; a fresh native
  tree confirmed the Battery page. `find_text("Daily Usage")` returned no match
  despite that label appearing as an Other container in the native tree: the
  helper's filtered representation must not be confused with the full UI tree.
- Browser and MCP use the same configured state directory and shared WDA session
  file. They are separate processes, not a unified command scheduler.

**Concrete gap:** `viewer.py` uses a process-local `threading.Lock`. Its
`_human_gesture` documentation explicitly acknowledges that the MCP process is
not protected by that lock and may observe temporary shared WDA idle settings.
STOP is a shared kill switch, not an exclusive control lease; it does not revoke
already in-flight work. We did not deliberately race conflicting phone actions.
The original single-controller/explicit-takeover requirement is therefore not
satisfied as-is. Sequential manual use is feasible; safe concurrent control is
not established. This evidence does not justify rebuilding capture or MCP tools.

Raw metadata and the temporary test client are in ignored
`.spike/mcp-viewer-results.log` and `.spike/test_mcp_viewer.py`. Screenshot bytes
returned by MCP were counted and discarded, not saved in those logs.

## Exclusive agent control extension

The local launchers now add cross-process ownership without changing the SideTap
clone. Start the viewer as above. Configure an MCP client to execute:

```sh
/path/to/phone-harness/.spike/sidetap-venv/bin/python /path/to/phone-harness/spikes/run_sidetap_mcp.py
```

Use MCP SDK **1.30.0** (`uv pip install --python .spike/sidetap-venv/bin/python
mcp==1.30.0`). The wrapper preserves the upstream tool schemas using this SDK's
tool manager. A future SDK or SideTap upgrade requires rerunning the tests.

The agent calls `acquire_control` before phone tools and `release_control` when
finished. All phone tools require ownership, including perception. The viewer
displays “Agent controlling”, disables human input, and rejects human input
requests with HTTP 409. Video and STOP stay available. The banner follows the
viewer status poll (up to about five seconds); server enforcement is immediate.

“Take control” revokes the agent's ownership. If a command is in flight, takeover
is rejected with a wait message; it is not silently queued. The agent must not
reacquire after takeover unless the user asks it to resume. A clean MCP shutdown
releases ownership. A crash leaves ownership set until explicit human takeover;
there is deliberately no timer that silently grants input during uncertain work.
STOP remains independent: takeover does not clear an engaged STOP switch.

Scope: cooperative local clients using **these two launchers** on macOS/Linux.
Direct WDA calls, the original upstream MCP command, and physical touches bypass
this lock. This is not remote authentication or a security boundary against other
local processes. It does not cancel a command already accepted by WDA, establish
the outcome of a timed-out command, or provide Windows locking. Inspect the phone
before taking over after a crash or timeout. Claude's configuration was not changed.

Verified: ownership/revocation and corrupt-state fail-closed tests; real
cross-process in-flight exclusion; actual MCP acquire/read/release; rejection of
all seven human input routes while owned; video while owned; takeover revoking
the old MCP session; and the viewer's visible locked state and takeover button.
Integration tests acquire/release ownership against the live viewer and should
only run when no user or agent is using it:

```sh
.spike/sidetap-venv/bin/python spikes/test_control_owner.py
.spike/sidetap-venv/bin/python spikes/test_control_integration.py
```

## First run

1. Attach the intended iPhone by USB, unlock it, and trust this Mac.
2. Confirm it is available with `xcrun devicectl list devices` and record the
   selected device identity privately. Enable Developer Mode if required.
3. Set up a pinned WDA build with a suitable signing team. Record build/version,
   iPhone model and OS, and setup steps. Keep WDA and MJPEG forwarding on loopback.
4. Run the read-only probe below against an already running WDA instance.
5. Inspect the UI, choose a harmless navigation target, and execute one deliberate
   tap. Do not retry a mutation with an uncertain outcome.
6. Display the MJPEG stream locally; then measure the added WebRTC pipeline cost.

```sh
python3 spikes/probe_wda.py --duration 10 --samples 10
```

If a WDA session already exists, include `--session-id ID` to measure screenshot
requests as well. The probe never creates a session, installs a runner, saves
screen contents, or issues input. It prints JSON timing metadata and coded errors.
It only connects to literal loopback addresses, with redirects and environment
proxies disabled. Its frame buffers and body sizes are bounded.

The MJPEG measurement reports received JPEG frame cadence, not distinct visual
updates or glass-to-glass latency. Screenshot duration includes transfer and
response parsing. Neither establishes input-to-visible-response latency.

## Evidence required

Record setup time, source-buildability and required licenses, screenshot p50/p95,
capture FPS and frame gaps, host CPU, UI inspection latency, and manual recovery
steps after cable removal, sleep, and signing expiry. Run a controlled visual-change
benchmark for end-to-end latency. Keep raw IDs and optional artifacts in ignored
`.spike/`; do not record passcodes, tokens, or personal screen contents by default.

Compare SideTap's reusable WDA client with Argent's physical-device backend only
after verifying the required dependency licenses. Disable vendor telemetry for
all evaluation processes (`DO_NOT_TRACK=1` and applicable project settings).

Sources:

- [WDA](https://github.com/appium/WebDriverAgent)
- [SideTap](https://github.com/ucsandman/SideTap)
- [Argent physical iOS](https://docs.swmansion.com/argent/docs/features/physical-ios-devices/)
- [Argent release history](https://github.com/software-mansion/argent/releases)
- [Argent licensing and telemetry](https://docs.swmansion.com/argent/docs/reference/telemetry/)

