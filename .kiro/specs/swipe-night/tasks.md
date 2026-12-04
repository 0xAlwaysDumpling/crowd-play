# Implementation Plan: Swipe night

## Overview

Swipe night adds a `roomTheme` rule field, a fourth Rules_Preset, theme-dependent reactions, a room-wide 2 s swipe gate, swipe metadata on the action `result` event, Swipe left/right buttons, swipe chat wording, a live Swipe_Overlay and a coral accent. Every theme branch is gated on `roomTheme`, so `roomTheme: "default"` keeps today's behaviour. The work runs bottom-up: core model, Room_Server, Host_Renderer, Viewer_Page, Smoke_Run, then final verification. Room vote (Requirement 11) is a separate optional task at the end, and no required task depends on it.

Language: TypeScript (existing monorepo). Tests use vitest and fast-check.

Baseline: `npm` segfaults in this environment, so run every command through `node` directly, for example `node node_modules/vitest/vitest.mjs run`. Up to 5 test files may fail in the sandbox with EPERM on `listen` or `spawnSync openssl` (same baseline as `platform-redesign` Requirement 19.4).

## Tasks

- [x] 1. Core model, sanitization and design token
  - [x] 1.1 Add `RoomTheme` and the swipe helpers to the core model
    - In `packages/core/src/models.ts`: add `RoomTheme = "default" | "swipe-night"`, `DEFAULT_ROOM_THEME`, `Settings.roomTheme`, and `roomTheme: "default"` in `DEFAULT_SETTINGS`
    - Add `SwipeDirection`, `swipeDirection(from, to)` (horizontal wins ties), `SWIPE_DURATION_MS = 300`, `SWIPE_INTERVAL_MS = 2000` and `swipePath(dir, size)` (left 75%→25%, right 25%→75%, y = 50%, absolute phone points, rounded)
    - Export the new names from `packages/core/src/index.ts`
    - _Requirements: 2.1, 5.2, 5.3, 6.2, 9.3_

  - [x] 1.2 Extend the coordinator `result` event with the action parameters
    - In `packages/core/src/coordinator.ts`: add `params: ActionParameters` to the `CoordinatorEvent` `result` variant and set it in `complete()` from the request in scope
    - Keep existing consumers compiling (`packages/desktop/src/app/controller.ts`, `packages/desktop/src/main/smoke/sampleRoom.ts`)
    - _Requirements: 6.1, 7.1_

  - [x] 1.3 Add the coral design token
    - In `packages/ui/src/theme.css`: add `--coral: #e8505b;` to both `:root` and `.dark`, plus a coral utility the theme-gated elements can use. Leave `--brand` unchanged
    - This token is placed here rather than in the Viewer section because the Host FriendsPreview (4.4) and PhoneMirror overlay (4.5) also use it
    - _Requirements: 8.1, 8.3_

  - [x] 1.4 Sanitize the stored `roomTheme`
    - In `packages/desktop/src/app/stores.ts` `sanitizeSettings`: `roomTheme: r.roomTheme === "swipe-night" ? "swipe-night" : "default"`
    - _Requirements: 2.1, 2.2_

  - [x]* 1.5 Write property test for swipe direction derivation
    - New file `packages/core/src/swipe-night.property-3.test.ts`, fast-check, at least 100 runs
    - **Property 3: Swipe direction derivation**
    - **Validates: Requirements 6.2**

  - [x]* 1.6 Write unit tests for `swipePath` and the coordinator `params`
    - New file `packages/core/src/swipe-night.test.ts`: left/right endpoints for a sample screen size, 300 ms duration
    - Extend `packages/core/src/coordinator.test.ts`: a completed swipe emits `result` with the request's `params`
    - _Requirements: 5.2, 5.3, 6.1, 12.1_

  - [x]* 1.7 Write property test for room theme sanitization fallback
    - New file `packages/desktop/src/app/stores.swipe-night.property-1.test.ts`, fast-check, at least 100 runs
    - **Property 1: Room theme sanitization fallback**
    - **Validates: Requirements 2.1, 2.2**

- [x] 2. Room_Server: rules, reactions, swipe gate and swipe metadata
  - [x] 2.1 Carry `roomTheme` in the room rules
    - In `packages/room-server/src/server.ts`: add `roomTheme` to `RoomRules`, append `"roomTheme"` to `ROOM_RULE_KEYS`, copy it in `rulesOf`. `/lobby` and the `rules` SSE event then include it, and `updateSettings` re-broadcasts on change
    - Update `packages/desktop/src/app/controller.ts` if it keeps its own copy of the rule keys
    - _Requirements: 2.4, 2.5, 2.6, 2.8_

  - [x] 2.2 Make the reaction whitelist theme-dependent
    - In `server.ts`: add `DEFAULT_REACTIONS`, `SWIPE_NIGHT_REACTIONS`, `normalizeReaction` (❤ and ❤️ store as ❤️) and `reactionAllowed(theme, glyph)`; keep `SUPPORTED_REACTIONS` as an alias of `DEFAULT_REACTIONS`
    - `chat()` checks `reactionAllowed(settings().roomTheme, text)` at request time, stores the normalised glyph, and returns the existing 400 invalid-message error otherwise
    - _Requirements: 3.1, 3.2, 3.3, 3.6, 2.8_

  - [x] 2.3 Add the room-wide swipe gate
    - In `server.ts`: add `lastSwipeAt: number | null` to `ActiveRoom` and a pure `swipeGate(lastSwipeAt, now)` using `SWIPE_INTERVAL_MS` from core
    - In `action()`, after `allowAction` and param parsing, only when `roomTheme === "swipe-night"` and `params.kind === "swipe"`: return `200 { status: "rejected", stage: "rate", reason }` without calling the coordinator, otherwise set `lastSwipeAt`. Rejected swipes never move the window
    - Leave the Viewer_Key, admission, turn and allowed-action checks unchanged
    - _Requirements: 5.4, 9.3_

  - [x] 2.4 Add swipe metadata to the `result` event
    - In `handleCoordinatorEvent` in `server.ts`: for `result` events whose `params.kind === "swipe"`, add `name`, `swipe.direction` (from `swipeDirection`) and `swipe.path` normalised to 0..1 of `screenSize` (omit `path` when `screenSize` is unknown)
    - Non-swipe results are unchanged
    - _Requirements: 6.1, 6.2, 7.1_

  - [x]* 2.5 Write property test for the theme-dependent reaction whitelist
    - New file `packages/room-server/src/swipe-night.property-2.test.ts`, fast-check, at least 100 runs
    - **Property 2: Theme-dependent reaction whitelist**
    - **Validates: Requirements 3.1, 3.2, 3.3, 3.6**

  - [x]* 2.6 Write property test for the room-wide swipe interval
    - New file `packages/room-server/src/swipe-night.property-5.test.ts`, fast-check, at least 100 runs
    - **Property 5: Room-wide swipe interval**
    - **Validates: Requirements 9.3, 9.4**

  - [x]* 2.7 Write Room_Server integration tests for swipe night
    - New file `packages/room-server/src/swipe-night.test.ts`: `roomTheme` in `/lobby` and the connect-time `rules` event; changing it re-broadcasts within 1 s; a second swipe within 2 s is rejected with `stage: "rate"` and the coordinator performs no swipe; default theme has no gate; the swipe `result` event carries `name`, `direction` and `path`
    - _Requirements: 2.5, 2.6, 5.4, 6.1, 9.3, 12.1_

- [x] 3. Checkpoint - Ensure all tests pass
  - Run `node node_modules/vitest/vitest.mjs run` and the typecheck. Ensure all tests pass (up to 5 sandbox EPERM failures allowed), ask the user if questions arise.

- [x] 4. Host_Renderer: preset, theme control, warning, preview, overlay and chat rows
  - [x] 4.1 Add the Swipe night preset and match on `roomTheme`
    - In `packages/desktop/renderer/src/rules/presets.ts`: add `"swipe-night"` to `RulesPresetName` and `RULES_PRESET_NAMES`, `roomTheme` to the `RoomRules` pick and `pickRules`, `roomTheme: "default"` to the three existing presets, the new preset values, and the `roomTheme` comparison in `rulesEqual`
    - In `packages/desktop/renderer/src/rules/rulesEdit.ts`: add "Swipe night" to `PRESET_LABELS`
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6_

  - [x] 4.2 Add the Room theme control and the safety warning to RulesEditor
    - In `packages/desktop/renderer/src/rules/RulesEditor.tsx`: a `SegmentedControl` (Standard / Swipe night) bound to `rules.roomTheme` calling `update({ roomTheme })`
    - Show "Dating apps watch for fast, automated swiping. Turns under 15 s could get the account flagged." while `roomTheme === "swipe-night"` and `turnDurationMs < 15_000`
    - _Requirements: 2.3, 2.4, 9.1_

  - [x] 4.3 Show the swipe-night theme in FriendsPreview
    - In `packages/desktop/renderer/src/setup/FriendsPreview.tsx` and `packages/desktop/renderer/src/setup/start/startSetup.ts`: while the theme is swipe-night, preview the coral Swipe_Controls and the ❤️ 🚩 😂 🙈 reaction set
    - While the rules match the swipe-night preset, show "Swipe only, 20-second turns and screenshots off keep profiles on the phone and swipes at human speed."
    - Use "dating app" or "kindling" in any copy
    - _Requirements: 2.9, 9.2, 10.1_

  - [x] 4.4 Feed swipe results to the Room_Screen and draw the PhoneMirror overlay
    - Pass the swipe `result` metadata (`name`, `direction`, `path`) through the Host state feed (`packages/desktop/src/app/controller.ts` and `packages/desktop/renderer/src/room/roomView.ts`)
    - In `packages/desktop/renderer/src/room/PhoneMirror.tsx`: draw the dashed arrow with arrowhead and plain-text name label for the latest swipe, replace it on a newer swipe, clear it after 3 s. Use stylesheet classes and CSSOM-set custom properties only, zero inline `style` attributes
    - _Requirements: 7.2, 7.3, 7.4, 7.6_

  - [x] 4.5 Render swipe chat rows on the Room_Screen
    - In `packages/desktop/renderer/src/room/chatRows.ts`: under swipe night, swipe result rows read "<name> swiped <direction> · <result>" with a green dot for right and a coral dot for left, in time order with messages
    - _Requirements: 6.3, 6.4, 6.5, 6.6_

  - [x]* 4.6 Write property test for preset round-trip and theme discrimination
    - New file `packages/desktop/renderer/src/rules/presets.swipe-night.property-4.test.ts`, fast-check, at least 100 runs
    - **Property 4: Swipe night preset round-trips and discriminates on theme**
    - **Validates: Requirements 1.4, 1.5, 1.6, 2.9**

  - [x]* 4.7 Write unit tests for preset values
    - Extend `packages/desktop/renderer/src/rules/presets.test.ts`: exact Swipe night values; the three existing presets have `roomTheme: "default"` and unchanged other values
    - _Requirements: 1.2, 1.3, 12.1_

  - [x]* 4.8 Write unit tests for RulesEditor and FriendsPreview
    - Extend `packages/desktop/renderer/src/rules/RulesEditor.test.ts`: theme control persists `roomTheme`; warning shows only under swipe night below 15 s; Friends_Preview note shows under the preset
    - _Requirements: 2.3, 2.4, 9.1, 9.2_

  - [x]* 4.9 Write unit tests for the Host overlay and chat rows
    - Extend `packages/desktop/renderer/src/room/chatRows.test.ts` with swipe wording and dot colours
    - New file `packages/desktop/renderer/src/room/PhoneMirror.swipe-night.test.ts`: overlay draws, clears after 3 s with fake timers, is replaced by a newer swipe, and renders zero `style` attributes
    - _Requirements: 6.3, 6.4, 6.6, 7.2, 7.3, 7.4, 7.6_

- [x] 5. Checkpoint - Ensure all tests pass
  - Run tests and typecheck through `node`. Ensure all tests pass (up to 5 sandbox EPERM failures allowed), ask the user if questions arise.

- [x] 6. Viewer_Page: theme, reactions, join copy, swipe controls, chat wording and overlay
  - [x] 6.1 Add theme types and reaction sets to the viewer
    - In `packages/viewer/src/room/types.ts`: `roomTheme` on `RoomRules`, `DEFAULT_REACTIONS`, `SWIPE_NIGHT_REACTIONS`, `reactionsFor(theme)`, `normalizeTheme(v)` (anything but `"swipe-night"` gives `"default"`), and optional `swipe?: { direction; path? }` on the `ActivityItem` result variant
    - _Requirements: 2.7, 3.4, 6.1_

  - [x] 6.2 Expose theme and swipe pacing from `useRoom`
    - In `packages/viewer/src/room/useRoom.ts`: `theme = normalizeTheme(rules?.roomTheme)`, track `lastSwipeAt` from swipe `result` events, expose `swipeReady(now)` using `SWIPE_INTERVAL_MS`, and thread `swipe` metadata into the pushed `ActivityItem`
    - _Requirements: 2.7, 3.5, 9.4_

  - [x] 6.3 Theme-aware join copy and rule pills
    - In `packages/viewer/src/room/layout.ts` and `packages/viewer/src/components/JoinSheet.tsx`: title "Join <PHONE_NAME>'s swipe night"; prompt for 0, 1 and N Viewers as in Requirement 4; `rulesSummary` adds "Swipe only" when allowed actions are exactly `["swipe"]` and keeps "Take turns · <s> s" and "Screenshots off"
    - Default theme copy unchanged
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6_

  - [x] 6.4 Swipe chat wording and dot colours
    - In `packages/viewer/src/room/stream.ts`: theme-aware `actionLine` that renders "<name> swiped <direction> · <result>" for swipe results under swipe night
    - In `packages/viewer/src/components/ChatStream.tsx` and `packages/ui/src/components/ui/chat-stream.tsx`: optional `dot?: "ok" | "coral"` on event items, green for right and coral for left, interleaved in time order by `mergeStream`
    - _Requirements: 6.3, 6.4, 6.5_

  - [x] 6.5 Theme-driven reactions and placeholder in ChatComposer
    - In `packages/viewer/src/components/ChatComposer.tsx`: reaction buttons from `reactionsFor(theme)`, swapping on the next `rules` event; placeholder "Message the room" under swipe night
    - _Requirements: 3.4, 3.5, 8.5_

  - [x] 6.6 Build the Swipe left and Swipe right controls
    - New `packages/viewer/src/components/SwipeControls.tsx`: "✕ Swipe left" coral outline and "♥ Swipe right" filled coral, each at least 44×44 px; press sends `swipePath(dir, screenSize)` through `act()`; disabled when not the turn holder in turn mode, while a swipe is awaiting its result, while `!swipeReady`, or when `screenSize` is unknown; shows the rejection reason next to the buttons
    - In `packages/viewer/src/components/ControlsPanel.tsx`: render SwipeControls in place of the type box when the theme is swipe-night and swipe is allowed
    - In `packages/viewer/src/App.tsx`: under 900 px keep the controls in the Controls tab, at 900 px and wider place them under the phone screen, and show the hint "Drag left or right on the card to swipe." under the phone screen under swipe night
    - Keep the existing drag-to-swipe gesture; add no Device_Adapter capability
    - _Requirements: 5.1, 5.2, 5.3, 5.5, 5.6, 5.7, 5.8, 5.9, 5.10, 5.11, 5.12, 9.4, 9.5_

  - [x] 6.7 Coral accents on tabs and title
    - In `packages/viewer/src/components/ViewerTabs.tsx` and `packages/viewer/src/components/TopBar.tsx`: coral selected chat tab indicator and room title accent only under swipe night. "Your turn" stays brand green in `TurnBar.tsx` under both themes; zero coral under the default theme
    - _Requirements: 8.2, 8.3, 8.4_

  - [x] 6.8 Build and wire the live Swipe_Overlay
    - New `packages/viewer/src/components/SwipeOverlay.tsx`: dashed SVG arrow in `viewBox="0 0 1 1"` along the fractional path with an arrowhead and a plain-text name label; replaced by a newer swipe; cleared after 3 s
    - In `packages/viewer/src/components/PhoneScreen.tsx`: render the overlay over the screen, positioned like `GestureMarker` so it respects the viewer CSP
    - _Requirements: 7.1, 7.3, 7.4, 7.5_

  - [x]* 6.9 Write property test for swipe chat wording
    - New file `packages/viewer/src/room/stream.swipe-night.property-6.test.ts`, fast-check, at least 100 runs
    - **Property 6: Swipe chat wording**
    - **Validates: Requirements 6.3**

  - [x]* 6.10 Write unit tests for join copy and theme fallback
    - Extend `packages/viewer/src/room/layout.test.ts`: title, the 0 / 1 / N prompt branches, pills "Take turns · 20 s", "Swipe only", "Screenshots off"; `normalizeTheme` fallback
    - _Requirements: 2.7, 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 12.1_

  - [x]* 6.11 Write unit tests for swipe controls, reactions, overlay and coral gating
    - New file `packages/viewer/src/components/swipe-night.test.tsx`: button paths and 300 ms duration; disabled states (not turn holder, busy, within 2 s, unknown size); rejection reason shown; reaction buttons swap after a `rules` event; placeholder; overlay draws, clears after 3 s with fake timers, is replaced by a newer swipe, and shows the name as text; default theme renders zero coral classes
    - _Requirements: 3.4, 3.5, 5.2, 5.3, 5.5, 5.6, 7.1, 7.3, 7.4, 7.5, 8.4, 8.5, 9.4, 9.5, 12.1_

  - [x]* 6.12 Write the no-real-app-names content test
    - New file `test/swipe-night-names.test.ts`: scan the files added by this feature and the Smoke_Run sample data for a list of real dating app names and assert zero matches
    - _Requirements: 10.1, 10.2_

- [x] 7. Checkpoint - Ensure all tests pass
  - Run tests, typecheck and lint through `node`. Ensure all tests pass (up to 5 sandbox EPERM failures allowed), ask the user if questions arise.

- [x] 8. Smoke_Run screenshots for swipe night
  - [x] 8.1 Add swipe-night sample data to the smoke harness
    - In `packages/desktop/src/main/smoke/sampleRoom.ts`, `sampleHost.ts` and `plan.ts`: a swipe-night room using the Swipe_Night_Preset, the made-up app "kindling", sample swipe results with names and directions, and sample reactions from the swipe-night set
    - _Requirements: 10.1, 12.2_

  - [x] 8.2 Capture the swipe-night viewer screenshots
    - In `packages/desktop/src/main/smoke/shots.ts`: capture `d-m-controls.png` (iPhone 13, Viewer's turn), `d-m-chat.png` (iPhone 13, another Viewer holds the turn), `d-m-join.png` (iPhone 13, Join_Sheet open) and `d-d-chat.png` (1280×800), following the existing `v-*` capture pattern
    - The names match `~/Downloads/tinder-crm/img/`, so `node scripts/compare-shots.mjs <shots-dir> ~/Downloads/tinder-crm/img` can pair them
    - _Requirements: 12.2_

  - [x]* 8.3 Update the smoke plan tests
    - Extend `packages/desktop/src/main/smoke/smoke.test.ts`: the plan lists the four swipe-night shots with the right viewports
    - _Requirements: 12.2_

- [x] 9. Final verification - Ensure all tests pass
  - Run through `node`: tests (`node node_modules/vitest/vitest.mjs run`), typecheck, lint and build. Up to 5 test files may fail in the sandbox with EPERM on `listen` or `spawnSync openssl`
  - Run the Smoke_Run and `node scripts/compare-shots.mjs <shots-dir> ~/Downloads/tinder-crm/img`, and fix visual gaps that the comparison reports
  - Ensure all tests pass, ask the user if questions arise.
  - _Requirements: 12.1, 12.2, 12.3_

- [ ] 10. Room vote (optional, later phase)
  - [ ]* 10.1 Add the `roomVote` rule flag and Rules_Editor switch
    - `roomVote: boolean` (default `false`) in `packages/core/src/models.ts`, sanitized in `stores.ts`, carried in `RoomRules`/`ROOM_RULE_KEYS`; "Room vote" switch in `RulesEditor.tsx` shown only under swipe night
    - _Requirements: 11.1_

  - [ ]* 10.2 Implement Room_Vote rounds on the Room_Server
    - In `server.ts`: 20 s rounds, one latest ✕/♥ vote per Viewer_Key, a pure tally (♥ > ✕ → right, ✕ > ♥ → left, tie or zero → "Tie, no swipe"), vote swipe through `swipePath` and the Swipe_Interval gate, chat entry "Room swiped <direction> · <♥>–<✕>", overlay label "Room"
    - _Requirements: 11.3, 11.4, 11.5, 11.6, 11.7_

  - [ ]* 10.3 Show Room vote in the viewer Turn_Bar
    - In `packages/viewer/src/components/TurnBar.tsx` and `useRoom.ts`: "Room vote", countdown, live ✕ and ♥ counts, vote buttons
    - _Requirements: 11.2_

  - [ ]* 10.4 Write property test for the Room vote tally
    - New file `packages/room-server/src/swipe-night.room-vote.property.test.ts`: for any multiset of per-viewer votes, the outcome is right iff ♥ > ✕, left iff ✕ > ♥, no swipe iff equal
    - _Requirements: 11.4, 11.5_

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP. All of Task 10 (Room vote) is optional and sits after the final verification, so no required task depends on it.
- The coral token (1.3) moved ahead of the Host section because the Host FriendsPreview and PhoneMirror use it before the Viewer section.
- New property test files use a `swipe-night` prefix so they do not collide with the existing `*.property-N.test.ts` numbers (for example `presets.property-5.test.ts`).
- Commands run through `node` because `npm` segfaults here; up to 5 sandbox EPERM test failures are the accepted baseline.
- Copy, fixtures and sample data use "dating app" or "kindling" only.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "1.3"] },
    { "id": 1, "tasks": ["1.4", "1.5", "1.6"] },
    { "id": 2, "tasks": ["1.7", "2.1"] },
    { "id": 3, "tasks": ["2.2"] },
    { "id": 4, "tasks": ["2.3"] },
    { "id": 5, "tasks": ["2.4"] },
    { "id": 6, "tasks": ["2.5", "2.6", "2.7"] },
    { "id": 7, "tasks": ["3"] },
    { "id": 8, "tasks": ["4.1"] },
    { "id": 9, "tasks": ["4.2", "4.3", "4.4", "4.6", "4.7"] },
    { "id": 10, "tasks": ["4.5", "4.8"] },
    { "id": 11, "tasks": ["4.9"] },
    { "id": 12, "tasks": ["5"] },
    { "id": 13, "tasks": ["6.1"] },
    { "id": 14, "tasks": ["6.2", "6.3", "6.4"] },
    { "id": 15, "tasks": ["6.5", "6.6", "6.7"] },
    { "id": 16, "tasks": ["6.8", "6.9", "6.10"] },
    { "id": 17, "tasks": ["6.11", "6.12"] },
    { "id": 18, "tasks": ["7"] },
    { "id": 19, "tasks": ["8.1"] },
    { "id": 20, "tasks": ["8.2"] },
    { "id": 21, "tasks": ["8.3"] },
    { "id": 22, "tasks": ["9"] },
    { "id": 23, "tasks": ["10.1"] },
    { "id": 24, "tasks": ["10.2"] },
    { "id": 25, "tasks": ["10.3", "10.4"] }
  ]
}
```
