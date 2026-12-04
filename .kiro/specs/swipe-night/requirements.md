# Requirements Document

## Introduction

Swipe night is a themed room for Phone Harness. One phone has a dating app open. Friends join through the room link, take turns swiping from their own phones or laptops, and talk in Room_Chat while they wait. The Host gets it by picking a fourth Rules_Preset, "Swipe night", in Setup Step 3 or in the Rules_Editor on the Room_Screen. The preset sets the Room_Rules and a new Room_Theme. The Room_Theme changes the Viewer_Page: Swipe left and Swipe right buttons, a dating reaction set, join copy, swipe wording in chat, a coral accent, and the live swipe drawn on the card.

The design source is `~/Downloads/tinder-crm/`: the design board `index.html` ("Swipe Night ♥"), the prototype `prototype.html` (`?app=dating` switches it to the dating demo) and the Reference_Images `img/d-m-controls.png`, `img/d-m-chat.png`, `img/d-m-vote.png`, `img/d-m-join.png` and `img/d-d-chat.png`.

This feature builds on the `platform-redesign` spec (`.kiro/specs/platform-redesign/requirements.md` and `design.md`). Behaviour defined there stays unchanged unless a requirement below changes it. Room_Theme "default" reproduces today's behaviour exactly.

### Assumptions

The user asked for no clarifying questions, so these decisions were made without confirmation:

1. **New preset.** A fourth Rules_Preset `swipe-night` is added to `packages/desktop/renderer/src/rules/presets.ts`. Its values are admission mode `turn`, turn length 20 s, allowed actions `["swipe"]`, proof visibility `result-only`, AI access off, Screenshot_Permission off, Chat_Mute off and Room_Theme `swipe-night`.
2. **Proof visibility `result-only`.** The board says profiles stay on the phone. With `result-only`, Viewers see only the action result text, with no before or after proof images of profiles. `blurred` would still send a lower-detail image of the profile to every browser. Viewers still see the live screen, because they need it to swipe.
3. **Room theme as a rule field.** A new Settings field `roomTheme: "default" | "swipe-night"` is added in `packages/core/src/models.ts`. Unknown or missing stored values fall back to `"default"`. The field is part of Room_Rules, is included in `rulesOf`, is broadcast in the `rules` Event_Stream event and the `/lobby` response, and is compared by `matchPreset`. The three existing presets set `roomTheme: "default"`. The Rules_Editor gets a Room theme segmented control (Standard, Swipe night) so the Host can switch theme without a preset.
4. **Theme-dependent reaction whitelist.** The Room_Server accepts 😂 👏 😱 🔥 under the default theme and ❤️ 🚩 😂 🙈 under the swipe-night theme. The check uses the Room_Theme current when the request arrives.
5. **No new device capabilities.** Swipe left and Swipe right are ordinary `swipe` actions with fixed horizontal paths in the existing swipe coordinate space. Swipe left goes from 75% to 25% of the screen width at 50% of the height, and Swipe right goes from 25% to 75%. Both take 300 ms. They pass through the same admission, turn, allowed-action and rate checks as any swipe. Dragging the card uses the existing PhoneScreen swipe gesture.
6. **Swipe direction.** The Room_Server derives Swipe_Direction from the swipe path. If the horizontal distance is at least the vertical distance, the direction is left or right; otherwise it is up or down. Chat entries read "<name> swiped <direction> · <result>". The profile name ("on Jordan" in the mockup) is left out, because the Room_Server cannot know it without reading the screen.
7. **Safety.** Under the swipe-night theme, the Rules_Editor warns when the turn length is below 15 s. The Room_Server also enforces a Swipe_Interval of 2 s between accepted swipe actions room-wide, rejecting earlier swipes with a rate-limit error. The Viewer_Page disables the swipe buttons until the interval has passed.
8. **Live swipe overlay.** Each action `result` event for a swipe carries the actor name, the direction and the normalized path. The Viewer_Page and the Host Phone_Mirror draw the most recent swipe as a dashed arrow with the actor's name label for 3 s.
9. **Screenshots.** The mockup chat shows "Ava saved a screenshot", but the preset turns screenshots off, so that entry does not occur under the preset. If the Host turns Screenshot_Permission on under the swipe-night theme, the existing Viewer_Shot behaviour applies unchanged.
10. **Room vote is optional.** Room vote is marked "(idea)" on the board. Requirement 11 specifies it as an optional, separately toggled feature (`roomVote`, default off). It may be built in a later phase without blocking the rest.
11. **No real app names.** Copy, fixtures, tests and the Smoke_Run sample data use the made-up app name "kindling" or neutral wording such as "dating app". No real dating app name appears.
12. **Accent colour.** The coral accent `#e8505b` is added to the Design_Tokens as a theme accent. It applies only while the Room_Theme is swipe-night. The brand green `#32d15a` stays reserved for live, done and "Your turn" states, as in `platform-redesign` Requirement 2.3.
13. **Verification baseline.** The baseline is the same as `platform-redesign` Requirement 19.4. `npm` segfaults in this environment, so commands run through `node` directly, for example `node node_modules/vitest/vitest.mjs run`. Up to 5 test files may fail in the sandbox with EPERM on `listen` or `spawnSync openssl`.

## Glossary

- **Desktop_App**: The Electron Host application in `packages/desktop`, as defined in `platform-redesign`.
- **Host_Renderer**: The Host user interface in `packages/desktop/renderer`.
- **Viewer_Page**: The friends' room page built from `packages/viewer` and served by the Room_Server.
- **Room_Server**: The HTTP server in `packages/room-server`.
- **Event_Stream**: The server-sent events connection from the Room_Server to each Viewer and the Host_Renderer.
- **Host**: The person running the Desktop_App and sharing the phone.
- **Viewer**: A friend who opens the Viewer_Page through the room link.
- **Room_Rules**: The room settings defined in `platform-redesign`, extended by this feature with Room_Theme.
- **Rules_Preset**: A named set of Room_Rules values applied in one click: Game night, Free for all, Show and tell, and Swipe night.
- **Swipe_Night_Preset**: The Rules_Preset named `swipe-night` with the values in Assumption 1.
- **Rules_Editor**: The Room_Rules editor shown in Setup Step 3 and on the Room_Screen.
- **Friends_Preview**: The Setup Step 3 preview of what the Viewer_Page offers under the current Room_Rules.
- **Room_Theme**: The Room_Rules field `roomTheme` with the values `default` and `swipe-night`.
- **Swipe_Night_Theme**: The state in which the Room_Theme is `swipe-night`.
- **Swipe_Controls**: The Viewer_Page "✕ Swipe left" and "♥ Swipe right" buttons.
- **Swipe_Direction**: The direction left, right, up or down that the Room_Server derives from a swipe action's path.
- **Swipe_Interval**: The 2-second minimum time between two accepted swipe actions in a Swipe_Night_Theme room.
- **Swipe_Overlay**: The dashed arrow and actor name label drawn over the phone screen for the most recent swipe action.
- **Phone_Mirror**: The Host's view of the phone's latest frame on the Room_Screen.
- **Room_Screen**: The Host_Renderer page shown while a room is live.
- **Room_Chat**: The text messages and reactions exchanged in a live room.
- **Chat_Stream**: The merged list of Chat_Messages and action entries in `packages/ui`, built by `mergeStream`.
- **Reaction_Set**: The reactions the Room_Server accepts and the Viewer_Page offers.
- **Join_Sheet**: The Viewer_Page sheet that asks for a display name before joining.
- **Turn_Bar**: The Viewer_Page bar that shows the turn holder and the remaining turn time.
- **Coral_Accent**: The Design_Tokens colour `#e8505b`.
- **Room_Vote**: The optional mode in which present Viewers vote ✕ or ♥ and the phone performs the winning swipe.
- **Smoke_Run**: The existing automated run that launches the app with sample data and captures screenshots.
- **Reference_Images**: The PNG files in `~/Downloads/tinder-crm/img`.

## Requirements

### Requirement 1: Swipe night preset

**User Story:** As a Host, I want a Swipe night preset, so that I can set up a dating app swiping room in one click.

#### Acceptance Criteria

1. THE Rules_Editor SHALL offer the Rules_Presets Game night, Free for all, Show and tell and Swipe night.
2. THE Swipe_Night_Preset SHALL define admission mode `turn`, turn length 20 seconds, allowed actions `swipe` only, proof visibility `result-only`, AI access off, Screenshot_Permission off, Chat_Mute off and Room_Theme `swipe-night`.
3. THE Game night, Free for all and Show and tell Rules_Presets SHALL define Room_Theme `default` and keep their other values unchanged.
4. WHEN the Host selects the Swipe night Rules_Preset, THE Rules_Editor SHALL set the Swipe_Night_Preset values and mark Swipe night as selected.
5. WHEN the Host changes a Room_Rules value so that the values no longer match the Swipe_Night_Preset, THE Rules_Editor SHALL clear the Swipe night selection.
6. THE Rules_Editor SHALL compare Room_Theme when matching the current Room_Rules to a Rules_Preset.

### Requirement 2: Room theme rule

**User Story:** As a Host, I want the room's theme saved and sent with the rules, so that every friend's page shows the same Swipe night experience.

#### Acceptance Criteria

1. THE Desktop_App SHALL store the Room_Theme as a Settings field with the values `default` and `swipe-night` and the default value `default`.
2. IF a stored Room_Theme value is missing or is neither `default` nor `swipe-night`, THEN THE Desktop_App SHALL use `default`.
3. THE Rules_Editor SHALL present the Room_Theme as a segmented control with the options Standard and Swipe night.
4. WHEN the Host changes the Room_Theme, THE Desktop_App SHALL persist the value through `updateSettings`.
5. WHILE a room is live, WHEN the Host changes the Room_Theme, THE Room_Server SHALL send a `rules` event containing the new Room_Theme to every connected Viewer within 1 second.
6. THE Room_Server SHALL include the Room_Theme in the `/lobby` response and in the `rules` event sent when a Viewer connects.
7. IF the Viewer_Page receives a Room_Theme value other than `default` or `swipe-night`, THEN THE Viewer_Page SHALL render the `default` theme.
8. WHILE the Room_Theme is `default`, THE Viewer_Page and the Room_Server SHALL behave as specified in the `platform-redesign` spec.
9. THE Friends_Preview SHALL show the Swipe_Controls, the Swipe_Night_Theme Reaction_Set and the Coral_Accent while the Swipe_Night_Theme is selected.

### Requirement 3: Theme-dependent reactions

**User Story:** As a Viewer, I want dating-night reactions, so that I can react to profiles the way the room talks.

#### Acceptance Criteria

1. WHILE the Room_Theme is `default`, THE Room_Server SHALL accept a reaction Chat_Message only when the reaction is one of 😂, 👏, 😱 and 🔥.
2. WHILE the Swipe_Night_Theme is active, THE Room_Server SHALL accept a reaction Chat_Message only when the reaction is one of ❤️, 🚩, 😂 and 🙈.
3. IF a reaction Chat_Message contains a reaction outside the Reaction_Set of the current Room_Theme, THEN THE Room_Server SHALL reject the request with a validation error and post no Chat_Message.
4. WHILE the Swipe_Night_Theme is active, THE Viewer_Page SHALL show the reaction buttons ❤️, 🚩, 😂 and 🙈 above the chat input.
5. WHEN the Room_Theme changes, THE Viewer_Page SHALL replace the reaction buttons with the Reaction_Set of the new Room_Theme within 1 second of receiving the `rules` event.
6. THE Room_Server SHALL accept the ❤️ reaction with or without the U+FE0F variation selector and store it in one normalised form.

### Requirement 4: Join sheet copy

**User Story:** As a friend opening the link, I want the join sheet to tell me this is a swipe night and what the rules are, so that I know what I am joining.

#### Acceptance Criteria

1. WHILE the Swipe_Night_Theme is active, THE Join_Sheet SHALL show the title "Join <Host name>'s swipe night".
2. WHILE the Swipe_Night_Theme is active, THE Join_Sheet SHALL show the line "<N> friends are swiping. Pick a name so the room knows who to blame.", where N is the number of Viewers present.
3. WHILE the Swipe_Night_Theme is active and exactly 1 Viewer is present, THE Join_Sheet SHALL show "1 friend is swiping. Pick a name so the room knows who to blame."
4. WHILE the Swipe_Night_Theme is active and 0 Viewers are present, THE Join_Sheet SHALL show "Be the first to swipe. Pick a name so the room knows who to blame."
5. THE Join_Sheet SHALL show the Room_Rules as pills, including "Take turns · <seconds> s" for turn admission, "Swipe only" when the allowed actions contain only swipe, and "Screenshots off" when Screenshot_Permission is off.
6. WHERE the Host name is unknown to the Viewer_Page, THE Join_Sheet SHALL use the phone name in place of "<Host name>'s".

### Requirement 5: Swipe left and Swipe right controls

**User Story:** As a Viewer whose turn it is, I want big Swipe left and Swipe right buttons, so that I can swipe without dragging precisely on a small screen.

#### Acceptance Criteria

1. WHILE the Swipe_Night_Theme is active and swipe is an allowed action, THE Viewer_Page SHALL show the Swipe_Controls in place of the type box: "✕ Swipe left" as an outline button in the Coral_Accent and "♥ Swipe right" as a filled Coral_Accent button.
2. WHEN the Viewer presses Swipe left, THE Viewer_Page SHALL send a swipe action from 75% to 25% of the screen width at 50% of the screen height with a duration of 300 ms.
3. WHEN the Viewer presses Swipe right, THE Viewer_Page SHALL send a swipe action from 25% to 75% of the screen width at 50% of the screen height with a duration of 300 ms.
4. THE Room_Server SHALL process Swipe_Controls actions through the existing Viewer_Key, admission, turn, allowed-action and rate checks.
5. WHILE the Viewer does not hold the turn in turn admission mode, THE Viewer_Page SHALL show the Swipe_Controls as disabled.
6. WHILE a swipe action sent by the Viewer is awaiting its result, THE Viewer_Page SHALL show the Swipe_Controls as disabled.
7. WHILE the Swipe_Night_Theme is active, THE Viewer_Page SHALL show the hint "Drag left or right on the card to swipe." under the phone screen.
8. WHILE the Swipe_Night_Theme is active, THE Viewer_Page SHALL keep the existing drag-to-swipe gesture on the phone screen.
9. WHILE the viewport is narrower than 900px, THE Viewer_Page SHALL show the Swipe_Controls in the Controls tab.
10. WHILE the viewport is 900px or wider, THE Viewer_Page SHALL show the Swipe_Controls under the phone screen.
11. THE Swipe_Controls SHALL each measure at least 44 by 44 CSS pixels.
12. THE Desktop_App SHALL perform Swipe_Controls actions with the existing Device_Adapter swipe capability, adding zero Device_Adapter capabilities.

### Requirement 6: Swipes in the chat stream

**User Story:** As a Viewer waiting my turn, I want each swipe shown in the chat next to the messages, so that I can follow and argue about every decision.

#### Acceptance Criteria

1. WHEN the Room_Server completes a swipe action, THE Room_Server SHALL include the Swipe_Direction, the actor's display name and the swipe path in the action `result` event.
2. THE Room_Server SHALL derive the Swipe_Direction as left or right when the absolute horizontal distance of the swipe path is greater than or equal to the absolute vertical distance, and as up or down otherwise.
3. WHILE the Swipe_Night_Theme is active, THE Chat_Stream SHALL show each swipe action entry as "<name> swiped <Swipe_Direction> · <result>".
4. WHILE the Swipe_Night_Theme is active, THE Chat_Stream SHALL mark right-swipe entries with a green dot and left-swipe entries with a coral dot.
5. THE Chat_Stream SHALL interleave swipe action entries with Chat_Messages in time order.
6. THE Room_Screen SHALL show the same swipe action entries to the Host.

### Requirement 7: Live swipe overlay

**User Story:** As a Viewer or Host, I want the live swipe drawn on the card with the friend's name, so that everyone sees who swiped which way.

#### Acceptance Criteria

1. WHEN the Viewer_Page receives a swipe action `result` event, THE Viewer_Page SHALL draw the Swipe_Overlay along the swipe path with an arrowhead at the end point and a label with the actor's display name.
2. WHEN the Room_Screen receives a swipe action `result` event, THE Room_Screen SHALL draw the Swipe_Overlay on the Phone_Mirror.
3. THE Viewer_Page and the Room_Screen SHALL remove the Swipe_Overlay 3 seconds after drawing the Swipe_Overlay.
4. WHEN a newer swipe action `result` event arrives while a Swipe_Overlay is shown, THE Viewer_Page and the Room_Screen SHALL replace the shown Swipe_Overlay with the newer swipe.
5. THE Viewer_Page SHALL render the actor's display name in the Swipe_Overlay as plain text.
6. THE Room_Screen SHALL draw the Swipe_Overlay with stylesheet classes and contain zero inline `style` attributes, under the existing Host_Renderer Content Security Policy.

### Requirement 8: Swipe night visuals

**User Story:** As a Viewer, I want the room to look like a dating night, so that the theme is obvious at a glance.

#### Acceptance Criteria

1. THE Design_Tokens SHALL define the Coral_Accent `#e8505b` for both light and dark themes.
2. WHILE the Swipe_Night_Theme is active, THE Viewer_Page SHALL use the Coral_Accent for the Swipe_Controls, the selected chat tab indicator and the room title accent.
3. WHILE the Viewer holds the turn, THE Turn_Bar SHALL show "Your turn" in the brand green style under both Room_Themes.
4. WHILE the Room_Theme is `default`, THE Viewer_Page SHALL use zero Coral_Accent styling.
5. WHILE the Swipe_Night_Theme is active, THE Viewer_Page SHALL show the Room_Chat input placeholder "Message the room".

### Requirement 9: Safety nudge and swipe pacing

**User Story:** As a Host, I want the app to keep swipes at human speed, so that the dating account is less likely to be flagged for automated swiping.

#### Acceptance Criteria

1. WHILE the Swipe_Night_Theme is selected and the turn length is below 15 seconds, THE Rules_Editor SHALL show the warning "Dating apps watch for fast, automated swiping. Turns under 15 s could get the account flagged."
2. WHILE the Swipe_Night_Preset is selected, THE Friends_Preview SHALL show the note "Swipe only, 20-second turns and screenshots off keep profiles on the phone and swipes at human speed."
3. WHILE the Swipe_Night_Theme is active, IF a swipe action arrives less than 2 seconds after the previous accepted swipe action in the room, THEN THE Room_Server SHALL reject the swipe action with a rate-limit error and perform no swipe on the phone.
4. WHILE the Swipe_Night_Theme is active, THE Viewer_Page SHALL disable the Swipe_Controls until 2 seconds have passed since the last swipe action `result` event.
5. IF the Room_Server rejects a swipe action, THEN THE Viewer_Page SHALL show the rejection reason next to the Swipe_Controls.

### Requirement 10: Made-up names only

**User Story:** As the app's owner, I want no real dating app names in the product, so that the feature avoids implying an affiliation.

#### Acceptance Criteria

1. THE Host_Renderer, the Viewer_Page, the Room_Server and the Smoke_Run sample data SHALL refer to the dating app as "dating app" or by the made-up name "kindling".
2. THE source files, tests and fixtures added by this feature SHALL contain zero real dating app names.

### Requirement 11: Room vote (optional, later phase)

**User Story:** As a Viewer, I want the whole room to vote on a profile, so that every friend gets a say in each swipe.

#### Acceptance Criteria

1. WHERE the Room_Vote option is enabled, THE Rules_Editor SHALL show a Room vote switch while the Swipe_Night_Theme is selected, with the default value off.
2. WHERE the Room_Vote option is enabled, WHILE Room_Vote is on, THE Viewer_Page Turn_Bar SHALL show "Room vote", a countdown and the current ✕ and ♥ counts.
3. WHERE the Room_Vote option is enabled, WHILE a Room_Vote round is open, THE Room_Server SHALL accept one vote, ✕ or ♥, per Viewer_Key and keep the latest vote from each Viewer.
4. WHERE the Room_Vote option is enabled, WHEN a Room_Vote round's countdown of 20 seconds ends, THE Room_Server SHALL perform Swipe right if ♥ votes outnumber ✕ votes and Swipe left if ✕ votes outnumber ♥ votes.
5. WHERE the Room_Vote option is enabled, IF a Room_Vote round ends with zero votes or a tie, THEN THE Room_Server SHALL perform no swipe and post "Tie, no swipe" to Room_Chat.
6. WHERE the Room_Vote option is enabled, WHEN the Room_Server performs a Room_Vote swipe, THE Room_Server SHALL post the entry "Room swiped <Swipe_Direction> · <♥ count>–<✕ count>" to the Chat_Stream and draw the Swipe_Overlay with the label "Room".
7. WHERE the Room_Vote option is enabled, THE Room_Server SHALL apply the Swipe_Interval to Room_Vote swipes.

### Requirement 12: Verification

**User Story:** As the app's owner, I want the feature tested and compared with the mockups, so that I can trust it after an unattended build.

#### Acceptance Criteria

1. THE project tests SHALL cover the Swipe_Night_Preset values, the Room_Theme fallback, `matchPreset` with Room_Theme, the theme-dependent Reaction_Set, the Swipe_Direction derivation, the Swipe_Interval rejection, the Swipe_Controls swipe paths, the swipe chat wording and the Join_Sheet copy.
2. THE Smoke_Run SHALL capture Viewer_Page screenshots under the Swipe_Night_Theme named after the Reference_Images: `d-m-controls.png` at an iPhone 13 viewport during the Viewer's turn, `d-m-chat.png` at an iPhone 13 viewport while another Viewer holds the turn, `d-m-join.png` at an iPhone 13 viewport with the Join_Sheet open, and `d-d-chat.png` at 1280 by 800.
3. WHEN the feature is complete, THE project test, typecheck, lint and build commands SHALL pass when run through `node`, excluding up to 5 test files that fail in the sandbox with EPERM on `listen` or `spawnSync openssl`, the same baseline as `platform-redesign` Requirement 19.4.
