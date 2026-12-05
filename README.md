# Phone Harness: Crowd Play

**Twitch Plays, for a real phone.** Plug in your phone, connect your own AI subscription, and open a room that your friends can join from any browser. They take turns tapping, swiping and typing on your phone, ask the AI to do things for them, and chat while everyone watches.

![Phone Harness: the Host app and the friends' page](media/hackathon/phone-harness-cover.png)

Built for the Kiro hackathon. The Kiro specs that drove the work are in [`.kiro/specs`](.kiro/specs), and the version submitted for judging is on the [`kiroween-26`](https://github.com/0xAlwaysDumpling/crowd-play/tree/kiroween-26) branch.

## Inspiration

Over the last couple of months there has been a lot of work, and a lot of releases, on using LLMs to control physical devices. What started as a playground for automating and controlling my spare phone became a Twitch Plays app that my friends and I use to do things together on a shared device.

## What it does

- **Connect your physical phone locally.** iPhone (through a signed control runner, with optional [Argent](https://argent.swmansion.com/) control) or Android (over USB debugging, with scrcpy video).
- **Connect your own AI subscription.** Claude, ChatGPT, Antigravity, Grok, OpenCode Zen, OpenRouter, a local model, or an API key.
- **Host a room publicly** so you and your friends can control the device. You get a link through ngrok, Tailscale Funnel, Cloudflare Tunnel or localhost.run. Only the room page is shared, never the phone connection.
- **Built-in chat and a group view of every action.** Everyone sees who tapped what, what the AI did, and the result.
- **Room rules.** Take turns or play free-for-all. Choose the turn length, the allowed actions, and how much of each screenshot friends see. You can also keep the AI inside one app and limit what it may do.

## Screenshots

### Host app (macOS)

| Connect your phone | Go online |
| --- | --- |
| ![Connect your phone](media/hackathon/01-host-connect-phone.png) | ![Go online](media/hackathon/03-host-go-online.png) |
| **Room rules** | **Live room** |
| ![Room rules](media/hackathon/04-host-room-rules-ai.png) | ![Live room](media/hackathon/05-host-live-room.png) |
| **Chat and AI asks** | **Connect your AI** |
| ![Chat and AI asks](media/hackathon/06-host-room-chat-ai.png) | ![Connect your AI](media/hackathon/07-host-connect-ai.png) |

### Friends' page (any browser)

| Join | Your turn | Ask the AI | Chat |
| --- | --- | --- | --- |
| ![Join](media/hackathon/10-friend-join.png) | ![Your turn](media/hackathon/11-friend-your-turn.png) | ![Ask the AI](media/hackathon/12-friend-ask-ai.png) | ![Chat](media/hackathon/14-friend-chat-ai.png) |

More captures are in [`media/hackathon`](media/hackathon).

## How we built it

- **Kiro IDE and Kiro CLI.** Spec-driven development: requirements, design and tasks in [`.kiro/specs`](.kiro/specs), with property-based tests tied to each spec.
- **Claude Design** for the UI design.
- Phone control and sharing build on [SideTap](https://github.com/ucsandman/SideTap), [WebDriverAgent](https://github.com/appium/WebDriverAgent), a phone agent harness library, [Argent](https://argent.swmansion.com/), [scrcpy](https://github.com/Genymobile/scrcpy), [ngrok](https://ngrok.com/), [Tailscale Funnel](https://tailscale.com/kb/1223/funnel), [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) and [localhost.run](https://localhost.run/).
- TypeScript throughout: an Electron Host app, a Room server, and a React friends' page. The SideTap bridge is Python.

## Challenges we ran into

1. **Connecting to a physical device has limits.** iPhone needs the Apple developer setup (signing a control runner). Android has some performance issues.
2. **Hosting publicly takes setup.** Tailscale is annoying to set up, and ngrok and localhost.run are not free.
3. **Latency.** There is a gap between what happens on the phone and what is broadcast to friends.
4. **AI to phone control is tricky.**

## Accomplishments that we're proud of

It works as a good base for phone automation, and it doesn't have to be group play.

## What we learned

- Hosting publicly costs money even on your own machines (ngrok, localhost.run), and it isn't straightforward.
- Agents are pretty good with screenshots plus actions.

## What's next for Crowd Play

Preset rules and controls for specific apps will make it more fun. Letting the room pick the app being crowd-played, and building integrations for it, will make it run smoother. Next up is games like Clash of Clans.

---

## Running it

Requirements: macOS, Node.js 22 or later, and either Xcode (iPhone) or a USB cable with USB debugging turned on (Android).

```
npm install
npm run start:desktop   # build and launch the Host app
```

The Host app walks you through connecting the phone, going online and setting the room rules. Friends open the link in any browser; they install nothing.

## Development

```
npm test              # vitest
npm run typecheck
npm run lint
npm run check:deps
```

Property tests use fast-check. `vitest.setup.ts` sets the global default to 100 runs (`MIN_PBT_RUNS`); do not lower it.

### Layout

| Package | Contents |
| --- | --- |
| `packages/desktop` | Electron Host app |
| `packages/viewer` | Friends' page (React) |
| `packages/room-server` | Room server |
| `packages/core` | Coordinator, policy, classifier, holds |
| `packages/adapter-contract` | Device adapter contract |
| `packages/sidetap-adapter` | iPhone adapter (TypeScript client for the Python SideTap bridge) |
| `packages/argent-adapter` | Experimental, optional Argent control for iPhone taps, swipes, and typing, wrapping SideTap |
| `packages/android-adapter` | Android adapter (adb input, scrcpy video) |
| `packages/sharing-contract` | Sharing provider contract |
| `packages/sharing` | Sharing providers: ngrok, Tailscale Funnel, Cloudflare Tunnel, localhost.run |
| `packages/credential-store` | Local, encrypted credential store |

`spikes/` holds the original Python spike code. `.spike/` is local scratch space and is ignored.

### Dependency rule

`packages/core` may import only `@phone-harness/adapter-contract` and `@phone-harness/sharing-contract`. It must never import `@phone-harness/sidetap-adapter` or `@phone-harness/sharing` (provider implementations). An ESLint `no-restricted-imports` rule (`eslint.config.js`) and `npm run check:deps` enforce this.

### iPhone control through Argent (experimental)

Argent is optional and experimental; SideTap stays the default. During iPhone setup, on the Connect pane, the Host can choose what sends taps, swipes, and typing: SideTap (default) or Argent. With Argent, `ArgentControlAdapter` wraps the SideTap_Adapter: SideTap still provides the screen, live frames, ownership, and STOP, and Argent's on-device runner sends the input.

- Argent comes from the pinned `@swmansion/argent` dependency, loaded on first use through its SDK (`@swmansion/argent/client`). The SDK starts a tool-server on 127.0.0.1 with the `node` on PATH (Node 22.18 or later), so start the app from a shell where that `node` is found.
- The adapter registers SpringBoard as Argent's app under automation. That makes gestures land on whatever is on screen, Home screen included; registering any other app would make Argent bring that app back to the front before each gesture.
- The first command builds and installs the "Argent Runner" app on the phone, which takes a few minutes. With a free Apple team its signature lasts about 7 days and Argent re-signs it on the next command.
- Only one Argent tool-server may drive a phone. A second one (for example a global `argent` install used by an editor agent) starts its own runner, and the two kill each other's runner. Stop the other one (`argent server stop`) while a room uses Argent.
- Calls send the Argent session `phone-harness`, so another session on the same tool-server cannot claim the phone during a room.
