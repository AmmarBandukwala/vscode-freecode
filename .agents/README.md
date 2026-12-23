# Agent Guide — VS Code Solution Map

This folder is the working guide for reworking this solution. Start here, then open the map page for the area you are touching. Each page in [`map/`](map/) is an inventory of one area: what lives where, how it is wired, what depends on it, and what is dangerous to change.

**Repo status (verified 2026-12-22):** clean, up-to-date clone of `microsoft/vscode` main at `b282b1ac7d9`, no local commits. Everything — including the Copilot/Agents-era code (`src/vs/sessions`, `chat`, `agentHost`, `build/next`, `copilot_shim`, …) — is upstream code, not fork code. Treat upstream as the base and keep our diffs rebase-friendly.

## Map pages

| Page | Area | One-liner |
|---|---|---|
| [01 · Entry points & processes](map/01-entry-points-and-processes.md) | `src/*.ts`, `src/vs/code`, `src/vs/server`, `cli/`, `remote/`, `scripts/code*` | Boot sequences and the OS process model; every child process starts via `src/bootstrap-fork.ts` + `VSCODE_ESM_ENTRYPOINT`. |
| [02 · base](map/02-base.md) | `src/vs/base`, `src/vs/nls.ts`, `src/vs/amdX.ts` | Dependency-free foundation: events, cancellation, disposables, observables, URI, DOM utils, UI widgets. |
| [03 · platform](map/03-platform.md) | `src/vs/platform` (112 modules) | Cross-process services: DI container, registry, IPC, files, storage, config, extensions, remote, telemetry, the Copilot/agent stack. |
| [04 · editor](map/04-editor.md) | `src/vs/editor`, `src/vs/monaco.d.ts` | TextModel/viewModel/DOM-view editor core, 60 contribs, Monaco standalone build. |
| [05a · workbench core](map/05a-workbench-core.md) | `src/vs/workbench` minus `contrib/` | Shell (layout + parts), 97 services, extension-host RPC and the `vscode` API assembly. |
| [05b · workbench contrib](map/05b-workbench-contrib.md) | `src/vs/workbench/contrib` (107 modules) | Every user-facing feature as a row; `chat` (1,811 files) is the coupling hub. |
| [06 · extensions & API](map/06-extensions-and-api.md) | `extensions/` (97 dirs), `src/vscode-dts` | Bundled extensions classified, `vscode.d.ts` + 192 proposed APIs and their graduation flow. |
| [07 · build, test & tooling](map/07-build-test-tooling.md) | `build/`, `scripts/`, `test/`, lint, CI | gulp-orchestrated, esbuild-powered compile; all test suites; `build/next`, `ripple`, `agent-sdk`, `codex`, `copilot_shim`. |
| [08 · sessions](map/08-sessions.md) | `src/vs/sessions` | The "Agents Window": a second app layer above workbench, spec-driven, with its own desktop/web/mobile targets. |

## Top-level layout

```
src/            TypeScript sources (unit tests colocated in vs/*/test/)
  main.ts       Electron main process entry (desktop)
  bootstrap-*.ts Process preludes; bootstrap-fork.ts starts every child process
  server-main.ts REH (remote server) entry · cli.ts JS CLI entry
  vscode-dts/   Public extension API typings (vscode.d.ts + proposed)
  vs/base       Utilities (no deps) → vs/platform services → vs/editor → vs/workbench → vs/sessions
  vs/code       Electron-main / browser / utility process code
  vs/server     Remote server (REH) node code
  vs/sessions   Agents Window app (imports workbench; never the reverse)
extensions/     ~96 bundled extensions (grammars, language features, git, copilot, themes)
build/          Build system: gulpfiles, build/next (esbuild), agent-sdk/agentHost/codex/ripple
cli/            Rust CLI (tunnels, serve-web) — separate Cargo workspace
remote/         Server-side node_modules for REH
test/           Unit/integration/smoke/scenario/monaco test infrastructure
scripts/        Dev launchers (code.sh, code-server.sh, code-web.sh) and test drivers
resources/      Icons, themes, win32/linux/macOS assets
copilot_shim/   Rust `copilot` CLI launcher shipped in builds
product.json    Branding/endpoints/feature flags stamped into every product
```

## Architecture in one page

**Layering (ESLint-enforced via `local/code-layering` / `local/code-import-patterns` in `eslint.config.js`; check with `pnpm run valid-layers-check`):**

```
base  →  platform  →  editor  →  workbench  →  sessions
(never import downward-violating: base imports nothing above it; workbench never imports sessions)
```

**Process model** (details in [page 01](map/01-entry-points-and-processes.md)): Electron **main** (`src/main.ts` → `src/mainImpl.ts` → `src/vs/code/electron-main/app.ts`) spawns utility processes (shared process, extension host, pty host, file watcher, **agent host**) via `src/bootstrap-fork.ts`; renderers boot `src/vs/code/electron-browser/workbench/workbench.ts` (desktop) or `src/vs/code/browser/workbench/workbench.ts` (web); `src/server-main.ts` runs REH and also doubles as remote-CLI/cert CLI; the Rust `cli/` handles tunnels/serve-web.

**Core patterns** (details in [page 03](map/03-platform.md), [05a](map/05a-workbench-core.md)):
- **DI**: service interfaces + `createDecorator` in `common/`, impls per environment, `registerSingleton`; constructor injection only.
- **Registry & contributions**: `Registry.add` contribution points; features self-register by being imported from the composition roots (`workbench.common.main.ts` etc. — pure import registries and the main merge-friction point).
- **Extension host RPC**: contract `src/vs/workbench/api/common/extHost.protocol.ts`, transport `src/vs/workbench/services/extensions/common/rpcProtocol.ts`, API surface assembled in `api/common/extHost.api.impl.ts`. This + `vscode.d.ts` is the API-breaking boundary.
- **Module layout**: each module splits `common/` `browser/` `node/` `electron-main/` `test/`; IPC contracts in `*Ipc.ts`.

## Day-one commands

| Command | What |
|---|---|
| `pnpm install` | Install deps (pnpm only — never npm/yarn; version pinned in `package.json`) |
| `pnpm run compile` | Full compile (client + copilot extension) |
| `pnpm run build-fast --client-only` | Fastest incremental loop for `src/` |
| `pnpm run watch` | Transpile + typecheck + extensions watchers |
| `./scripts/code.sh` | Run desktop Code - OSS (`code-server.sh`, `code-web.sh`, `code-cli.sh` for the others) |
| `./scripts/test.sh --grep <pattern>` | Unit tests (targeted); `test-integration.sh` for integration |
| `pnpm run oxlint <files>` | Targeted lint |
| `pnpm run typecheck-client` | Type check `src/` (only when the change warrants it) |
| `pnpm run valid-layers-check` | Verify layering rules after structural changes |

Full validation guidance: `.github/copilot-instructions.md` (also the source of coding conventions — tabs, nls externalization, disposables, cancellation).

## New / rapidly evolving upstream areas

Fastest-churning code, mostly the 2025–26 Copilot/Agents stack — check upstream history before assuming any surface is stable:

- `src/vs/platform/{agentHost,agentPlugins,chat,mcp,git,dataChannel,browserView,...}` (agentHost has its own `AGENTS.md`)
- `src/vs/workbench/contrib/{chat,sessions,chatWindow,agentsVoice,canvases,onboarding,...}`
- `src/vs/sessions/` (whole page: [08](map/08-sessions.md)) — 12 spec docs with a change gate; `.github/skills/sessions/SKILL.md`
- `build/{next,agent-sdk,agentHost,codex,ripple,dictation-runtime}`, `copilot_shim/`, `extensions/copilot/`
- The **agent host** spans four subsystems at once (desktop utility process, REH, Rust tunnels, scripts) — the widest cross-cutting rework surface.

## Other assets in this folder

- [`skills/launch/`](skills/launch/SKILL.md) — skill for launching Code OSS into a throwaway profile driven by Playwright/dap.

## Keeping the map honest

- When you rework an area, update its page in the same change; verify every path you cite.
- Link to authoritative docs (upstream `*.md` files, `copilot-instructions.md`) instead of duplicating them.
- Pages are inventories, not tutorials: one line per entry, tables over prose, no invented paths.
