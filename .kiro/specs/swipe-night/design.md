# Design Document

## Overview

Swipe night is a **room theme** layered on top of the `platform-redesign` room. It adds one
rule field (`roomTheme`), a fourth `Rules_Preset`, a theme-dependent reaction whitelist, two
canned swipe actions with their chat/overlay presentation, a room-wide swipe pacing gate, and a
coral visual skin. Nothing new is added to the `Device_Adapter`: a "swipe left/right" is an
ordinary `swipe` action with a fixed path.

The guiding constraint is that **`roomTheme: "default"` reproduces today's behaviour exactly**.
Every theme-dependent branch is gated on the live `roomTheme` read from `settings()` at request
time (server) or from the latest `rules` event (client), so the default path is untouched.

The design follows the existing code boundaries:

- **`packages/core`** — the `Settings` model (`roomTheme` field) and pure swipe/direction helpers.
- **`packages/desktop/src/app`** — `sanitizeSettings` fallback, `ROOM_RULE_KEYS`/`rulesOf`
  including `roomTheme`, `updateSettings` already re-broadcasts rules.
- **`packages/room-server`** — theme-aware reaction whitelist, swipe-interval gate, swipe metadata
  on the `result` event, `roomTheme` in `/lobby` and the `rules` event.
- **`packages/desktop/renderer`** — fourth preset + `matchPreset` on `roomTheme`, a Room-theme
  segmented control, safety nudge, Friends_Preview note, and the Host Phone_Mirror overlay.
- **`packages/viewer`** — theme-driven reaction set, swipe controls, join copy, chat wording,
  live overlay, client-side swipe-interval disable.
- **`packages/ui`** — the `--coral` design token and a `chat-stream` dot colour for swipes.

### Resolved open items (user asleep, no clarifying questions)

These were flagged "unverified" in the requirements; verified against the code and resolved here.

1. **Swipe coordinate units.** `ActionParameters.swipe` carries `from`/`to` as absolute phone
   **points** (`packages/core/src/models.ts`), validated by `validateParams` to `0..10000`
   (`packages/core/src/policy.ts`), and the server `pt()` parser only shape-checks them
   (`server.ts`). `PhoneScreen` maps a drag to points via `Math.round(frac * screenSize.width)`.
   **Decision:** the viewer computes the swipe-left/right path from the current `state.screenSize`:
   `from.x = round(fx * width)`, `to.x = round(tx * width)`, `y = round(0.5 * height)`. If
   `screenSize` is unknown the buttons stay disabled (same guard `canAct` already uses the
   fingerprint/turn gate). This reuses the exact unit convention the drag gesture already uses, so
   the server and `Device_Adapter` need no change.

2. **Drag gesture stays.** `PhoneScreen`'s pointer swipe already emits a `swipe` action; it works
   unchanged under swipe night (Req 5.8). The buttons are an alternative, not a replacement of the
   gesture.

3. **Host name availability.** The Viewer_Page never receives the phone's name: `layout.ts`
   defines `PHONE_NAME = "Shared phone"` precisely because "The Room server does not know the
   phone's name". The `/lobby` and `rules` payloads carry no host/phone name.
   **Decision:** the Join_Sheet uses the phone name placeholder for the possessive title — i.e.
   "Join the swipe night" is rendered as **"Join Shared phone's swipe night"** via `PHONE_NAME`
   (Req 4.1, 4.6 fallback). No new field is added to `/lobby`. (If a future change gives the viewer
   a host name, it drops into the same slot.)

4. **Room-wide 2 s swipe interval.** Enforced **server-side** in `RoomServer.action`, before
   handing the request to the coordinator, as a room-level gate (not per-viewer; the existing
   per-viewer `allowAction` rate check stays). A dedicated pure helper `swipeGate` holds the last
   accepted-swipe timestamp on the `ActiveRoom`. Rejection uses a distinct, machine-readable
   outcome: HTTP `200` with body `{ status: "rejected", stage: "rate", reason: "<message>" }`
   (matching the existing `viewerOutcome` rejected shape so the client's `act()` already surfaces
   `out.reason`). The gate runs only while `roomTheme === "swipe-night"` and only for `swipe`
   actions. **No phone swipe is performed on rejection** (the request never reaches the coordinator).
   The client learns the pacing two ways: (a) it receives the `rejected` reason and shows it next to
   the controls (Req 9.5); (b) it tracks the `at` of the last swipe `result` event and disables the
   buttons until `now - lastSwipeAt >= 2000` (Req 9.4). The 2 s client timer is advisory; the server
   gate is authoritative.

## Architecture

```
Host (Desktop_App)                         Viewer_Page (browser)
───────────────────────                    ─────────────────────────
RulesEditor ──roomTheme──┐                 useRoom: rules.roomTheme
  presets.ts (4th preset)│                   ├─ ControlsPanel → SwipeControls (theme)
  matchPreset(roomTheme) │                   ├─ ChatComposer → reaction set (theme)
                         ▼                   ├─ JoinSheet copy (theme)
SettingsStore.sanitize ──roomTheme fallback  ├─ ChatStream → swipe wording + dot
updateSettings ──ROOM_RULE_KEYS──► notifyRulesChanged
                         │                   └─ SwipeOverlay (3 s, from result event)
                         ▼
RoomServer
  rulesOf(settings).roomTheme ──► /lobby, `rules` SSE event
  /chat: reactionWhitelist(theme)
  /action: swipeGate(room, now) [theme+swipe only] ─► reject stage "rate"
  result event: { ...proof, name, mine, swipe?: {direction, path} }
                         │
Host Room_Screen (PhoneMirror) ◄── result event ─► SwipeOverlay on mirror
```

Data flow for a swipe:

1. Viewer presses "♥ Swipe right" → `act({ kind:"swipe", from, to, durationMs:300 })` with
   coordinates derived from `screenSize`.
2. `RoomServer.action` runs `allowAction` (per-viewer), then — if theme is swipe-night and the
   action is a swipe — `swipeGate`. If blocked, returns `{ status:"rejected", stage:"rate", ... }`.
3. Otherwise the coordinator runs policy/admission/turn checks and performs the swipe; on success it
   emits a `result` event. `handleCoordinatorEvent` enriches it with the actor `name`, the derived
   `direction`, and the normalized `path`, then broadcasts to every viewer and the Host.
4. Viewer and Host draw the `SwipeOverlay` for 3 s and append the chat line.

## Components and Interfaces

### Core model — `packages/core/src/models.ts`

```ts
export type RoomTheme = "default" | "swipe-night";
export const DEFAULT_ROOM_THEME: RoomTheme = "default";

export interface Settings {
  // ...existing fields...
  readonly roomTheme: RoomTheme; // NEW
}

export const DEFAULT_SETTINGS: Settings = {
  // ...existing...
  roomTheme: "default",
};
```

New pure helpers (core, so both server and clients can import the same logic):

```ts
// Swipe direction derivation (Req 6.2). Horizontal wins ties.
export type SwipeDirection = "left" | "right" | "up" | "down";
export function swipeDirection(from: Point, to: Point): SwipeDirection {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? "right" : "left";
  return dy >= 0 ? "down" : "up";
}

// Canned swipe paths for the buttons (Req 5.2, 5.3). Units: absolute phone points.
export const SWIPE_DURATION_MS = 300;
export function swipePath(dir: "left" | "right", size: { width: number; height: number }) {
  const y = Math.round(size.height * 0.5);
  const [fx, tx] = dir === "left" ? [0.75, 0.25] : [0.25, 0.75];
  return {
    kind: "swipe" as const,
    from: { x: Math.round(size.width * fx), y },
    to: { x: Math.round(size.width * tx), y },
    durationMs: SWIPE_DURATION_MS,
  };
}
```

### Settings sanitization — `packages/desktop/src/app/stores.ts`

Add `roomTheme` to `sanitizeSettings` using the existing pattern: valid only when exactly
`"swipe-night"`, otherwise `"default"` (Req 2.1, 2.2).

```ts
roomTheme: r.roomTheme === "swipe-night" ? "swipe-night" : "default",
```

`DEFAULT_DESKTOP_SETTINGS` inherits `roomTheme: "default"` from `DEFAULT_SETTINGS`.

### Rules plumbing — `packages/room-server/src/server.ts`

- `RoomRules` gains `roomTheme: Settings["roomTheme"]`.
- `ROOM_RULE_KEYS` appends `"roomTheme"` (so `updateSettings` re-broadcasts when it changes — Req 2.5).
- `rulesOf(s)` copies `roomTheme`.
- `/lobby` and the `rules` SSE event already send `rulesOf(settings())`, so `roomTheme` flows for
  free (Req 2.6).

The reaction whitelist becomes theme-dependent (Req 3.1–3.3, 3.6):

```ts
export const DEFAULT_REACTIONS = ["😂", "👏", "😱", "🔥"] as const;
export const SWIPE_NIGHT_REACTIONS = ["❤️", "🚩", "😂", "🙈"] as const;

// ❤ (U+2764) and ❤️ (U+2764 U+FE0F) both normalize to "❤️" (Req 3.6).
export function normalizeReaction(glyph: string): string {
  return glyph === "❤" ? "❤️" : glyph;
}
export function reactionAllowed(theme: RoomTheme, glyph: string): boolean {
  const set = theme === "swipe-night" ? SWIPE_NIGHT_REACTIONS : DEFAULT_REACTIONS;
  return (set as readonly string[]).includes(normalizeReaction(glyph));
}
```

`chat()` uses `reactionAllowed(this.o.settings().roomTheme, text)` and stores
`normalizeReaction(text)`. `SUPPORTED_REACTIONS` is kept as an alias of `DEFAULT_REACTIONS` for
back-compat.

Room-wide swipe interval (Req 9.3). `ActiveRoom` gains `lastSwipeAt: number | null`. A pure gate:

```ts
export const SWIPE_INTERVAL_MS = 2000;
// Returns the new lastSwipeAt if accepted, or null if the swipe must be rejected.
export function swipeGate(lastSwipeAt: number | null, now: number): number | null {
  if (lastSwipeAt !== null && now - lastSwipeAt < SWIPE_INTERVAL_MS) return null;
  return now;
}
```

In `action()`, after `allowAction` and after parsing params, when
`settings().roomTheme === "swipe-night"` and `params.kind === "swipe"`:

```ts
const next = swipeGate(room.lastSwipeAt, this.o.clock.now());
if (next === null) {
  return this.json(res, 200, {
    status: "rejected", stage: "rate",
    reason: "Swiping too fast — one swipe every 2 seconds keeps the account safe.",
  });
}
room.lastSwipeAt = next;
```

`lastSwipeAt` is reserved only once the swipe clears the gate; it is **not** advanced by rejected
swipes, so a burst cannot push the window forward. (It is set on acceptance of the request, before
the coordinator runs, which is the conservative choice for pacing.)

Swipe metadata on the `result` event (Req 6.1, 7.1). In `handleCoordinatorEvent`, the proof's
`description` already encodes the swipe ("Swipe from (x, y) to (x2, y2)"). Rather than re-parse,
the server reads the originating request's params. The coordinator's `result` event only carries
the `ProofRecord`; to avoid widening that event, the server derives direction/path from the proof
description with a small parser, or — preferred — the `Coordinator` is extended to include the
`ActionParameters` on the `result` event. **Decision:** extend `CoordinatorEvent` `result` with
`params: ActionParameters` (it already has the request in scope at emit time in `complete()`),
then:

```ts
if (e.type === "result") {
  const name = room.viewers.get(e.viewerId)?.name ?? null;
  const swipe = e.params.kind === "swipe"
    ? { direction: swipeDirection(e.params.from, e.params.to),
        path: normalizePath(e.params, screenSize) }
    : undefined;
  // ...projectProof then sendEvent("result", { ...proof, name, mine, swipe })
}
```

`normalizePath` converts absolute points to fractions of `screenSize` (0..1) so the overlay can be
drawn in any viewport; when `screenSize` is unknown the path is omitted and only the chat line
(which needs just the direction) is shown.

### Viewer — `packages/viewer`

- `room/types.ts`: `RoomRules` gains `roomTheme`; add
  `DEFAULT_REACTIONS`/`SWIPE_NIGHT_REACTIONS` and `reactionsFor(theme)`; `ActivityItem` result
  variant gains optional `swipe?: { direction: SwipeDirection; path?: {from,to} }`;
  `normalizeTheme(v): RoomTheme` for Req 2.7.
- `room/useRoom.ts`: expose `theme = normalizeTheme(rules?.roomTheme)`. Track
  `lastSwipeAt` from incoming swipe `result` events; expose `swipeReady(now)` =
  `lastSwipeAt === null || now - lastSwipeAt >= SWIPE_INTERVAL_MS` (Req 9.4). Thread `swipe` meta
  into the pushed `ActivityItem`.
- `components/ControlsPanel.tsx` / new `SwipeControls.tsx`: when `theme === "swipe-night"` and
  `allowed.includes("swipe")`, render the two coral buttons in place of the type box (Req 5.1).
  Pressing sends `swipePath(dir, screenSize)`. Disabled when not the turn holder (turn mode), while
  `busy`, or while `!swipeReady` (Req 5.5, 5.6, 9.4). Buttons are ≥ 44×44 px (Req 5.11). A hint line
  "Drag left or right on the card to swipe." sits under the phone (Req 5.7).
- Layout (Req 5.9, 5.10): reuse `room/layout.ts` `visibleTabs`/`useViewport`. Under 900 px the
  controls live in the Controls tab; at ≥ 900 px they render under the phone screen (same rule the
  type box already follows).
- `components/ChatComposer.tsx`: the reaction buttons come from `reactionsFor(theme)` so they swap
  within one `rules` event (Req 3.4, 3.5). Placeholder "Message the room" under swipe night (Req 8.5).
- `components/JoinSheet.tsx` + `room/layout.ts`: theme-aware title and prompt (Req 4). Title
  `Join ${PHONE_NAME}'s swipe night`; prompt by head count:
  - `0` → "Be the first to swipe. Pick a name so the room knows who to blame."
  - `1` → "1 friend is swiping. Pick a name so the room knows who to blame."
  - `N>1` → "N friends are swiping. Pick a name so the room knows who to blame."
  `rulesSummary` adds "Swipe only" when `allowedActions` is exactly `["swipe"]` and keeps
  "Take turns · <s> s" and "Screenshots off" (Req 4.5). The lobby payload needs `roomTheme`;
  `Lobby.rules` already carries the whole `RoomRules`, so it is available pre-join.
- `room/stream.ts`: `actionLine` becomes theme-aware. Under swipe night, a result whose
  `swipe.direction` is set renders `${name} swiped ${direction} · ${RESULT_TEXT[result]}`
  (Req 6.3). `ChatStream.toItem` sets a dot colour: green for `right`, coral for `left` (Req 6.4),
  carried as a new optional `dot?: "ok" | "coral"` on the `event` chat-stream item.
- new `components/SwipeOverlay.tsx`: on each swipe `result` with a `path`, draw a dashed SVG arrow
  along the path with an arrowhead and a plain-text name label, auto-clearing after 3 s and
  replaced by any newer swipe (Req 7.1, 7.3, 7.4, 7.5). Positioned through the CSSOM / SVG
  `viewBox="0 0 1 1"` exactly like `PhoneScreen`'s `GestureMarker`, so it respects the viewer CSP.

### Host Room_Screen — `packages/desktop/renderer`

- `rules/presets.ts`: `RulesPresetName` gains `"swipe-night"`; `RoomRules` pick adds `roomTheme`;
  all three existing presets add `roomTheme: "default"`; the new preset:

```ts
"swipe-night": {
  admissionMode: "turn", turnDurationMs: 20_000, allowedActions: ["swipe"],
  proofVisibility: "result-only", aiEnabled: false, screenshotPermission: false,
  chatMute: false, roomTheme: "swipe-night",
},
```

`rulesEqual` adds `rules.roomTheme === preset.roomTheme` (Req 1.6). `RULES_PRESET_NAMES` appends
`"swipe-night"`. `pickRules`/`changeRules` already copy the whole rules object; `pickRules` adds
`roomTheme`.

- `rules/RulesEditor.tsx`: a Room-theme `SegmentedControl` (Standard / Swipe night) bound to
  `rules.roomTheme`, calling `update({ roomTheme })` (Req 2.3, 2.4). The safety nudge (Req 9.1)
  shows when `roomTheme === "swipe-night"` and `turnDurationMs < 15_000`.
- `rules/rulesEdit.ts`: `summarizeRules` unchanged for default; `PRESET_LABELS` adds
  "Swipe night".
- `setup/FriendsPreview.tsx` + `start/startSetup.ts`: when the current rules match the
  swipe-night preset, show the note (Req 9.2) and preview the coral controls + reaction set (Req 2.9).
- `room/PhoneMirror.tsx`: subscribe to swipe `result` events (via the bridge/host state feed) and
  draw the same `SwipeOverlay` on the mirror using **stylesheet classes only**, zero inline `style`
  attributes, under the Host CSP (Req 7.2, 7.6). Positioning uses CSS custom properties set through
  the CSSOM, matching the existing `TurnMeter`/`Dot` approach.
- `room/chatRows.ts`: swipe result rows render the same wording and dot as the viewer.

### Design tokens — `packages/ui/src/theme.css`

Add `--coral: #e8505b;` to both `:root` and `.dark` (Req 8.1) and a `coral` dot utility for the
chat stream. The brand green `--brand` stays reserved for live/done/"Your turn" (Req 8.3). The
coral accent is applied only on elements the swipe-night theme renders (the swipe buttons, the
selected chat tab indicator, the room title accent — Req 8.2); the default theme emits no coral
(Req 8.4).

## Data Models

| Field / shape | Location | Notes |
|---|---|---|
| `Settings.roomTheme: RoomTheme` | `core/models.ts` | default `"default"` |
| `RoomRules.roomTheme` | `room-server/server.ts`, `viewer/room/types.ts`, `renderer/rules/presets.ts` | part of rules; in `ROOM_RULE_KEYS` |
| `ActiveRoom.lastSwipeAt: number \| null` | `room-server/server.ts` | room-wide swipe pacing |
| `result` event `swipe?: { direction, path? }` | server → viewer/host | path is fractional (0..1) |
| `ActivityItem` result `swipe?` | `viewer/room/types.ts` | drives wording, dot, overlay |

No persistence schema change beyond the one new settings key, which sanitizes to `"default"` for
any legacy file that lacks it.

## Error Handling

- **Invalid stored theme** → `sanitizeSettings` yields `"default"` (fail-safe, Req 2.2).
- **Invalid theme on the wire** → `normalizeTheme` renders the default theme (Req 2.7).
- **Reaction outside the current set** → `/chat` returns `400 { error: "That message is not valid." }`
  and posts nothing (Req 3.3), reusing the existing invalid-message path.
- **Swipe too fast** → `/action` returns the `rejected`/`stage:"rate"` outcome, no phone swipe; the
  viewer shows the reason by the controls (Req 9.3, 9.5).
- **Unknown `screenSize`** → swipe buttons disabled (cannot build a valid path); overlay omits the
  path and shows only the chat line.
- **Host feed/overlay failure** must never block a viewer send (existing `postChat` try/catch
  pattern is preserved).

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a
system — a formal statement about what the system should do. Properties bridge human-readable
specifications and machine-verifiable correctness guarantees.*

These property tests use **fast-check** (already a dependency, `package.json`), with a minimum of
100 runs each, tagged with the feature name and property text.

### Property 1: Room theme sanitization fallback

*For any* value placed in the `roomTheme` slot of raw settings input, `sanitizeSettings` yields
`"swipe-night"` if and only if the input is exactly the string `"swipe-night"`, and `"default"`
in every other case (missing, wrong type, or any other string).

**Validates: Requirements 2.1, 2.2**

### Property 2: Theme-dependent reaction whitelist

*For any* `RoomTheme` and any string glyph, the server accepts the reaction if and only if its
normalized form is a member of that theme's reaction set (`😂 👏 😱 🔥` for `default`,
`❤️ 🚩 😂 🙈` for `swipe-night`); a rejected reaction posts no `Chat_Message`. In particular
`❤` and `❤️` are both accepted under swipe night and stored as the single normalized `❤️`.

**Validates: Requirements 3.1, 3.2, 3.3, 3.6**

### Property 3: Swipe direction derivation

*For any* swipe path with endpoints `from` and `to`, `swipeDirection` returns a horizontal
direction (`left`/`right`) exactly when `|to.x − from.x| ≥ |to.y − from.y|`, and a vertical
direction (`up`/`down`) otherwise; the sign of the dominant delta selects the side
(`right` when `dx ≥ 0`, `left` otherwise; `down` when `dy ≥ 0`, `up` otherwise).

**Validates: Requirements 6.2**

### Property 4: Swipe night preset round-trips and discriminates on theme

*For any* preset name, `matchPreset(applyPreset(name).rules)` equals that name; and *for any*
preset, changing only its `roomTheme` to the other value makes `matchPreset` no longer return that
preset — so the theme participates in preset matching just like every other compared rule field.

**Validates: Requirements 1.4, 1.5, 1.6, 2.9**

### Property 5: Room-wide swipe interval

*For any* sequence of swipe arrival times, folding `swipeGate` over the sequence accepts a swipe
exactly when at least `SWIPE_INTERVAL_MS` (2000 ms) have elapsed since the previously **accepted**
swipe, and the stored last-accepted time advances only on accepted swipes, so rejected swipes
never move the window forward and never perform a phone swipe.

**Validates: Requirements 9.3, 9.4**

### Property 6: Swipe chat wording

*For any* actor name, swipe direction, and action result, the swipe-night chat line equals
`"<name> swiped <direction> · <result-word>"` and therefore always contains the actor name, the
direction word, and the result word separated by " · ".

**Validates: Requirements 6.3**

## Testing Strategy

**Property tests (fast-check, ≥ 100 runs):** Properties 1–6 above, placed next to the code they
cover (e.g. `stores.property.test.ts`, `server.reactions.property.test.ts`,
`core/swipe.property.test.ts`, `presets.property.test.ts`, `server.swipeGate.property.test.ts`,
`stream.property.test.ts`), following the existing `*.property-N.test.ts` naming already in the
repo.

**Example / integration tests:**
- Preset values and the three presets' `roomTheme: "default"` (Req 1.2, 1.3).
- `rulesOf`/`/lobby`/`rules` event include `roomTheme`; changing it re-broadcasts (Req 2.5, 2.6).
- `normalizeTheme` renders default for bad input (Req 2.7).
- `swipePath("left"|"right", size)` endpoints and 300 ms duration (Req 5.2, 5.3).
- Join_Sheet title and the three head-count branches; pills include turns / "Swipe only" /
  "Screenshots off" (Req 4.1–4.6).
- Reaction buttons swap within one `rules` event; placeholder "Message the room" (Req 3.4, 3.5, 8.5).
- `SwipeOverlay` draws, clears after 3 s with fake timers, and is replaced by a newer swipe
  (Req 7.1, 7.3, 7.4); Host mirror overlay uses classes only, no inline `style` (Req 7.6).
- Safety nudge appears under 15 s; Friends_Preview note under the preset (Req 9.1, 9.2).

**Smoke / content checks:**
- A grep test asserting no real dating-app name appears in files added by this feature; only
  "dating app" / "kindling" are used (Req 10).
- The `--coral` token is present for both light and dark (Req 8.1); default theme emits no coral
  (Req 8.4) via a targeted render/snapshot check.
- `Smoke_Run` captures `d-m-controls.png`, `d-m-chat.png`, `d-m-join.png` (iPhone 13 viewport) and
  `d-d-chat.png` (1280×800) under the swipe-night theme (Req 12.2).

**Verification baseline (Req 12.3):** run through `node` directly (e.g.
`node node_modules/vitest/vitest.mjs run`) since `npm` segfaults here; up to 5 test files may fail
in the sandbox with EPERM on `listen` or `spawnSync openssl`, same baseline as `platform-redesign`
Req 19.4.

## Room Vote (optional, later phase — Req 11)

Room vote is marked "(idea)" on the board and is **off by default**; it may be built later without
blocking the rest. Design sketch if enabled behind a `roomVote` rule flag (default `false`):

- Rules_Editor shows a "Room vote" switch only while swipe-night is selected (Req 11.1).
- While a round is open the server accepts one `✕`/`♥` vote per `Viewer_Key`, keeping each
  viewer's latest (Req 11.3). The `Turn_Bar` shows "Room vote", a 20 s countdown and live counts
  (Req 11.2).
- On countdown end a pure tally decides: more `♥` → Swipe right, more `✕` → Swipe left, zero/tie →
  no swipe + post "Tie, no swipe" (Req 11.4, 11.5). A performed vote-swipe posts
  "Room swiped <direction> · <♥>–<✕>" and draws the overlay labelled "Room" (Req 11.6), and is
  subject to the same `SWIPE_INTERVAL_MS` gate (Req 11.7).

If built, the winner rule would warrant its own correctness check: *for any* multiset of per-viewer
votes, the outcome is Swipe right iff `♥ > ✕`, Swipe left iff `✕ > ♥`, and no swipe iff equal. This
is deferred with the feature and is not implemented in this phase.
