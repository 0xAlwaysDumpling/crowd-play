# phone-harness

Shared phone control: Rooms, a Coordinator, a Policy_Engine, and pluggable Sharing_Paths on top of a Device_Adapter.

## Implementation language decision

All new components are written in **TypeScript**: the Electron Desktop_App, Room server, Coordinator, Policy_Engine, Sharing_Path manager, and every other new component.

The existing Python spike code (SideTap, WDA client, control_owner) is not rewritten. The SideTap_Adapter wraps it as a separate process boundary: a TypeScript client talks to a Python bridge over a loopback-only interface.

## Layout

| Package | Contents |
| --- | --- |
| `packages/desktop` | Electron Desktop_App |
| `packages/room-server` | Room server |
| `packages/core` | Coordinator, policy, classifier, holds |
| `packages/adapter-contract` | Device_Adapter contract |
| `packages/sidetap-adapter` | SideTap_Adapter (TS client for the Python bridge) |
| `packages/sharing-contract` | SharingProvider contract |
| `packages/sharing` | Sharing_Path manager and provider implementations |
| `packages/credential-store` | Local credential store |

`spikes/` holds the Python spike code and is not modified by this workspace. `.spike/` is ignored.

## Dependency rule

`packages/core` may import only `@phone-harness/adapter-contract` and `@phone-harness/sharing-contract`. It must never import `@phone-harness/sidetap-adapter` or `@phone-harness/sharing` (provider implementations). This is enforced by an ESLint `no-restricted-imports` rule (`eslint.config.js`) and by `npm run check:deps`.

## Commands

```
npm install
npm test          # vitest run
npm run typecheck
npm run lint
npm run check:deps
```

Property tests use fast-check. `vitest.setup.ts` sets the global default to 100 runs (`MIN_PBT_RUNS`); do not lower it.

The shared UI package's shadcn and Base UI dependencies (`@base-ui/react`, `class-variance-authority`, `clsx`, `tailwind-merge`, and their transitive dependencies) are vendored directly into `node_modules` because the machine they were added on has no access to the npm registry. They are declared in `packages/ui/package.json` and pinned in `package-lock.json` as usual, so running `npm install` once on a networked machine materialises the same tree from the lockfile.

## Screenshots (Smoke_Run)

The Smoke_Run can capture the Host app and the friends' page with sample data, named after the mockups in `phone-design-1/img` (`live-1440.png`, `s1-device.png`, `v-m-strip.png`, ...) so each pair can be compared side by side. It needs no phone, Xcode or sharing provider: the Host window talks to `SampleHost` instead of the AppController, and the friends' page is the built viewer served by a real Room server with a fake phone (`packages/desktop/src/main/smoke/`). Run Electron directly:

```
node packages/desktop/build.mjs
PHONE_HARNESS_SMOKE=1 PHONE_HARNESS_SMOKE_SHOTS=/tmp/ph-shots PHONE_HARNESS_DATA_DIR=/tmp/ph-shots-data \
  node_modules/.bin/electron packages/desktop/dist/main.cjs
```

It prints a JSON report (each file with its pixel size, and any page errors) and quits. Shots render offscreen at scale factor 1, so their sizes match the mockups on a Retina Mac too. Sample data is only used when both `PHONE_HARNESS_SMOKE=1` and `PHONE_HARNESS_SMOKE_SHOTS` are set; `PHONE_HARNESS_SMOKE=1` alone runs the plain smoke check against the real controller.
