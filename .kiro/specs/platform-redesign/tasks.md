# Implementation Plan: Platform Redesign

## Overview

The work follows the design board's five build steps. Step 1 builds the shell and tokens: a new `packages/ui` shared package, a Vite React Host renderer, and the window changes. Step 2 adds the Room screen and the phone mirror, along with the Room_Rules model and the `latestFrame` bridge call. Step 3 is the Setup stepper. Step 4 regroups Settings and restyles History. Step 5 reworks the friends' page, with chat and screenshots backed by new Room_Server routes. The plan ends with Smoke_Run screenshot capture and a side-by-side comparison against `~/Downloads/phone-design-1/img/`.

Language: TypeScript (React + shadcn + Tailwind for both renderers, Node for main/preload/server). Property tests use fast-check through vitest, with at least 100 runs each, tagged `Feature: platform-redesign, Property N: <text>`. Each property test lives in its own file next to the code it tests (e.g. `stores.property-2.test.ts`, `chat.property-9.test.ts`), so test sub-tasks in the same wave never write the same file.

Verification baseline: the npm CLI segfaults in this environment, so run every command through node directly:
- Tests: `node node_modules/vitest/vitest.mjs run`
- Typecheck: `node node_modules/typescript/bin/tsc --noEmit -p tsconfig.json`, then the same with `-p packages/viewer/tsconfig.json` (and the new renderer/ui tsconfigs once added)
- Lint: `node node_modules/eslint/bin/eslint.js packages test`
- Desktop build: `node packages/desktop/build.mjs`

Five test files fail in the sandbox with EPERM on `listen` or `spawnSync openssl`. Those five failures are the baseline and do not count as regressions (Req 19.4). Ignore `.spike/`.

## Tasks

- [ ] 1. Build step 1a: Create the shared UI package `packages/ui`
  - [ ] 1.1 Scaffold `@phone-harness/ui` and move the token layer and primitives into it
    - Create `packages/ui/package.json` (name `@phone-harness/ui`, `type: module`, source exports for `./theme.css`, `./components/ui/*`, `./lib/utils`), `packages/ui/tsconfig.json`
    - Move `packages/viewer/src/theme.css`, `packages/viewer/src/components/ui/*` (button, input, select, status-pill, row-menu and `row-menu.test.ts`) and `packages/viewer/src/lib/utils.ts` (+ `utils.test.ts`) into `packages/ui/src/`
    - Extend `theme.css` with the Design_Tokens: Rubik Variable `--font-sans` via `@font-face` (bundle `rubik.woff2` from `~/Downloads/phone-design-1` in `packages/ui/src/fonts/`), zinc neutrals, page-ground / raised-panel / sunken-fill surfaces for light and dark, `--brand: #32d15a` used only by live/done utility classes
    - Add shadcn primitives the redesign needs and that do not exist yet (switch, segmented control / toggle-group, tabs, tooltip, badge, card/panel, radio group), each free of app logic and of inline `style`
    - Add `packages/ui` to root `tsconfig.json` / vitest / eslint scopes so its tests and types run
    - _Requirements: 1.2, 2.1, 2.2, 2.3, 2.4_
  - [ ] 1.2 Repoint `packages/viewer` at `@phone-harness/ui`
    - Add the dependency to `packages/viewer/package.json`, update every import of `@/components/ui/*`, `@/lib/utils` and `theme.css` in `App.tsx`, `index.css`, `components/*`, and adjust `vite.config.ts` / `tsconfig.json` (aliases, Tailwind `@source` for `packages/ui/src`)
    - Confirm the viewer still builds and its existing tests pass
    - _Requirements: 1.2_
  - [ ]* 1.3 Extend `test/workspace.test.ts` for the new package
    - Assert `packages/ui` exists, both `packages/viewer` and `packages/desktop` depend on `@phone-harness/ui`, and `packages/ui` depends on neither renderer (acyclic)
    - _Requirements: 1.2_

- [ ] 2. Build step 1b: Vite React Host renderer and window changes
  - [ ] 2.1 Scaffold the Host renderer as a Vite React project
    - Add `packages/desktop/renderer/vite.config.ts` (plugin-react, `@tailwindcss/vite`, `@` alias, `build.outDir` → `packages/desktop/dist/renderer`, `assetsInlineLimit: 0`, `modulePreload: { polyfill: false }`, one JS and one CSS chunk), `renderer/tsconfig.json`, `renderer/src/main.tsx`, `renderer/src/App.tsx`, `renderer/src/index.css` importing `@phone-harness/ui/theme.css`
    - Rewrite `renderer/index.html` to keep the existing CSP `<meta>` verbatim, load `theme.js` as an external `<script src>` before the module script, and contain no inline script or `style`
    - Keep `renderer/theme.js` as the pre-paint theme script; add `renderer/src/lib/useTheme.ts` reading/writing the same `localStorage` key and toggling `dark` on `<html>`
    - Add a typed bridge wrapper `renderer/src/lib/bridge.ts` over `window.phoneHarness.invoke`/`onChanged` (and `latestFrame`, typed now, wired in task 5.2) plus a `useAppState()` hook mirroring how `app.js` reads `state()` and subscribes to changes
    - Keep `app.js` and `style.css` in place until task 12.1 ports its remaining behaviour
    - _Requirements: 1.1, 1.3, 1.4, 1.6, 2.5_
  - [ ] 2.2 Wire the renderer build and CSP guard into `packages/desktop/build.mjs`
    - Run the renderer Vite build (through node on the vite bin, as is done for the viewer) and copy the output next to `main.cjs`
    - After building, scan the emitted HTML/JS/CSS and fail the build on any inline `<script>` body, any `style=` attribute in HTML, or any React `style` prop usage in `renderer/src` (simple source grep); add an ESLint rule in `eslint.config.js` forbidding the JSX `style` prop and `dangerouslySetInnerHTML` in `packages/desktop/renderer/src` and `packages/viewer/src`
    - _Requirements: 1.3, 1.4, 1.5_
  - [ ] 2.3 Update the Electron window in `packages/desktop/src/main/main.ts`
    - Point `RENDERER_DIR`/`RENDERER_URL` at the built `renderer/index.html`
    - Set `titleBarStyle: "hiddenInset"` (with a `trafficLightPosition` that keeps controls over the Sidebar) and change `minWidth` from 900 to 760
    - _Requirements: 1.3, 3.6, 3.8_
  - [ ]* 2.4 Write a build-output CSP test
    - Vitest test that runs the guard function from `build.mjs` (export it) against sample good and bad HTML/JS strings and against the real `dist/renderer` output when present
    - _Requirements: 1.4, 1.5_

- [ ] 3. Build step 1c: Host shell (Sidebar, Status_Block, Toolbar, Icon_Rail)
  - [ ] 3.1 Implement the shell layout and navigation
    - `renderer/src/shell/AppShell.tsx`, `Sidebar.tsx` (brand, Room / History / Settings nav with current-page marking and a Live badge while a room is live, footer with Join a room and theme toggle), `Toolbar.tsx` (page title + actions slot, `drag-region` class with `-webkit-app-region: drag`, buttons/inputs `no-drag`), `IconRail.tsx` (60px, icons + status dots, label tooltips)
    - Page routing state in `App.tsx` mapping every current `app.js` view state (home, setup, room, history, join, settings, AI dialog) to the new pages so no state or action is lost; remove the bottom status bar, unlabelled header icons, Back buttons and logo-as-Home control
    - Breakpoint CSS in `renderer/src/index.css`: full Sidebar ≥1100px, Icon_Rail 980-1100px, content always fills the window width with no fixed-width centred column
    - _Requirements: 1.7, 3.1, 3.2, 3.3, 3.4, 3.5, 3.7, 3.9, 18.3, 18.6, 18.7_
  - [ ] 3.2 Implement the Status_Block
    - `renderer/src/shell/StatusBlock.tsx` plus a pure `statusOf(state)` helper in `renderer/src/shell/status.ts` returning `{ tone: "ok"|"waiting"|"off", word, target }` for Phone (phone name when ready), Sharing (provider name when ready) and AI ("Connect" when no AI_Account)
    - Clicking an entry navigates to the setup/settings page for that subsystem
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6_
  - [ ]* 3.3 Write unit tests for `statusOf`
    - Cover ok / waiting / off per subsystem, phone-name and provider-name words, "Connect" when AI is not configured, and navigation targets
    - _Requirements: 4.2, 4.3, 4.4, 4.5, 4.6_

- [ ] 4. Checkpoint - Shell and tokens
  - Ensure all tests pass, ask the user if questions arise. Run the node-based test, typecheck, lint and desktop build commands from the Overview; only the 5 sandbox EPERM files may fail.

- [ ] 5. Build step 2a: Room_Rules model and latest-frame bridge
  - [ ] 5.1 Add `screenshotPermission` and `chatMute` to Settings
    - In `packages/core/src/models.ts` add both fields to `Settings` and `DEFAULT_SETTINGS` (both `false`)
    - In `packages/desktop/src/app/stores.ts` add `bool(v, fallback)` coercion in `sanitizeSettings` for both fields; confirm turn length keeps the previous valid value outside 5000..600000 ms
    - Fix any type errors this causes in controller, room-server and test fixtures
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.7, 7.8_
  - [ ]* 5.2 Write property test for rule-flag sanitization
    - **Property 2: Rule-flag sanitization defaults**
    - **Validates: Requirements 7.2, 7.3, 7.4**
  - [ ]* 5.3 Write property test for turn-length range
    - **Property 3: Turn-length range**
    - **Validates: Requirements 7.7, 7.8**
  - [ ]* 5.4 Write property test for settings persistence round-trip
    - **Property 4: Settings persistence round-trip**
    - Use a temp-dir `SettingsStore` and `AppController.updateSettings`, then reload from disk
    - **Validates: Requirements 7.5**
  - [ ] 5.5 Implement `AppController.latestFrame()` and the bridge
    - In `packages/desktop/src/app/controller.ts` add the `LatestFrame` type and a `latestOf(source)` helper (subscribe briefly, keep the highest-`timestamp` frame, unsubscribe, resolve null when none arrives), and `latestFrame()` returning a `data:` URL + `capturedAt` or `{ dataUrl: null, capturedAt: null }` without throwing
    - In `main.ts` register `ipcMain.handle("ph:latestFrame")` guarded by the same `senderFrame.url === RENDERER_URL` check as `ph:invoke`; in `preload.ts` expose `latestFrame()`
    - _Requirements: 1.6, 6.1, 6.2, 6.3_
  - [ ]* 5.6 Write property test for latest-frame selection
    - **Property 1: Latest-frame selection**
    - Generate frame lists (including empty) from a fake `FrameSource`; assert max-timestamp selection and the null result with no throw
    - **Validates: Requirements 6.2, 6.3**
  - [ ] 5.7 Apply rule changes to a live room
    - In `AppController.updateSettings` notify the RoomServer of the current rules; in `packages/room-server/src/server.ts` broadcast a `rules` SSE state event carrying `screenshotPermission`, `chatMute`, `aiEnabled` and the other Room_Rules fields so Viewers update within 1 s
    - _Requirements: 7.5, 7.6_
  - [ ]* 5.8 Write unit tests for live rule application
    - Change rules while a fake room is live; assert the admission controller and the broadcast `rules` event reflect the change
    - _Requirements: 7.6_

- [ ] 6. Build step 2b: Room screen, phone mirror and Rules_Editor
  - [ ] 6.1 Implement rules presets as a pure module
    - `renderer/src/rules/presets.ts` with `RULES_PRESETS` (game-night, free-for-all, show-and-tell, values as in design), `applyPreset(name)` and `matchPreset(rules)` (deep-equal, allowed-actions compared as sets)
    - _Requirements: 9.1, 9.2, 9.3_
  - [ ]* 6.2 Write property test for preset application
    - **Property 5: Preset application**
    - **Validates: Requirements 9.2**
  - [ ]* 6.3 Write property test for preset-selection clearing
    - **Property 6: Preset-selection clearing**
    - **Validates: Requirements 9.3**
  - [ ] 6.4 Implement the shared `RulesEditor` component
    - `renderer/src/rules/RulesEditor.tsx`: preset cards, admission mode and proof visibility as segmented controls, allowed actions as chips, turn length as a number field in seconds with a validation message that keeps the last valid value, Screenshot_Permission / Chat_Mute / AI access as switches; Ask the AI shown unavailable with a Connect AI button when `state().ai.configured` is false
    - Every change calls `updateSettings` and recomputes `selectedPreset` via `matchPreset`
    - `renderer/src/rules/RulesSummary.tsx`: pills summarising the current rules
    - _Requirements: 7.5, 7.7, 7.8, 7.9, 9.1, 9.2, 9.3, 9.4_
  - [ ] 6.5 Implement `PhoneMirror`
    - `renderer/src/room/PhoneMirror.tsx` polling `latestFrame()` every 1000 ms while the room is live, rendering `<img src={dataUrl}>`, sized from window height with CSS classes only, a "waiting for the phone" state on null, and the phone name, frame age (warning style when older than 5 s) and control state underneath
    - Put the frame-age formatting and the 5 s warning threshold in a pure helper `renderer/src/room/frameAge.ts`
    - _Requirements: 5.5, 6.4, 6.5, 6.6, 6.7_
  - [ ]* 6.6 Write unit tests for `frameAge`
    - Ages below, at and above 5000 ms; null `capturedAt`
    - _Requirements: 6.7_
  - [ ] 6.7 Implement the Room_Screen
    - `renderer/src/pages/RoomPage.tsx`: Toolbar with title, Live pill, elapsed time, End room and STOP (existing behaviours, visible down to 760×600); left column PhoneMirror + one tool row (Take control, Look again, Reconnect); right column Invite friends (link with Copy/Open, viewer count, turn holder with remaining-time bar, provider with passed-check count, viewer list marking current and next), Room rules panel (summary + Edit rules → RulesEditor in place with "Changes apply right away" and Done), Activity panel (actor, action, result, duration, time since; All history opens History)
    - Breakpoint CSS: mirror column 380px ≥1240px, 300px with stacked tools at 980-1100px
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.6, 5.7, 5.8, 5.9, 5.10, 5.11, 10.1, 10.2, 10.3, 10.4, 18.1, 18.4_

- [ ] 7. Checkpoint - Room screen
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 8. Build step 3: Setup stepper
  - [ ] 8.1 Implement the Stepper and setup layout
    - `renderer/src/setup/Stepper.tsx` and `renderer/src/pages/SetupPage.tsx`: three steps with one-line status and done/current/upcoming marking (upcoming neutral, no "Not checked" warning pill), Step 1 sub-steps (Phone type, Apple signing, Connect and check; Apple signing skipped on Android), "Step N of 3" in the Toolbar, three columns (Stepper, task, Setup_Preview) ≥1240px, preview hidden 1100-1240px, Stepper as a horizontal row 760-980px
    - Put step/sub-step state derivation from `state().setup` in a pure helper `renderer/src/setup/steps.ts`
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.8, 18.1, 18.2, 18.5_
  - [ ]* 8.2 Write unit tests for setup step derivation
    - Done/current/upcoming for each setup state, Android skipping Apple signing
    - _Requirements: 8.2, 8.3, 8.8_
  - [ ] 8.3 Implement Step 1 content
    - Phone type cards (iPhone / Android with platform needs, sets `phonePlatform`), Apple signing radio list of teams (ID, expiry), Enter a Team ID option, prefilled runner bundle ID, signing help in the Setup_Preview; Connect and check list with the current check's how-to inline, existing automatic cadence, Check now; phone preview stating what setup is waiting for
    - Reuse the existing invoke methods and setup checks from `app.js` unchanged
    - _Requirements: 8.5, 8.6, 8.7, 8.9, 8.10, 8.13, 8.14_
  - [ ] 8.4 Implement Step 2 Go online
    - Saved ngrok tokens, paste-token field, sharing checks list with passed count and Check again, Setup_Preview map (friends' browsers → public HTTPS link → Mac ← cable → phone) built with CSS classes / inline SVG elements only
    - _Requirements: 8.11, 8.12, 8.14_
  - [ ] 8.5 Implement Step 3 Rules and start
    - Embed `RulesEditor`, show phone and sharing readiness and a Start room button that starts the room with the current rules; `renderer/src/setup/FriendsPreview.tsx` rendering what the Viewer_Page will offer from the current rules (re-render on change, well within 500 ms)
    - _Requirements: 9.1, 9.5, 9.6, 9.7, 9.8_

- [ ] 9. Build step 4: Settings and History
  - [ ] 9.1 Implement the Settings_Page
    - `renderer/src/pages/SettingsPage.tsx`: section nav (AI, Appearance, About; horizontal row 760-980px), label/description left + control right rows, "Changes save automatically" in the Toolbar, room-rules notice with no rule controls
    - Save-on-change through `updateSettings` with a per-setting inline error and restore of the last saved value from `state().settings` on failure (put the save/restore logic in `renderer/src/settings/useAutoSave.ts`)
    - Appearance: System/Light/Dark segmented control bound to `useTheme`
    - About: app version and the stated-limits text, updated so friends see the current screen only and may keep their own copies of it when Screenshot_Permission is on (update the shared limits string wherever it is defined, e.g. core/controller, so other surfaces match)
    - _Requirements: 2.5, 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 11.8, 14.8, 18.5_
  - [ ] 9.2 Implement the AI section
    - Claude subscription, ChatGPT subscription and API key rows with status and Connect / Add key / Disconnect running the existing flows from `app.js`; "Let friends ask the AI" switch; remove the plug-icon dialog and update help text to point at the Settings AI section
    - _Requirements: 12.1, 12.2, 12.3, 12.4, 12.5_
  - [ ]* 9.3 Write unit tests for `useAutoSave`
    - Successful save, failed save shows error and restores the last saved value
    - _Requirements: 11.4, 11.6_
  - [ ] 9.4 Restyle the History_View
    - `renderer/src/pages/HistoryPage.tsx` listing `proofHistory` records in token-styled panels with its own Toolbar, keeping every field and action of the current history view
    - _Requirements: 13.1, 13.2, 13.3_

- [ ] 10. Checkpoint - Host renderer pages
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 11. Build step 5a: Room_Server chat and shot-saved routes
  - [ ] 11.1 Add chat state and the `POST /r/<token>/chat` route
    - In `packages/room-server/src/server.ts`: `ChatEntry` type, `chat` ring buffer (cap 100) and `chatSeq` on `ActiveRoom`, `lastChatAt` on `ViewerConn`, `SUPPORTED_REACTIONS`
    - Route order: `authViewer` (401) → `settings().chatMute` (403 chat-muted) → 1 s per-viewer rate limit against the last accepted send (429) → validation (text trimmed 1..300, reaction in whitelist; 400) → build entry with the Viewer_Key's recorded name, push, broadcast `chat` SSE to all viewers and the Host feed
    - Reuse `readJson` for 413/415/400 body errors; never write chat to disk
    - _Requirements: 15.1, 15.2, 15.3, 15.4, 15.5, 15.6, 15.7, 15.10, 15.11_
  - [ ] 11.2 Add chat replay, room-end discard and `POST /r/<token>/shot-saved`
    - `events()` writes one `chat` event per stored entry after the initial `state` event; `endRoom`/`invalidateLink` clear `chat`
    - `/shot-saved`: authenticated, no image body accepted or stored, posts a `notice` entry "<name> saved a screenshot" and broadcasts it
    - Surface chat entries to the Host_Renderer through the controller's state/`onChanged` feed (the renderer CSP forbids `connect-src`)
    - _Requirements: 14.3, 14.5, 14.7, 15.6, 15.8, 15.9, 16.8_
  - [ ]* 11.3 Write property test for chat authorization
    - **Property 7: Chat authorization**
    - **Validates: Requirements 15.2**
  - [ ]* 11.4 Write property test for chat text validation
    - **Property 8: Chat text validation**
    - **Validates: Requirements 15.3**
  - [ ]* 11.5 Write property test for chat rate limit
    - **Property 9: Chat rate limit**
    - Drive time with the server's injectable clock
    - **Validates: Requirements 15.4**
  - [ ]* 11.6 Write property test for chat mute
    - **Property 10: Chat mute**
    - **Validates: Requirements 15.5**
  - [ ]* 11.7 Write property test for chat round-trip and replay
    - **Property 11: Chat round-trip and replay**
    - **Validates: Requirements 15.6, 15.8**
  - [ ]* 11.8 Write property test for the chat ring buffer
    - **Property 12: Chat ring buffer**
    - Also assert no file writes (spy on `fs` or check the temp data dir is unchanged)
    - **Validates: Requirements 15.7**
  - [ ]* 11.9 Write property test for sender-name attribution
    - **Property 13: Sender-name attribution**
    - **Validates: Requirements 15.10**
  - [ ]* 11.10 Write property test for the reaction whitelist
    - **Property 14: Reaction whitelist**
    - **Validates: Requirements 15.11**
  - [ ]* 11.11 Write example tests for shot-saved, room-end discard and route guarantees
    - `/shot-saved` posts the notice with the recorded name and stores no bytes; ending the room empties chat; no route serves past screenshots or frames (probe candidate paths for 404)
    - Keep these in a test file that does not call `listen`, or accept they fall under the sandbox baseline if they must
    - _Requirements: 14.3, 14.5, 14.7, 15.9_

- [ ] 12. Build step 5b: Friends' page with chat and screenshots
  - [ ] 12.1 Remove the legacy Host renderer files
    - Delete `packages/desktop/renderer/app.js` and `style.css` once every view state and action has a React equivalent (check against the task 3.1 mapping); update `build.mjs` copy steps
    - _Requirements: 1.1, 1.7_
  - [ ] 12.2 Add chat and shots to the viewer room client
    - `packages/viewer/src/room/types.ts`: `ChatEntry`, rules fields; `api.ts`: `sendChat(kind, text)`, `notifyShotSaved()` with typed error reasons; `useRoom.ts`: handle `chat` and `rules` events, keep a chat list and an unread count while the Chat tab is hidden
    - _Requirements: 14.5, 15.6, 16.5_
  - [ ] 12.3 Implement `ChatStream` and the composer
    - `packages/viewer/src/components/ChatStream.tsx`: pure `mergeStream(chat, actions)` in `packages/viewer/src/room/stream.ts` (stable time order), text as React children only, own messages aligned right, action entries "<name> <action> · <result>"
    - Reaction buttons 😂 👏 😱 🔥 above the input; disabled with "The host turned chat off" while `chatMute`; a rejected send keeps the typed text and shows the reason
    - Replace `Activity.tsx` usage with the chat stream
    - _Requirements: 16.1, 16.2, 16.3, 16.4, 16.6, 16.7, 17.12_
  - [ ]* 12.4 Write property test for plain-text chat rendering
    - **Property 15: Plain-text chat rendering**
    - Render with `react-dom/server` or jsdom; assert text content equals the input and no element children come from the text
    - **Validates: Requirements 16.1**
  - [ ]* 12.5 Write property test for time-ordered interleaving
    - **Property 16: Time-ordered interleaving**
    - **Validates: Requirements 16.2**
  - [ ] 12.6 Implement Viewer_Shots and the Shots tab
    - `packages/viewer/src/components/Shots.tsx` and a `useShots` hook: Save a screenshot button over the phone screen while `screenshotPermission` is on, capture the current frame into a `blob:` URL held in React state only, "Screenshot saved" notice with Save, shot list with capture time, per-shot save and Save all, the "stay in this browser until saved or you leave" text, `notifyShotSaved()` call; button and tab hidden when permission is off; no shot bytes sent
    - _Requirements: 14.1, 14.2, 14.3, 14.4, 14.5, 14.6_
  - [ ]* 12.7 Write unit tests for `useShots`
    - Capture adds a shot and calls `notifyShotSaved` without sending image data; permission off hides the feature
    - _Requirements: 14.2, 14.3, 14.6_
  - [ ] 12.8 Rework the Viewer_Page layout phone-first
    - `App.tsx` and components: join sheet (name, viewers present, rules summary, existing join route), top bar (phone name, Live pill, avatars), turn bar (holder, bar, countdown, "You're next", brand-green "Your turn"), bottom tab bar Controls/Chat/Shots under 900px with the phone taking remaining height, side-panel tabs at 900px+ with the type box under the phone, combined type / Ask the AI input with a mode toggle hidden when AI is off, 44×44 tap targets, 16px input font; keep tap, swipe, type, Ask the AI and Look again
    - _Requirements: 17.1, 17.2, 17.3, 17.4, 17.5, 17.6, 17.7, 17.8, 17.9, 17.10, 17.11, 17.13_
  - [ ] 12.9 Show Room_Chat on the Host Room_Screen
    - Add a chat stream panel to `RoomPage.tsx` fed by the controller's chat state from task 11.2, reusing the shared plain-text rendering
    - _Requirements: 16.8_

- [ ] 13. Checkpoint - Friends' page and chat
  - Ensure all tests pass, ask the user if questions arise.

- [ ] 14. Visual verification against the mockups
  - [ ] 14.1 Extend the Smoke_Run screenshot capture
    - In `main.ts`'s `SMOKE` branch, drive the app with sample data and capture into `PHONE_HARNESS_SMOKE_SHOTS`, naming each PNG after its Reference_Image: `live-1440.png` (dark), `live-1440-light.png`, `live-1000.png`, `live-rules.png`, `s1-device.png`, `s1-signing.png`, `s1-connect.png`, `s2-online.png`, `s3-start.png`, `s3-start-dark.png`, `s3-start-1000.png`, `settings-1440.png`, `settings-1000.png`, `setup-1440.png`, `setup-1000.png`
    - Capture Viewer_Page shots in an iPhone 13 viewport (390×844) for Controls (`v-small.png`), Chat, Shots and join states (`v-m-strip.png` composite or per-state files named with the `v-m-` prefix), and at a desktop viewport for `v-d-chat.png` and `v-d-shots.png`
    - _Requirements: 19.1, 19.2, 19.3_
  - [ ] 14.2 Add a screenshot-comparison script
    - `scripts/compare-shots.mjs` (run with node) that pairs each captured PNG with the same-named file in `~/Downloads/phone-design-1/img/`, reports missing pairs, and writes a side-by-side HTML report into the shots directory (external CSS file, no inline styles needed since it is a local report)
    - _Requirements: 19.3_
  - [ ] 14.3 Fix visual mismatches found in the comparison
    - Run the Smoke_Run and the comparison script, inspect each pair, and adjust tokens, spacing and layout classes until each screen matches its Reference_Image
    - _Requirements: 19.1, 19.2, 19.3_

- [ ] 15. Final checkpoint - Full verification
  - Ensure all tests pass, ask the user if questions arise. Run tests, both (or all) typechecks, lint and the desktop build via node as listed in the Overview. The only allowed failures are the 5 test files that hit sandbox EPERM on `listen` or `spawnSync openssl` (Req 19.4).

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP.
- Rules preset values marked "(assumption)" in the design should be confirmed with the user before task 6.1 is finalized.
- Each task references specific requirements for traceability; property tests reference design Properties 1-16.
- UI layout, theming and visual parity are verified by the Smoke_Run comparison (task 14), not unit tests.
- Room-server tests that need `listen` may fall under the sandbox EPERM baseline; prefer calling the router directly where the existing tests allow it.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "2.1"] },
    { "id": 2, "tasks": ["1.3", "2.2", "2.3"] },
    { "id": 3, "tasks": ["2.4", "3.1"] },
    { "id": 4, "tasks": ["3.2"] },
    { "id": 5, "tasks": ["3.3"] },
    { "id": 6, "tasks": ["4"] },
    { "id": 7, "tasks": ["5.1", "6.1"] },
    { "id": 8, "tasks": ["5.2", "5.3", "5.5", "6.2", "6.3"] },
    { "id": 9, "tasks": ["5.4", "5.6", "6.4", "6.5"] },
    { "id": 10, "tasks": ["5.7", "6.6"] },
    { "id": 11, "tasks": ["5.8", "6.7"] },
    { "id": 12, "tasks": ["7"] },
    { "id": 13, "tasks": ["8.1", "9.1"] },
    { "id": 14, "tasks": ["8.2", "8.3", "9.2", "9.3", "9.4"] },
    { "id": 15, "tasks": ["8.4"] },
    { "id": 16, "tasks": ["8.5"] },
    { "id": 17, "tasks": ["10"] },
    { "id": 18, "tasks": ["11.1", "12.1"] },
    { "id": 19, "tasks": ["11.2", "12.2"] },
    { "id": 20, "tasks": ["11.3", "11.4", "11.5", "11.6", "11.7", "11.8", "11.9", "11.10", "11.11", "12.3"] },
    { "id": 21, "tasks": ["12.4", "12.5", "12.6", "12.9"] },
    { "id": 22, "tasks": ["12.7"] },
    { "id": 23, "tasks": ["12.8"] },
    { "id": 24, "tasks": ["13"] },
    { "id": 25, "tasks": ["14.1", "14.2"] },
    { "id": 26, "tasks": ["14.3"] },
    { "id": 27, "tasks": ["15"] }
  ]
}
```
