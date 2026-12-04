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

The Viewer's shadcn and Base UI dependencies (`@base-ui/react`, `class-variance-authority`, `clsx`, `tailwind-merge`, and their transitive dependencies) are vendored directly into `node_modules` because the machine they were added on has no access to the npm registry. They are declared in `packages/viewer/package.json` and pinned in `package-lock.json` as usual, so running `npm install` once on a networked machine materialises the same tree from the lockfile.
