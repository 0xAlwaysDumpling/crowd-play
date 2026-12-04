# Design Document

## Overview

This design turns the Phone Harness Host_Renderer from the plain-JavaScript renderer
(`packages/desktop/renderer/app.js`) into a React + shadcn application that shares design
tokens and UI components with the friends' page (`packages/viewer`). It adds a live phone
mirror to the Host, reworks setup into a three-step stepper, regroups settings, moves room
rules onto the room, and adds room chat and browser-side screenshots to the Viewer_Page.

The work spans five packages:

- `packages/desktop/renderer` — rebuilt as a React app, bundled with Vite (new).
- `packages/desktop/src/main` — `preload.ts` gains `latestFrame`; `main.ts` gains the
  hidden-inset title bar, the new renderer entry, and the `latestFrame` IPC method.
- `packages/desktop/src/app/controller.ts` + `stores.ts` — two new Room_Rules fields and
  their sanitization; a `latestFrame()` controller method.
- `packages/room-server/src/server.ts` — the chat routes, the chat ring buffer, the
  `chat` SSE event, and the "saved a screenshot" notice route.
- `packages/viewer` — chat UI, shots tab, phone-first layout; most new shared UI lives
  here and is re-exported to the Host.
- A new shared surface, `packages/ui` (see "Shared UI package"), holds the tokens and the
  components both renderers import.

The existing renderer Content Security Policy is preserved verbatim, so the React build
must emit one external script and one external stylesheet with no inline `style`
attributes and no inline `<script>`.

### Goals

- One React/shadcn stack and one token source for both Host and Viewer.
- The Host sees the phone while a room runs, driven by a new `latestFrame` bridge call.
- Room rules belong to the room: set in Setup Step 3, edited live from the Room screen,
  persisted through `updateSettings`.
- Viewers chat and (when allowed) keep browser-only screenshots; the server stores no
  images and no chat on disk.

### Non-Goals

- No change to the phone-control, admission, proof, or sharing logic beyond wiring the two
  new rule fields into existing settings.
- No server-side storage of screenshots or chat history.
- No new sharing providers; the existing ngrok path is reused.

## Architecture

```
┌──────────────────────────────── Electron main (main.ts) ────────────────────────────────┐
│  BrowserWindow (hidden-inset title bar, minWidth 760)                                     │
│    preload.cjs  ──exposes──> window.phoneHarness.invoke(method,args) / onChanged          │
│                              + latestFrame()                          (CSP: script-src 'self')│
│  ipcMain "ph:invoke" ── allow-list ──> AppController                                       │
│      state/updateSettings/startRoom/... (unchanged)                                        │
│      latestFrame()  ── adapter.frames() -> newest Frame                                    │
└───────────────────────────────────────────────────────────────────────────────────────────┘
        │ loads from disk                                   │ serves
        ▼                                                   ▼
┌─ packages/desktop/renderer (React build) ─┐      ┌─ packages/room-server ─────────────┐
│  Shell: Sidebar, Toolbar, StatusBlock     │      │  /r/<t>/chat   (POST) new           │
│  Pages: Room, Setup(1-3), Settings, Hist. │      │  /r/<t>/shot-saved (POST) new       │
│  PhoneMirror <img src=data:> (1 Hz)       │      │  /r/<t>/events  +chat event          │
│  imports from packages/ui  ───────────────┼──┐   │  chat ring buffer (<=100, memory)   │
└───────────────────────────────────────────┘  │   └──────────────────────────────────┘
                                                │            ▲ SSE "chat"
┌─ packages/viewer (React build) ───────────┐  │            │
│  phone-first layout, Controls/Chat/Shots  │  └── shared ───┘
│  Viewer_Shots in browser memory only      │  packages/ui (tokens + components)
└───────────────────────────────────────────┘
```

### Shared UI package

The requirement is one shared source for tokens and components (Req 1.2). Today
`packages/viewer` already owns the token layer (`src/theme.css`) and shadcn primitives
(`src/components/ui/*`). The Host cannot import from the Viewer build output, and a
one-directional `desktop -> viewer` source import would couple the Host to Viewer-only
code and its Vite alias.

**Decision:** extract the shared layer into a new workspace package `packages/ui`
(`@phone-harness/ui`) containing:

- `theme.css` — the Design_Tokens (Rubik Variable `--font-sans`, zinc neutrals, the three
  surfaces page-ground / raised-panel / sunken-fill for light and dark, `--brand #32d15a`).
- `components/ui/*` — the shadcn primitives (button, input, select, etc.), framework-only,
  no app logic.
- `lib/utils.ts` — `cn()` and shared helpers.

Both `packages/viewer` and `packages/desktop/renderer` depend on `@phone-harness/ui` and
import tokens and primitives from it. The Viewer's current `src/components/ui/*` and
`theme.css` move into `packages/ui` with their import sites updated.

Rationale over the alternatives: a shared package gives a single build-independent source,
keeps the dependency acyclic (both renderers depend on `ui`, `ui` depends on neither), and
matches the existing npm-workspaces layout. Importing from `viewer` was rejected because it
would make the Host depend on Viewer app code and the `@` alias.

### Desktop renderer bundling

**Decision:** bundle the Host renderer with Vite + `@vitejs/plugin-react` +
`@tailwindcss/vite`, mirroring `packages/viewer/vite.config.ts`. A new
`packages/desktop/renderer` Vite project emits `index.html`, one hashed `assets/*.js` and
one hashed `assets/*.css` into `packages/desktop/dist/renderer`, with `assetsInlineLimit: 0`
and `modulePreload.polyfill: false` so there is no inline script and the output satisfies the
renderer CSP. `packages/desktop/build.mjs` gains a step that runs this build (as it already
does for the viewer) and copies the output next to `main.cjs`; `main.ts`'s `RENDERER_DIR`
points at the built `renderer/index.html`.

Rationale: Vite is already the Viewer's bundler and understands the Tailwind/shadcn setup
and the `@` alias, so one toolchain covers both renderers. esbuild (used for main/preload)
has no first-class React/Tailwind HTML pipeline, so it is kept only for the Node bundles.

CSP compliance is enforced three ways: the Vite config emits external assets only; an ESLint
rule (`react/no-unknown-property` plus a custom check) and a build-time grep in `build.mjs`
fail if any `style=` attribute or inline `<script>` appears in the built HTML/JS (Req 1.5).

### Theme application

The Host keeps the pre-paint theme script approach but as a tiny external file (not inline,
to satisfy CSP): `theme.js` stays an external `<script src>` in `index.html`, setting the
`dark` class on `<html>` from `localStorage` before React mounts. React reads and writes the
same store through a `useTheme` hook bound to the Appearance segmented control
(System/Light/Dark, Req 2.5, 11.7). The Viewer continues to follow `prefers-color-scheme`
with no toggle.

## Components and Interfaces

### Preload bridge: `latestFrame` (Req 6.1-6.3)

`preload.ts` exposes one new call. It returns a structured clone-safe object, never the raw
adapter source.

```ts
// preload.ts additions to window.phoneHarness
latestFrame: (): Promise<LatestFrame> => ipcRenderer.invoke("ph:latestFrame"),

// shared type (packages/desktop/src/app)
export interface LatestFrame {
  /** data: URL ("data:image/jpeg;base64,..."), or null when no frame is available. */
  readonly dataUrl: string | null;
  /** Epoch ms of capture, or null when no frame is available. */
  readonly capturedAt: number | null;
}
```

`main.ts` registers a dedicated `ipcMain.handle("ph:latestFrame", ...)` guarded by the same
`senderFrame.url === RENDERER_URL` check used for `ph:invoke`. It calls
`controller.latestFrame()`.

`AppController.latestFrame()`:

```ts
async latestFrame(): Promise<LatestFrame> {
  const f = await this.adapter.frames();            // AdapterResult<FrameSource>
  if (!f.ok) return { dataUrl: null, capturedAt: null };
  const frame = await latestOf(f.value);            // newest Frame or null
  if (!frame) return { dataUrl: null, capturedAt: null };
  const mime = frame.mimeType ?? "image/jpeg";
  return { dataUrl: `data:${mime};base64,${toBase64(frame.data)}`, capturedAt: frame.timestamp };
}
```

`FrameSource` only exposes `subscribe`, so `latestOf` subscribes briefly, keeps the
highest-`timestamp` frame seen within a short window (or the first frame delivered),
unsubscribes, and resolves. The RoomServer already caches `latestFrame` from the same source
while streaming; `latestOf` uses the same subscribe pattern so the Host does not need an open
room. When no frame arrives it resolves null without throwing (Req 6.3).

The Room_Screen polls `latestFrame()` on a 1 Hz timer (Req 6.4), renders the `dataUrl` into
an `<img>` (allowed by `img-src 'self' data:`, Req 6.5), sizes the mirror from window height
with CSS (Req 6.6), and shows the frame age; when `now - capturedAt > 5000` it adds a warning
state (Req 6.7).

### Room_Rules model (Req 7)

`Settings` in `packages/core/src/models.ts` already carries `admissionMode`, `turnDurationMs`,
`allowedActions`, `proofVisibility`, and `aiEnabled`. Two fields are added for the room:

```ts
// packages/core/src/models.ts — Settings additions
readonly screenshotPermission: boolean;  // "Friends can save screenshots"
readonly chatMute: boolean;              // Room_Chat off for Viewers

// DEFAULT_SETTINGS additions
screenshotPermission: false,
chatMute: false,
```

`sanitizeSettings` in `stores.ts` gains boolean coercion that falls back to the default for
any non-boolean stored value (Req 7.2-7.4):

```ts
const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);
// ...
screenshotPermission: bool(r.screenshotPermission, d.screenshotPermission),
chatMute: bool(r.chatMute, d.chatMute),
```

Turn length already clamps to 5_000..600_000 ms, keeping the previous value otherwise
(Req 7.7, 7.8). `updateSettings` already persists through `SettingsStore.update` and applies
`admissionMode`/`turnDurationMs` to the live `AdmissionController` (Req 7.5). To apply the new
fields to a live room within 1 s (Req 7.6), `updateSettings` notifies the RoomServer of the
current rules; the RoomServer reads `settings()` on each chat request, so `chatMute` takes
effect on the next request, and it broadcasts a `rules` state event so Viewers reflect
`screenshotPermission`/`chatMute` changes. The Room_Screen's live edits call `updateSettings`
directly (Req 10.2-10.4).

When no AI account is connected, the editor shows Ask-the-AI as unavailable with a Connect AI
button (Req 7.9, 9 driven by `state().ai.configured`).

### Rules presets (Req 9.1, 9.2)

The prototype marks "Game night" as the default-selected preset and shows presets Game night,
Free for all, Show and tell, but does not spell out every field for each. The following values
are derived from the prototype's visible summary ("Take turns · 30 s, Tap/swipe/type") and the
preset names; **values marked (assumption) are proposed and should be confirmed.**

```ts
export const RULES_PRESETS = {
  "game-night": {           // one friend at a time, short turns, safe sharing
    admissionMode: "turn",
    turnDurationMs: 30_000,
    allowedActions: ["tap", "swipe", "text"],
    proofVisibility: "blurred",      // (assumption) "past actions show blurred screenshots" in preview
    aiEnabled: false,                 // (assumption)
    screenshotPermission: false,
    chatMute: false,
  },
  "free-for-all": {         // anyone any time, relaxed
    admissionMode: "anarchy",
    turnDurationMs: 30_000,           // (assumption) unused in anarchy
    allowedActions: ["tap", "swipe", "text"],
    proofVisibility: "full",          // (assumption)
    aiEnabled: false,                 // (assumption)
    screenshotPermission: true,       // (assumption) relaxed preset allows shots
    chatMute: false,
  },
  "show-and-tell": {        // host-led, longer turns, friends mostly watch
    admissionMode: "turn",
    turnDurationMs: 120_000,          // (assumption)
    allowedActions: ["tap", "swipe"], // (assumption) no typing
    proofVisibility: "full",          // (assumption)
    aiEnabled: false,                 // (assumption)
    screenshotPermission: true,       // (assumption)
    chatMute: false,
  },
} as const;
```

Preset handling lives in the renderer (pure function), not the server:

- `applyPreset(name)` returns the preset's rule values verbatim and records
  `selectedPreset = name` (Req 9.2).
- On any rule change, `matchPreset(rules)` returns the preset name whose values deep-equal the
  current rules, or null; the editor sets `selectedPreset` to that result, which clears the
  selection when the rules no longer match any preset (Req 9.3).

### Room server: chat (Req 15, 16)

New in-memory per-room state in `RoomServer`:

```ts
interface ChatEntry {
  readonly id: number;           // monotonic per room
  readonly name: string;         // from the Viewer_Key record (Req 15.10)
  readonly at: number;           // clock.now()
  readonly kind: "text" | "reaction" | "notice";
  readonly text: string;         // plain text, or the reaction glyph, or the notice
}
// ActiveRoom gains:
chat: ChatEntry[];               // ring buffer, cap 100 (Req 15.7)
chatSeq: number;
```

Supported reactions (Req 15.11): `["😂", "👏", "😱", "🔥"]`.

New routes added to `route()`:

- `POST /r/<token>/chat` (Req 15.1) — body `{ kind: "text"|"reaction", text }`.
  1. `authViewer` by `X-Viewer-Key`; missing/invalid -> 401, nothing posted (Req 15.2).
  2. If `settings().chatMute` -> 403 chat-muted, nothing posted (Req 15.5).
  3. Rate limit: reuse the per-viewer timestamp approach — reject if `< 1000 ms` since this
     viewer's last **accepted** chat send -> 429 (Req 15.4). Tracked in a new
     `chatTimes`/`lastChatAt` field on `ViewerConn`, separate from action rate.
  4. Validate: for `text`, `trimmed = text.trim()`, reject if `length === 0` or `> 300`
     -> 400 (Req 15.3); for `reaction`, reject if not in the supported set -> 400 (Req 15.11).
  5. Build `ChatEntry` with `name = viewer.name` (ignore any body name, Req 15.10), push to
     the ring buffer (drop oldest beyond 100), broadcast a `chat` SSE event to every viewer
     and to the Host feed (Req 15.6).
- `POST /r/<token>/shot-saved` (Req 14.5) — authenticated, no body image. Posts a `notice`
  ChatEntry `"<name> saved a screenshot"` and broadcasts it as a `chat` event. This is how the
  browser tells the server a shot was saved without ever uploading the image (resolves the open
  item): the Viewer captures the frame locally and sends only this signal.

`events()` sends the stored chat on connect (Req 15.8): after the initial `state` event it
writes one `chat` event per stored `ChatEntry` in order. `endRoom`/`invalidateLink` clear
`chat` (Req 15.9). Chat is never written to disk (Req 15.7) — it lives only in the `ActiveRoom`
object, consistent with the server's existing no-disk policy.

There is still no route for past screenshots or past frames (Req 14.7); `/shot-saved` carries
no image and returns no image, and `/stream` remains current-frame only.

### Viewer_Page chat and shots (Req 14, 16, 17)

`packages/viewer` gains:

- `room/api.ts`: `sendChat(kind, text)` -> `POST /chat`; `notifyShotSaved()` -> `POST
  /shot-saved`. `useRoom.ts` handles the `chat` SSE event, maintaining a chat list and an
  unread count while the Chat tab is hidden (Req 16.5).
- A `ChatStream` component rendering entries as **plain text** via React children / `textContent`
  (no `dangerouslySetInnerHTML`, Req 16.1), interleaving chat and existing activity entries by
  timestamp (Req 16.2), own messages aligned as the viewer's (Req 16.4), action entries shown as
  `"<name> <action> · <result>"`.
- Reaction buttons 😂 👏 😱 🔥 above the input (Req 16.3). When `chatMute` is on the input and
  reactions are disabled with an explanation (Req 16.6); a rejected send keeps the typed text and
  shows the reason (Req 16.7).
- A `Shots` tab: when `screenshotPermission` is on, a Save-a-screenshot button over the phone
  captures the current frame into an in-browser `Viewer_Shot` (canvas/`<img>` from the current
  frame data) held only in React state/`blob:` URLs, shows a "Screenshot saved" notice, and calls
  `notifyShotSaved()` (Req 14.1, 14.2, 14.5). The tab lists shots with capture time, per-shot save
  and Save all, and states they stay in the browser until saved or the page is left (Req 14.4).
  When permission is off, the button and tab are hidden (Req 14.6). No shot bytes are ever sent to
  the server (Req 14.3).
- Phone-first responsive layout: bottom tab bar (Controls/Chat/Shots) under 900px, side-panel tabs
  at 900px+, 44×44 tap targets, 16px input font, combined type/Ask-AI input with a mode toggle
  hidden when AI access is off (Req 17). Existing join/tap/swipe/type/Ask-AI/Look-again behaviour
  is preserved.

### Host shell, setup, settings, history (Req 1, 3-5, 8-13, 18)

These are primarily React re-implementations of existing `app.js` behaviour inside the new shell
(Sidebar + per-page Toolbar), preserving every current view state and action (Req 1.7):

- **Shell** (Req 3, 4, 18): Sidebar (brand, Room/History/Settings nav with Live badge, Join + theme
  toggle in footer), Icon_Rail at 980-1100px with tooltips, hidden-inset title bar via
  `titleBarStyle: "hiddenInset"` in `main.ts` with the Toolbar as a drag region
  (`-webkit-app-region: drag` through a CSS class, buttons `no-drag`), `minWidth: 760`. Status_Block
  dots (ok/waiting/off) read from `state()`; clicking an entry navigates to the relevant setup page
  (Req 4.6). Responsive breakpoints 1240/1100/980/760 via CSS container/media queries (Req 18).
- **Room_Screen** (Req 5, 10): two columns — PhoneMirror + tool row (Take control / Look again /
  Reconnect) left, Invite/Rules/Activity panels right; Toolbar with title, Live pill, elapsed time,
  End room, STOP (kept visible to 760×600, Req 5.3). Rules panel summarises as pills with Edit rules,
  opening the in-place Rules_Editor that writes through `updateSettings` live (Req 10).
- **Setup** (Req 8, 9): Stepper (3 steps + Step 1 sub-steps), Setup_Preview column, existing checks
  and cadence preserved; Step 3 hosts the Rules_Editor with presets and the Friends_Preview updating
  within 500 ms (Req 9.6).
- **Settings** (Req 11, 12): AI / Appearance / About sections, save-on-change through `updateSettings`
  with per-setting error + restore on failure (Req 11.6), "Changes save automatically" in the Toolbar,
  no Room_Rules controls (notice instead). AI section replaces the plug-icon dialog (Req 12).
- **History** (Req 13): existing `proofHistory` list restyled inside the shell.

### shared-phone-control Requirement 12.4 reconciliation

`shared-phone-control` Req 12.4 states the Room shows Viewers the current screen only and offers no
independent app sessions from historical screenshots. This design keeps the server side of that intact:
the Room_Server still serves only the current screen and adds **no** route for past screenshots or
frames (Req 14.7), and `/shot-saved` transmits and stores zero image bytes (Req 14.3). The only change is
on the Viewer's own device: when the Host turns on `screenshotPermission`, a Viewer's browser may keep its
own captures of the *current* screen (Req 14.1-14.4). The stated-limits text is updated to say friends see
the current screen only and, when allowed, may keep their own copies of the current screen (Req 14.8). Thus
Req 12.4 is read as amended by Req 14.3, 14.7 and 14.8 (Req 14.9) — no server capability to replay history
is added.

## Data Models

```ts
// packages/core — Settings (two new fields)
interface Settings {
  allowedActions: readonly ActionKind[];
  proofVisibility: ProofVisibility;
  turnDurationMs: number;          // 5_000..600_000
  admissionMode: AdmissionMode;
  aiEnabled: boolean;
  selectedSharingProvider: SharingProviderId | null;
  screenshotPermission: boolean;   // new, default false
  chatMute: boolean;               // new, default false
}

// renderer — rules preset (pure, client-side)
type RulesPresetName = "game-night" | "free-for-all" | "show-and-tell";
type RoomRules = Pick<Settings,
  "admissionMode" | "turnDurationMs" | "allowedActions" |
  "proofVisibility" | "aiEnabled" | "screenshotPermission" | "chatMute">;

// room-server — chat (in memory only, per room)
interface ChatEntry { id: number; name: string; at: number; kind: "text"|"reaction"|"notice"; text: string; }

// preload bridge
interface LatestFrame { dataUrl: string | null; capturedAt: number | null; }
```

Chat ring buffer: an array capped at 100; on push beyond 100 the oldest entry is dropped so the array
holds the most recent 100 in send order. Nothing is written to disk.

## Error Handling

- `latestFrame()` returns `{ dataUrl: null, capturedAt: null }` rather than throwing when the adapter
  has no source or no frame (Req 6.3); the Room_Screen shows a "waiting for the phone" state.
- Chat requests fail with specific statuses and are surfaced to the Viewer without losing typed text:
  401 (join first), 403 (chat muted), 400 (too long/empty/unsupported reaction), 429 (slow down),
  413/415/400 (body too large / not JSON / invalid JSON — reusing `readJson`). The Viewer keeps the text
  and shows the reason (Req 16.7).
- Settings save failure shows an inline error next to the setting and restores the last saved value
  (Req 11.6); the renderer re-reads `state().settings` to restore.
- Invalid or non-boolean stored rule values fall back to defaults via `sanitizeSettings` (Req 7.4).
- Turn length outside range keeps the last valid value and shows a validation message (Req 7.8).

## Testing Strategy

Dual approach. Property tests (fast-check, already a dev dependency) cover the universal invariants in
sanitization, preset logic, chat validation/rate-limiting/ring-buffer/attribution, latest-frame selection,
plain-text rendering, and time-order interleaving. Example and integration tests cover specific flows
(shot-saved notice, room-end discard, the negative route guarantees) and server wiring. Each property test
runs at least 100 iterations and is tagged `Feature: platform-redesign, Property N: <text>`. UI layout,
theming, and visual-parity criteria are covered by the existing Smoke_Run screenshot capture (Req 19) rather
than unit tests. The sandbox-excluded test files (EPERM on `listen` / `spawnSync openssl`) remain excluded
per Req 19.4.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a
system—essentially, a formal statement about what the system should do. Properties serve as the bridge
between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Latest-frame selection

*For any* finite set of frames delivered by the adapter's frame source, `latestFrame()` returns image data
whose capture time is the maximum timestamp among delivered frames; *for any* source that delivers no frame
it returns an empty result (`dataUrl` null) and never throws.

**Validates: Requirements 6.2, 6.3**

### Property 2: Rule-flag sanitization defaults

*For any* stored settings object, `sanitizeSettings` yields `screenshotPermission` and `chatMute` that are
booleans, equal to the stored value when and only when that value is exactly `true` or `false`, and equal to
the default (`false`) for every non-boolean value including absence.

**Validates: Requirements 7.2, 7.3, 7.4**

### Property 3: Turn-length range

*For any* number supplied as `turnDurationMs`, `sanitizeSettings` accepts it unchanged when it lies within
5000 to 600000 ms inclusive, and otherwise keeps the previous valid turn length.

**Validates: Requirements 7.7, 7.8**

### Property 4: Settings persistence round-trip

*For any* valid Room_Rules patch, calling `updateSettings` then reloading the settings from disk returns the
sanitized patched values, so the next room starts with the changed rules.

**Validates: Requirements 7.5**

### Property 5: Preset application

*For any* starting Room_Rules and any Rules_Preset, applying that preset yields rule values deep-equal to the
preset's definition and marks that preset selected.

**Validates: Requirements 9.2**

### Property 6: Preset-selection clearing

*For any* applied Rules_Preset and any subsequent change to a rule value, the preset selection remains set
when and only when the resulting rules still deep-equal some preset, and is cleared otherwise.

**Validates: Requirements 9.3**

### Property 7: Chat authorization

*For any* chat request lacking a valid Viewer_Key for the room, the Room_Server rejects it with an
authorization error and broadcasts no chat event.

**Validates: Requirements 15.2**

### Property 8: Chat text validation

*For any* text chat message, the Room_Server accepts it when and only when its trimmed length is between 1 and
300 characters inclusive, and otherwise rejects it with a validation error.

**Validates: Requirements 15.3**

### Property 9: Chat rate limit

*For any* sequence of chat sends from one Viewer, a send is accepted only when at least 1 second has elapsed
since that Viewer's previous accepted send; sends within 1 second are rejected with a rate-limit error.

**Validates: Requirements 15.4**

### Property 10: Chat mute

*For any* otherwise-valid Viewer chat request while Chat_Mute is on, the Room_Server rejects it with a
chat-muted error and broadcasts no chat event.

**Validates: Requirements 15.5**

### Property 11: Chat round-trip and replay

*For any* set of accepted Chat_Messages within the retained window, a Viewer connecting to the Event_Stream
afterwards receives those stored Chat_Messages.

**Validates: Requirements 15.6, 15.8**

### Property 12: Chat ring buffer

*For any* number N of accepted Chat_Messages, the Room_Server retains exactly the most recent min(N, 100)
messages in send order and writes zero messages to disk.

**Validates: Requirements 15.7**

### Property 13: Sender-name attribution

*For any* name supplied in a chat request body, the broadcast Chat_Message's sender name equals the display
name recorded for that Viewer_Key, never the body-supplied name.

**Validates: Requirements 15.10**

### Property 14: Reaction whitelist

*For any* reaction value, the Room_Server accepts the reaction Chat_Message when and only when the value is one
of 😂, 👏, 😱, 🔥.

**Validates: Requirements 15.11**

### Property 15: Plain-text chat rendering

*For any* Chat_Message text, the Viewer_Page renders it so that the rendered node's text content equals the
original text and no markup from the text is interpreted as HTML.

**Validates: Requirements 16.1**

### Property 16: Time-ordered interleaving

*For any* set of Chat_Messages and phone-action entries with timestamps, the Viewer_Page chat stream is a
time-ordered permutation of all of them (non-decreasing by timestamp, no entry lost or duplicated).

**Validates: Requirements 16.2**
