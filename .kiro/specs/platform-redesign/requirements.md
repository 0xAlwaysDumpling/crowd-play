# Requirements Document

## Introduction

This feature implements the Phone Harness platform redesign described in `~/Downloads/phone-design-1` (design board `index.html`, host prototype `prototype.html`, friends' page prototype `viewer-prototype.html`, reference screenshots in `img/`, and the `rubik.woff2` font). The redesign covers all five build steps on the design board:

1. Shell and tokens: sidebar navigation, live status block, page toolbars, surface tokens, and a native macOS title bar.
2. Room screen with a live phone mirror for the Host.
3. Setup as a three-step stepper with sub-steps, with room rules set in Step 3 and editable from the Room screen.
4. Settings regrouped into AI, Appearance and About, saved on change.
5. Friends' page reworked phone-first, with room chat and browser-side screenshots.

The Host renderer in `packages/desktop/renderer` moves from plain JavaScript to React with shadcn components, sharing components and design tokens with `packages/viewer`. The existing renderer Content Security Policy stays in force. The current History view is kept and restyled into the new shell. Behaviour, states and actions of the existing flows are preserved unless a requirement below changes them.

This feature amends Requirement 12.4 of the `shared-phone-control` spec ("THE Room SHALL show Viewers the phone's current screen only, and SHALL not offer independent app sessions from historical screenshots"). The amendment is stated in Requirement 14: the Room server still serves only the current screen and offers no route for past screenshots, while a Viewer's browser may keep its own captures of the current screen when the Host allows it.

## Glossary

- **Desktop_App**: The Electron Host application in `packages/desktop`, comprising the main process, the preload bridge and the Host_Renderer.
- **Host_Renderer**: The Host user interface rendered in the Desktop_App window, located in `packages/desktop/renderer`.
- **Viewer_Page**: The friends' room page served by the Room_Server and built from `packages/viewer`.
- **Room_Server**: The HTTP server in `packages/room-server` that serves the Viewer_Page, the event stream and the Viewer routes.
- **Event_Stream**: The existing server-sent events connection from the Room_Server to each Viewer.
- **Shared_UI**: The React components and design tokens used by both the Host_Renderer and the Viewer_Page.
- **Design_Tokens**: The named colour, surface, radius, spacing and type values of the redesign: Rubik Variable type, the shadcn zinc palette, a page ground, a raised panel surface, a sunken fill surface, and the brand green used only for live or done states.
- **Host**: The person running the Desktop_App and sharing a phone.
- **Viewer**: A friend who opens the Viewer_Page through the room link.
- **Viewer_Key**: The per-Viewer credential the Room_Server already issues and checks on Viewer routes.
- **Sidebar**: The left navigation column of the Host_Renderer containing the brand, the navigation items, the Status_Block and the footer.
- **Icon_Rail**: The collapsed 60px form of the Sidebar showing icons and status dots without labels.
- **Status_Block**: The Sidebar section showing Phone, Sharing and AI status, each as a coloured dot and a word.
- **Toolbar**: The draggable bar at the top of each Host_Renderer page holding the page title and the page actions.
- **Room_Screen**: The Host_Renderer page shown while a room is live.
- **Phone_Mirror**: The image of the phone's latest screen frame shown on the Room_Screen.
- **Latest_Frame_Call**: The new preload bridge call that returns the most recent frame from the active Device_Adapter's `frames()` source.
- **Device_Adapter**: The existing phone adapter abstraction (`packages/adapter-contract`) implemented by the iPhone and Android adapters.
- **Phone_Platform**: The kind of phone the Host shares: iPhone or Android, stored as the `phonePlatform` setting.
- **Setup_Flow**: The Host_Renderer pages for hosting a room: Step 1 Connect your phone (sub-steps Phone type, Apple signing, Connect and check), Step 2 Go online, Step 3 Rules and start.
- **Stepper**: The fixed list on the left of the Setup_Flow showing the three steps, their state and the Step 1 sub-steps.
- **Setup_Preview**: The right-hand column of the Setup_Flow that shows a phone preview, sharing map, signing help or the friends' preview, depending on the step.
- **Room_Rules**: The Host's room settings: admission mode (take turns or anyone, any time), turn length, allowed actions, proof visibility, AI access, Screenshot_Permission and Chat_Mute.
- **Rules_Preset**: A named set of Room_Rules values the Host can apply in one click: Game night, Free for all, Show and tell.
- **Rules_Editor**: The Room_Rules panel opened by Edit rules on the Room_Screen.
- **Friends_Preview**: The Setup_Preview in Step 3 that shows what the Viewer_Page will offer under the current Room_Rules.
- **Settings_Page**: The Host_Renderer Settings page with the AI, Appearance and About sections.
- **AI_Accounts**: The Claude subscription, ChatGPT subscription and API key connections the Desktop_App already supports.
- **History_View**: The existing Host_Renderer view listing past Proof_Records through the `proofHistory` call.
- **Proof_Record**: As defined in the `shared-phone-control` spec: before and after screenshots, action description, timestamp and Action_Result for one action.
- **Room_Chat**: Text messages and quick reactions exchanged by Viewers and the Host in a live room.
- **Chat_Message**: One Room_Chat entry: sender display name, timestamp, and either text or a reaction.
- **Chat_Mute**: The Room_Rules switch that turns Room_Chat off for Viewers.
- **Screenshot_Permission**: The Room_Rules switch "Friends can save screenshots".
- **Viewer_Shot**: An image of the current Phone_Mirror frame captured and kept in one Viewer's browser.
- **Shots_Tab**: The Viewer_Page section listing the Viewer_Shots on that device.
- **Breakpoint**: A window width threshold at which the Host_Renderer layout changes: 1240px, 1100px, 980px and 760px.
- **Smoke_Run**: The existing automated run that launches the app with sample data and captures screenshots.
- **Reference_Images**: The PNG files in `~/Downloads/phone-design-1/img`.

## Requirements

### Requirement 1: React and shadcn Host renderer

**User Story:** As a maintainer, I want the Host_Renderer built with the same React and shadcn stack as the Viewer_Page, so that both surfaces share components and tokens.

#### Acceptance Criteria

1. THE Host_Renderer SHALL be implemented as a React application using shadcn components.
2. THE Host_Renderer and the Viewer_Page SHALL import Design_Tokens and Shared_UI components from one shared source.
3. THE Desktop_App build SHALL bundle the Host_Renderer into static files that the Desktop_App window loads from disk.
4. THE Host_Renderer SHALL run under the existing Content Security Policy `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'`.
5. THE Host_Renderer SHALL express all styling through stylesheet classes and contain zero inline `style` attributes.
6. THE Host_Renderer SHALL reach the main process only through the existing preload bridge and the Latest_Frame_Call.
7. THE Host_Renderer SHALL keep every view state and action of the current `app.js` renderer that no other requirement in this document removes or moves.

### Requirement 2: Design tokens and typography

**User Story:** As a Host, I want the app to look like one consistent desktop app, so that sections read as clear groups.

#### Acceptance Criteria

1. THE Shared_UI SHALL use the Rubik Variable font bundled with the app as the default typeface.
2. THE Design_Tokens SHALL define a page ground surface, a raised panel surface and a sunken fill surface for both light and dark themes.
3. THE Shared_UI SHALL use the brand green `#32d15a` only for live and done states.
4. THE Shared_UI SHALL use the shadcn zinc palette for neutral colours.
5. WHERE the Host selects System, Light or Dark in the Appearance section, THE Host_Renderer SHALL apply the selected theme.

### Requirement 3: Shell, sidebar and window

**User Story:** As a Host, I want labelled navigation and a native window, so that I always know where I am and how to get elsewhere.

#### Acceptance Criteria

1. THE Host_Renderer SHALL show the Sidebar with the brand, and labelled navigation items Room, History and Settings.
2. WHILE a room is live, THE Sidebar SHALL show a Live badge on the Room navigation item.
3. THE Sidebar SHALL show a Join a room item and a theme toggle in the Sidebar footer.
4. THE Host_Renderer SHALL mark the navigation item of the current page as current.
5. THE Host_Renderer SHALL show one Toolbar per page containing the page title and the page actions.
6. THE Desktop_App window SHALL use the hidden-inset macOS title bar, with the Sidebar extending under the window controls.
7. THE Toolbar SHALL act as a window drag region, and the Toolbar's buttons and inputs SHALL remain clickable.
8. THE Desktop_App window SHALL have a minimum width of 760px.
9. THE Host_Renderer SHALL replace the bottom status bar, the unlabelled header icons, the Back buttons and the logo-as-Home control with the Sidebar.

### Requirement 4: Live status block

**User Story:** As a Host, I want Phone, Sharing and AI status always visible, so that I can spot and fix problems from any page.

#### Acceptance Criteria

1. THE Status_Block SHALL show one entry each for Phone, Sharing and AI, each with a status dot and a status word.
2. THE Status_Block SHALL colour each dot as ok, waiting or off according to the current state of the corresponding subsystem.
3. WHEN the phone is connected and ready, THE Status_Block SHALL show the phone's name as the Phone status word.
4. WHEN sharing is ready, THE Status_Block SHALL show the sharing provider name as the Sharing status word.
5. WHEN no AI_Account is connected, THE Status_Block SHALL show "Connect" as the AI status word.
6. WHEN the Host clicks a Status_Block entry, THE Host_Renderer SHALL navigate to the screen where that subsystem is set up or fixed.

### Requirement 5: Room screen layout and controls

**User Story:** As a Host, I want the live room on one screen with the phone in view, so that I can watch and act without scrolling.

#### Acceptance Criteria

1. WHILE a room is live, THE Room_Screen SHALL show the Phone_Mirror in a left column and the Invite friends, Room rules and Activity panels in a right column.
2. THE Room_Screen Toolbar SHALL contain the Room title, a Live pill, the time since the room started, an End room button and a STOP button.
3. THE Room_Screen SHALL show the End room button and the STOP button fully visible and clickable at window sizes down to 760px wide and 600px tall.
4. THE Room_Screen SHALL show the Take control, Look again and Reconnect actions in one row of tools under the Phone_Mirror.
5. THE Room_Screen SHALL show, under the Phone_Mirror, the phone name, the age of the shown frame, and the current control state.
6. THE Invite friends panel SHALL show the room link with Copy link and Open buttons.
7. THE Invite friends panel SHALL show the number of Viewers present, the Viewer holding the current turn with the remaining turn time as a bar, and the sharing provider with its passed-check count.
8. THE Invite friends panel SHALL list the present Viewers by display name, marking the current turn holder and the next Viewer in line.
9. THE Activity panel SHALL list recent actions with the actor, the action, the Action_Result, the duration and the time since the action, and SHALL offer an All history button that opens the History_View.
10. WHEN the Host presses STOP, THE Desktop_App SHALL perform the existing STOP behaviour.
11. WHEN the Host presses End room, THE Desktop_App SHALL perform the existing end-room behaviour.

### Requirement 6: Host phone mirror

**User Story:** As a Host, I want to see the phone on screen while the room runs, so that I know what friends are doing.

#### Acceptance Criteria

1. THE preload bridge SHALL expose the Latest_Frame_Call to the Host_Renderer.
2. WHEN the Host_Renderer invokes the Latest_Frame_Call while a Device_Adapter is active, THE Desktop_App SHALL return the most recent frame from the Device_Adapter's `frames()` source as image data with its capture time.
3. IF the Host_Renderer invokes the Latest_Frame_Call while no frame is available, THEN THE Desktop_App SHALL return an empty result without raising an error.
4. WHILE a room is live, THE Room_Screen SHALL refresh the Phone_Mirror from the Latest_Frame_Call at least once per second.
5. THE Room_Screen SHALL render the Phone_Mirror as a `data:` image allowed by the existing Content Security Policy.
6. THE Room_Screen SHALL size the Phone_Mirror from the window height, so that the Phone_Mirror and the row of tools fit in the window without scrolling.
7. IF the newest frame is older than 5 seconds, THEN THE Room_Screen SHALL show the frame age as a warning state under the Phone_Mirror.

### Requirement 7: Room rules model

**User Story:** As a Host, I want room rules to belong to the room, so that I can set them before starting and change them while it runs.

#### Acceptance Criteria

1. THE Room_Rules SHALL comprise admission mode, turn length, allowed actions, proof visibility, AI access, Screenshot_Permission and Chat_Mute.
2. THE Desktop_App SHALL default Screenshot_Permission to off.
3. THE Desktop_App SHALL default Chat_Mute to off.
4. IF a stored Screenshot_Permission or Chat_Mute value is not a boolean, THEN THE Desktop_App SHALL use the default value for that field.
5. WHEN the Host changes a Room_Rules value, THE Desktop_App SHALL persist the value through `updateSettings`, so that the next room starts with the changed Room_Rules.
6. WHILE a room is live, WHEN the Host changes a Room_Rules value, THE Desktop_App SHALL apply the new value to the live room within 1 second.
7. THE Room_Rules editor SHALL accept turn lengths from 5 to 600 seconds.
8. IF the Host enters a turn length outside 5 to 600 seconds, THEN THE Room_Rules editor SHALL show a validation message and keep the last valid turn length.
9. WHILE no AI_Account is connected, THE Room_Rules editor SHALL show the Ask the AI action as unavailable and offer a Connect AI button.

### Requirement 8: Setup stepper and Steps 1 and 2

**User Story:** As a Host, I want setup as a clear three-step flow, so that I always see where I am and what to do next.

#### Acceptance Criteria

1. THE Setup_Flow SHALL show the Stepper with the steps Connect your phone, Go online and Start the room, each with a one-line status.
2. THE Stepper SHALL mark each step as done, current or upcoming, and THE Toolbar SHALL show "Step N of 3" for the current step.
3. WHILE Step 1 is current, THE Stepper SHALL show the sub-steps Phone type, Apple signing and Connect and check, marking each as done, current or upcoming.
4. THE Stepper SHALL show upcoming steps in a neutral style without a warning-coloured "Not checked" pill.
5. THE Phone type sub-step SHALL offer iPhone and Android as two selectable cards, each listing what that platform needs.
6. WHERE the Phone_Platform is iPhone, THE Apple signing sub-step SHALL list the signing teams found on the Mac as a radio list with each team's ID and expiry, offer an Enter a Team ID option, and prefill a suggested runner bundle ID.
7. WHERE the Phone_Platform is iPhone, THE Apple signing sub-step SHALL show the help for creating an Apple development account in the Setup_Preview.
8. WHERE the Phone_Platform is Android, THE Setup_Flow SHALL skip the Apple signing sub-step.
9. THE Connect and check sub-step SHALL show the checks as a list, with the current check's how-to instructions shown directly under that check.
10. THE Connect and check sub-step SHALL keep the existing automatic check cadence and offer a Check now button.
11. THE Go online step SHALL show the saved ngrok tokens, a field to paste a new token, and the sharing checks as a list with a passed-check count and a Check again button.
12. THE Go online step SHALL show in the Setup_Preview a map in which friends' browsers reach the room page over a public HTTPS link and the phone stays connected to the Mac by cable.
13. WHILE Step 1 is current, THE Setup_Preview SHALL show a phone preview stating what the Setup_Flow is waiting for.
14. THE Setup_Flow SHALL keep the existing setup states, checks and actions.

### Requirement 9: Step 3 rules and start

**User Story:** As a Host, I want to set room rules right before I start, with a preview of what friends will see, so that I start the room I intend.

#### Acceptance Criteria

1. THE Start the room step SHALL show the Room_Rules editor with the Rules_Presets Game night, Free for all and Show and tell.
2. WHEN the Host selects a Rules_Preset, THE Room_Rules editor SHALL set the Room_Rules values defined by that Rules_Preset and mark that Rules_Preset as selected.
3. WHEN the Host changes a Room_Rules value so that the values no longer match the selected Rules_Preset, THE Room_Rules editor SHALL clear the Rules_Preset selection.
4. THE Room_Rules editor SHALL present admission mode and proof visibility as segmented controls, allowed actions as chips, turn length as a number field in seconds, and Screenshot_Permission, Chat_Mute and AI access as switches.
5. THE Start the room step SHALL show the Friends_Preview in the Setup_Preview.
6. WHEN the Host changes a Room_Rules value, THE Friends_Preview SHALL update to reflect the new value within 500 ms.
7. THE Start the room step SHALL show the readiness of the phone and sharing and a Start room button.
8. WHEN the Host presses Start room, THE Desktop_App SHALL start the room with the current Room_Rules.

### Requirement 10: Edit rules in the Room

**User Story:** As a Host, I want to change room rules from the Room screen, so that I never leave the room to change them.

#### Acceptance Criteria

1. WHILE the Rules_Editor is closed, THE Room_Screen Room rules panel SHALL summarise the current Room_Rules as pills and offer an Edit rules button.
2. WHEN the Host presses Edit rules, THE Room_Screen SHALL open the Rules_Editor in place of the summary with the same controls as the Start the room step.
3. WHILE the Rules_Editor is open, THE Rules_Editor SHALL show "Changes apply right away" and a Done button.
4. WHEN the Host presses Done, THE Room_Screen SHALL close the Rules_Editor and show the updated summary.

### Requirement 11: Settings page

**User Story:** As a Host, I want Settings grouped and saved as I go, so that I can find options and never lose a change.

#### Acceptance Criteria

1. THE Settings_Page SHALL contain the sections AI, Appearance and About, with a section navigation list.
2. THE Settings_Page SHALL present each setting as a row with the label and description on the left and the control on the right.
3. THE Settings_Page SHALL exclude the Room_Rules controls and show a notice that room rules are set when starting a room and changed from the Room_Screen.
4. WHEN the Host changes a setting on the Settings_Page, THE Desktop_App SHALL save the change through `updateSettings` within 1 second.
5. THE Settings_Page SHALL show "Changes save automatically" in the Toolbar in place of a Save button.
6. IF saving a setting fails, THEN THE Settings_Page SHALL show an error message next to that setting and restore the last saved value.
7. THE Appearance section SHALL offer the theme as a segmented control with System, Light and Dark.
8. THE About section SHALL show the app version and the existing stated-limits text.

### Requirement 12: AI accounts in Settings

**User Story:** As a Host, I want AI accounts in one labelled place, so that I can find and connect them without hunting for an icon.

#### Acceptance Criteria

1. THE AI section SHALL list the Claude subscription, ChatGPT subscription and API key AI_Accounts, each with its connection status and a Connect, Add key or Disconnect button.
2. THE AI section SHALL show the "Let friends ask the AI" switch.
3. WHEN the Host presses Connect or Add key for an AI_Account, THE Desktop_App SHALL run the existing connection flow for that AI_Account.
4. THE Host_Renderer SHALL replace the unlabelled plug-icon dialog with the AI section and the AI entry of the Status_Block.
5. THE Host_Renderer help text SHALL refer to AI_Accounts by the Settings AI section name.

### Requirement 13: History view

**User Story:** As a Host, I want the existing History view in the new shell, so that past actions look consistent with the rest of the app.

#### Acceptance Criteria

1. WHEN the Host selects History in the Sidebar, THE Host_Renderer SHALL show the History_View inside the shell with its own Toolbar.
2. THE History_View SHALL list Proof_Records from the existing `proofHistory` call in panels styled with the Design_Tokens.
3. THE History_View SHALL keep the existing information and actions of the current History view.

### Requirement 14: Viewer screenshots and limits text

**User Story:** As a Viewer, I want to save screenshots of the phone screen in my browser, so that I can keep moments from the room when the Host allows it.

#### Acceptance Criteria

1. WHERE Screenshot_Permission is on, THE Viewer_Page SHALL show a Save a screenshot button over the phone screen.
2. WHEN the Viewer presses Save a screenshot, THE Viewer_Page SHALL capture the currently shown frame as a Viewer_Shot in the browser, add the Viewer_Shot to the Shots_Tab and show a "Screenshot saved" notice with a Save button.
3. THE Viewer_Page SHALL keep Viewer_Shots in browser memory on that device only, and THE Room_Server SHALL receive and store zero Viewer_Shot images.
4. THE Shots_Tab SHALL list the Viewer_Shots with capture time, offer a per-shot save to the device and a Save all button, and state that shots stay in the browser until saved or the page is left.
5. WHEN a Viewer saves a Viewer_Shot, THE Room_Server SHALL post a "saved a screenshot" entry with that Viewer's display name to Room_Chat.
6. WHILE Screenshot_Permission is off, THE Viewer_Page SHALL hide the Save a screenshot button and the Shots_Tab.
7. THE Room_Server SHALL serve the current screen only and expose zero routes for past screenshots or past frames.
8. THE Desktop_App stated-limits text SHALL state that friends see the current screen only and, when the Host turns on Screenshot_Permission, friends can keep their own copies of the current screen.
9. THE `shared-phone-control` Requirement 12.4 SHALL be read as amended by criteria 3, 7 and 8 of this requirement.

### Requirement 15: Room chat server

**User Story:** As a Viewer, I want to chat with the room, so that friends can coordinate and react while someone plays.

#### Acceptance Criteria

1. THE Room_Server SHALL accept Chat_Messages on `POST /r/<token>/chat`.
2. IF a chat request lacks a valid Viewer_Key for the room, THEN THE Room_Server SHALL reject the request with an authorisation error and post no Chat_Message.
3. IF a chat message's text exceeds 300 characters or is empty after trimming, THEN THE Room_Server SHALL reject the request with a validation error.
4. IF a Viewer sends a second Chat_Message within 1 second of that Viewer's previous accepted Chat_Message, THEN THE Room_Server SHALL reject the request with a rate-limit error.
5. WHILE Chat_Mute is on, THE Room_Server SHALL reject Viewer chat requests with a chat-muted error.
6. WHEN the Room_Server accepts a Chat_Message, THE Room_Server SHALL send a `chat` event on the Event_Stream to every connected Viewer and to the Host_Renderer.
7. THE Room_Server SHALL keep the last 100 Chat_Messages of the room in memory and write zero Chat_Messages to disk.
8. WHEN a Viewer connects to the Event_Stream, THE Room_Server SHALL send the stored Chat_Messages to that Viewer.
9. WHEN the room ends, THE Room_Server SHALL discard all stored Chat_Messages.
10. THE Room_Server SHALL attach to each Chat_Message the sender's display name as recorded for the Viewer_Key, ignoring any name supplied in the request body.
11. THE Room_Server SHALL accept a reaction Chat_Message only when the reaction is one of the supported reactions 😂, 👏, 😱 and 🔥.

### Requirement 16: Room chat display

**User Story:** As a Viewer or Host, I want chat and phone actions in one stream, so that I can follow what is happening in one place.

#### Acceptance Criteria

1. THE Viewer_Page SHALL render Chat_Message text as plain text, with zero HTML or markup interpreted.
2. THE Viewer_Page chat stream SHALL interleave Chat_Messages and phone action entries in time order, showing each action entry as "<name> <action> · <result>".
3. THE Viewer_Page SHALL show the reaction buttons 😂, 👏, 😱 and 🔥 above the chat input.
4. THE Viewer_Page SHALL show the Viewer's own Chat_Messages aligned as the Viewer's messages.
5. WHILE the Chat tab is not shown, THE Viewer_Page SHALL show the count of unread Chat_Messages on the Chat tab.
6. WHILE Chat_Mute is on, THE Viewer_Page SHALL disable the chat input and reaction buttons and state that the Host turned chat off.
7. IF the Room_Server rejects a Chat_Message, THEN THE Viewer_Page SHALL keep the typed text and show the rejection reason.
8. THE Room_Screen SHALL show the same Room_Chat stream to the Host.

### Requirement 17: Friends' page, phone-first layout

**User Story:** As a Viewer on a phone, I want the room page to fit my screen, so that the controls are reachable without scrolling.

#### Acceptance Criteria

1. WHEN a Viewer opens the Viewer_Page, THE Viewer_Page SHALL show a join sheet asking for a display name, with the number of Viewers present and the Room_Rules summary.
2. WHEN the Viewer submits a display name, THE Viewer_Page SHALL join the room with that name through the existing join route.
3. THE Viewer_Page SHALL show a top bar with the phone name, a Live pill and the avatars of present Viewers.
4. THE Viewer_Page SHALL show a turn bar with the turn holder, the remaining time as a bar and a countdown, and SHALL show "You're next" when the Viewer is next in line.
5. WHILE the Viewer holds the turn, THE Viewer_Page turn bar SHALL show "Your turn" in the brand green style.
6. WHILE the viewport is narrower than 900px, THE Viewer_Page SHALL give the phone screen the remaining height and show a bottom tab bar switching between Controls, Chat and Shots.
7. WHILE the viewport is 900px or wider, THE Viewer_Page SHALL show the type box under the phone screen and Chat and Shots as tabs in a side panel.
8. THE Viewer_Page SHALL combine typing into the phone and Ask the AI in one input with a mode toggle.
9. WHILE AI access is off in the Room_Rules, THE Viewer_Page SHALL hide the Ask the AI toggle.
10. THE Viewer_Page SHALL size every tap target to at least 44 by 44 CSS pixels.
11. THE Viewer_Page SHALL set every text input font size to at least 16px.
12. THE Viewer_Page SHALL replace the separate activity list with the combined chat stream.
13. THE Viewer_Page SHALL keep the existing tap, swipe, type, Ask the AI and Look again behaviour.

### Requirement 18: Responsive Host layout

**User Story:** As a Host, I want the layout to use the window width I have, so that no space is wasted and nothing is cut off.

#### Acceptance Criteria

1. WHILE the window is 1240px wide or wider, THE Host_Renderer SHALL show the full Sidebar, the Setup_Flow in three columns (Stepper, task, Setup_Preview) and the Room_Screen Phone_Mirror column at 380px wide.
2. WHILE the window is from 1100px to less than 1240px wide, THE Setup_Flow SHALL hide the Setup_Preview and keep the Stepper and task columns.
3. WHILE the window is from 980px to less than 1100px wide, THE Host_Renderer SHALL show the Icon_Rail with status dots in place of the full Sidebar.
4. WHILE the window is from 980px to less than 1100px wide, THE Room_Screen SHALL narrow the Phone_Mirror column to 300px and stack the row of tools.
5. WHILE the window is from 760px to less than 980px wide, THE Host_Renderer SHALL show the Stepper and the Settings_Page section navigation as a horizontal row above the content and lay out the content in one column.
6. THE Host_Renderer content SHALL fill the available window width, with zero fixed-width centred column narrower than the window.
7. WHILE the Icon_Rail is shown, THE Icon_Rail SHALL show each navigation item's label as a tooltip on hover.

### Requirement 19: Visual verification

**User Story:** As the app's owner, I want the built app compared with the mockups, so that I can confirm it matches the design.

#### Acceptance Criteria

1. THE Smoke_Run SHALL capture Host_Renderer screenshots of the Room_Screen in dark and light themes at 1440 by 900, the Room_Screen at 1000 by 700, each Setup_Flow screen at 1440 by 900, the Start the room step at 1000 by 700, the Rules_Editor open, and the Settings_Page at 1440 by 900 and 1000 by 700.
2. THE Smoke_Run SHALL capture Viewer_Page screenshots at an iPhone 13 viewport for the Controls, Chat, Shots and join states, and at a desktop viewport for the Chat and Shots states.
3. THE Smoke_Run SHALL name each captured screenshot after the matching Reference_Image, so that each pair can be compared side by side.
4. WHEN the redesign is complete, THE project test, typecheck and lint commands SHALL pass, excluding the 5 test files that fail in the sandbox with EPERM on `listen` or `spawnSync openssl`.
