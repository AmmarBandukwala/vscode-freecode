# Process Model & Entry Points

> How Code-OSS boots and which OS processes exist at runtime. Every process starts from one of a handful of tiny ESM entry files in `src/`, each of which runs a `bootstrap-*` prelude and then dynamically imports the "real" module graph for that process kind. This page maps those entry files, the `src/vs/code` and `src/vs/server` process code, the Rust `cli/`, and the dev-launch scripts.

> **Repo note:** verified with git — this is a clean, up-to-date clone of microsoft/vscode `main` (`b282b1ac7d9`, 2026-12-13, clean work tree, no local commits). Nothing here is fork-specific. Areas marked **new/rapidly evolving upstream** (agent host, sessions/Agents window, chat-era boot paths) are recent additions that churn the most and are mapped in extra detail for that reason.

## At a glance

| Path | Purpose |
|---|---|
| `src/main.ts` | Electron **main process** entry: enables Node compile cache, imports `src/mainImpl.ts`. |
| `src/mainImpl.ts` | Electron main bootstrap: portable mode, `argv.json`, sandbox, userData path, custom schemes, crash reporter, NLS → `vs/code/electron-main/main.js`. |
| `src/cli.ts` | Desktop CLI entry (`code` command, Electron-as-Node) → `vs/code/node/cli.js`. |
| `src/server-main.ts` | REH **remote server** entry (plain Node); dispatches server vs. remote-CLI → `vs/server/node/server.main.js`. |
| `src/server-cli.ts` | Remote CLI entry when launched from the server binary (`--install-extension` etc.) → `vs/server/node/server.cli.js`. |
| `src/bootstrap-node.ts` | Node-level globals for all Node/Electron processes: ASAR-aware CJS resolution, portable config, SIGPIPE, stack limits. |
| `src/bootstrap-esm.ts` | ESM loader setup: `fs`→`original-fs` mapping, `node_modules.asar` resolution, `_VSCODE_PRODUCT_JSON`/`_VSCODE_FILE_ROOT` globals. |
| `src/bootstrap-import.ts` | Node `module.register` hooks (`resolve`/`initialize`) used by `bootstrap-esm`. |
| `src/bootstrap-meta.ts` | Loads `product.json` + `package.json` (build-time placeholders patched in prod; `product.overrides.json` merged in dev). |
| `src/bootstrap-fork.ts` | Entry for **every Electron UtilityProcess** (shared process, ext host, pty host, watcher, agent host): crash reporter, log piping, parent-exit watchdog, then dynamic `import(VSCODE_ESM_ENTRYPOINT)`. |
| `src/bootstrap-cli.ts` | CLI-only prelude (deletes `VSCODE_CWD` early). |
| `src/bootstrap-server.ts` | Server-only prelude (deletes `ELECTRON_RUN_AS_NODE` so `bootstrap-esm` doesn't remap `fs`). |
| `src/vs/code/electron-main/` | Main-process app: `main.ts` (single-instance lock, socket IPC, second-instance handoff), `app.ts` (`CodeApplication`: services, channels, shared process, windows). |
| `src/vs/code/electron-browser/` | Desktop **renderer** bootstrap: `workbench/workbench.html` (+ `-dev`), `workbench.ts` (loads `vs/workbench/workbench.desktop.main.js`), `partsSplash.ts`. |
| `src/vs/code/electron-utility/` | **Shared process** (runs as Node.js utility process): `sharedProcess/sharedProcessMain.ts` + `contrib/` cleaners/updaters. |
| `src/vs/code/browser/` | **Web** (vscode.dev-style) bootstrap: `workbench/workbench.html`, `workbench.ts` (loads `workbench.web.main.internal.js`), `callback.html` (auth). |
| `src/vs/code/node/` | Node CLI: `cli.ts` (launch-or-handle decision), `cliArgs.ts`, `cliProcessMain.ts` (extension install/list/uninstall). |
| `src/vs/server/node/` | REH server implementation (see below). |
| `src/vs/workbench/api/` | Extension host code — pointer only; process entry `api/node/extensionHostProcess.ts`, browser worker host in `api/worker/`. |
| `cli/` | Rust `code` CLI (tunnels, serve-web, update, agent-host helpers). |
| `remote/` | Separate pnpm workspace: `remote/package.json` = REH/CLI node_modules (built against Node, not Electron); `remote/web/package.json` = browser-only deps (xterm, oniguruma, textmate). |
| `resources/` | Static per-platform assets (see list below). |
| `product.json` | Branding/build steering (see below). |
| `scripts/code.sh` | Launch desktop app from sources (Electron in `.build/electron`, `VSCODE_DEV=1`). |
| `scripts/code-server.sh` | Launch REH server from sources with plain Node via `scripts/code-server.js`. |
| `scripts/code-web.sh` | Launch web-client static server via `scripts/code-web.js`. |
| `scripts/code-cli.sh` | Run `out/cli.js` with `ELECTRON_RUN_AS_NODE=1` (debug port 5874). |
| `scripts/code-agent-host.sh` | Launch a standalone agent-host process via `scripts/code-agent-host.js`. |
| `scripts/code-sessions-web.sh` | Launch the Sessions/Agents-window web build via `scripts/code-sessions-web.js`. |

## Boot sequences

### Desktop — Electron main
1. `src/main.ts` → `enableNodeCompileCache('main')` → `await import('./mainImpl.js')`.
2. `src/mainImpl.ts` (top-level, before Electron `ready`): `configurePortable` (`bootstrap-node`), parse argv, read `argv.json` (`configureCommandlineSwitchesSync`), `app.enableSandbox()`, `getUserDataPath` (`vs/platform/environment/node/userDataPath.ts`), `app.setPath('userData')`, register privileged schemes (`vscode-file`, `vscode-webview`, …), crash reporter, NLS.
3. `startup()` → `await bootstrapESM()` → `await import('./vs/code/electron-main/main.js')`.
4. `src/vs/code/electron-main/main.ts` (`CodeMain`): single-instance lock, node-IPC server on a unix socket/named pipe (`base/parts/ipc/node/ipc.net.ts`), second-instance handoff, wait-marker, then creates `CodeApplication` (`app.ts`).
5. `app.ts` `CodeApplication.startup()`: `setupSharedProcess()` (spawns shared utility process, gets `MessagePortClient`), `initServices(...)`, `initChannels(...)` (main↔shared + main↔renderer channels), then opens windows.

### Desktop — renderer (workbench window)
1. Window loads `src/vs/code/electron-browser/workbench/workbench.html` (prod) or `workbench-dev.html`; preload `src/vs/base/parts/sandbox/electron-browser/preload.ts` exposes `window.vscode` globals.
2. `workbench.ts` reads the sandbox config from preload, paints the parts splash (`partsSplash.ts`), then loads `vs/workbench/workbench.desktop.main.js` → `src/vs/workbench/electron-browser/desktop.main.ts` (`DesktopMain` builds the workbench DI container).
3. Renderer talks to main via `vs/platform/ipc/electron-browser/mainProcessService.ts` (channels registered in `vs/platform/ipc/electron-browser/services.ts`).

### Shared process & utility processes
- Main side: `vs/platform/sharedProcess/electron-main/sharedProcess.ts` spawns an Electron `UtilityProcess` via `vs/platform/utilityProcess/electron-main/utilityProcess.ts`, which sets `VSCODE_ESM_ENTRYPOINT` in the child env.
- Child side: `src/bootstrap-fork.ts` → `bootstrapESM()` → dynamic import of the entrypoint module. Entrypoints in use:
  - shared process: `vs/code/electron-utility/sharedProcess/sharedProcessMain.ts` (extension mgmt, downloads, language packs, telemetry, cleaner `contrib/`); IPC over MessagePort (`base/parts/ipc/node/ipc.mp.ts`).
  - extension host: `vs/workbench/api/node/extensionHostProcess.ts`, started by `vs/platform/extensions/electron-main/extensionHostStarter.ts` (`entryPoint: 'vs/workbench/api/node/extensionHostProcess'`).
  - pty host: `vs/platform/terminal/node/ptyHostMain.ts`, started by `vs/platform/terminal/electron-main/electronPtyHostStarter.ts`.
  - file watcher: `vs/platform/files/node/watcher/watcherMain.ts` (generic worker via `utilityProcessWorkerMainService.ts` / `watcherClient.ts`).
  - agent host: `vs/platform/agentHost/node/agentHostMain.ts`, started by `vs/platform/agentHost/electron-main/electronAgentHostStarter.ts` (new/rapidly evolving upstream).

### Remote server (REH)
1. `src/server-main.ts`: quick minimist parse — extension-management/help/version flags spawn the remote CLI (`spawnCli`), `--agent-host-ca*` runs the sandbox-certificate CLI, otherwise `bootstrapCode()` + `import('./vs/server/node/server.main.js')` and `createServer(address)`.
2. `vs/server/node/server.main.ts` parses full server args → `vs/server/node/remoteExtensionHostAgentServer.ts` (`RemoteExtensionHostAgentServer`): HTTP server + WebSocket upgrade; static web client + workbench served by `webClientServer.ts`; connections authenticated by `serverConnectionToken.ts`.
3. Services wired in `vs/server/node/serverServices.ts` (`setupServerServices`, `SocketServer`); per-connection extension host spawned by `extensionHostConnection.ts` (sets `VSCODE_ESM_ENTRYPOINT=vs/workbench/api/node/extensionHostProcess`).
4. Other server channels: `remoteTerminalChannel.ts`, `remoteFileSystemProviderServer.ts`, `remoteExtensionsScanner.ts` / `remoteExtensionManagement.ts`, `remoteAgentEnvironmentImpl.ts`, `agentHostChannel.ts` + `serverAgentHostManager.ts` (server-side agent host process), `serverLifetimeService.ts`, `serverEnvironmentService.ts`.
5. Remote CLI path: `src/server-cli.ts` (or `server-main.ts` dispatch) → `vs/server/node/server.cli.ts`.

### Web (vscode.dev-style)
1. A server (prod: web CDN; dev: `scripts/code-web.js`) serves `src/vs/code/browser/workbench/workbench.html`.
2. `workbench.ts` builds a `window.vscode`-shim, then imports `vs/workbench/workbench.web.main.internal.js` → `src/vs/workbench/browser/web.main.ts`.
3. With a `remoteAuthority`, the workbench opens a WebSocket to a REH server (same protocol as desktop remote); without one, extensions run in a browser worker (`src/vs/workbench/api/worker/extensionHostWorkerMain.ts`).
4. `callback.html` handles auth-provider redirects. The Sessions/Agents window (new/rapidly evolving upstream) has its own web entries in `src/vs/sessions/` (`sessions.web.main.ts`, `sessions.desktop.main.ts`, `sessions.html`).

### CLI (two CLIs!)
- **JS CLI** (`code --install-extension …`, `code --diff …`): `scripts/code-cli.sh` (dev) or `bin/code.sh` (prod) → Electron-as-Node runs `out/cli.js` = `src/cli.ts` → `vs/code/node/cli.js` (parses args, finds a running instance via the main-process socket, launches app if needed) → terminal-side work in `vs/code/node/cliProcessMain.ts`.
- **Rust CLI** (`cli/`, binary `code` for tunnels/serve-web): `cli/src/bin/code/main.rs` + `cli/src/lib.rs` dispatch; `cli/src/commands/` (`tunnels.rs`, `serve_web.rs`, `update.rs`, `version.rs`, plus `agent*.rs` for agent-host discovery/relay/cert management); `cli/src/tunnels/` (downloads & multiplexes the REH server: `code_server.rs`, `dev_tunnels.rs`, `control_server.rs`, `server_multiplexer.rs`, `singleton_*.rs`, `service_*.rs` daemons, `agent_host*.rs`); `cli/src/desktop.rs` + `cli/src/desktop/version_manager.rs` launch the desktop app; `cli/Cargo.toml` pins the `microsoft/dev-tunnels` SDK.

## Process model

```
Electron main (src/main.ts → vs/code/electron-main/main.ts → app.ts)
├── renderer windows (vs/code/electron-browser/workbench → workbench.desktop.main.js)
│     IPC: Electron ipc + ProxyChannel; renderer→main via platform/ipc/electron-browser/mainProcessService.ts
├── shared process      (UtilityProcess, bootstrap-fork → electron-utility/sharedProcess/sharedProcessMain.ts)
│     IPC: MessagePort (base/parts/ipc/node/ipc.mp.ts), wired in app.ts initChannels
├── extension host      (UtilityProcess → vs/workbench/api/node/extensionHostProcess.ts)  [see page on src/vs/workbench/api]
├── pty host            (UtilityProcess → vs/platform/terminal/node/ptyHostMain.ts)
├── file watcher worker (UtilityProcess → vs/platform/files/node/watcher/watcherMain.ts)
└── agent host          (UtilityProcess or standalone Node → vs/platform/agentHost/node/agentHostMain.ts)

Node-only processes (no Electron; node_modules from remote/ in dev)
├── desktop CLI         src/cli.ts → vs/code/node/cli.ts (Electron-as-Node, talks to main over ipc.net socket)
├── Rust CLI            cli/ (tunnels, serve-web, update, agent helpers)
├── REH server          src/server-main.ts → vs/server/node/server.main.ts (HTTP+WS)
│   ├── remote ext host (forked per connection, same extensionHostProcess entry)
│   └── remote CLI      src/server-cli.ts → vs/server/node/server.cli.ts
└── standalone agent host  scripts/code-agent-host.js → agentHostMain.ts

Browser (no Node process)
└── web workbench       vs/code/browser/workbench → workbench.web.main.internal.js
      → WebSocket to a REH (remoteAuthority) or in-browser worker ext host
```

All UtilityProcess children share one contract: parent sets `VSCODE_ESM_ENTRYPOINT`, child runs `src/bootstrap-fork.ts` (log piping, parent-PID watchdog, crash reporter) and imports that module id.

## Platform pointers (covered in depth on other pages)

- `src/vs/platform/instantiation/common/` — DI core: `instantiation.ts` (`createDecorator` service ids), `instantiationService.ts`, `serviceCollection.ts`, `descriptors.ts`. Each process builds its own root `ServiceCollection` (main: `app.ts`; shared: `sharedProcessMain.ts`; server: `serverServices.ts`; renderer: `desktop.main.ts`/`web.main.ts`).
- `src/vs/platform/ipc/` — `common/mainProcessService.ts` (renderer-side proxy to main-process channels), `electron-browser/mainProcessService.ts` (impl over `ipcRenderer`), `*/services.ts` (which channels are exposed to renderers). Socket/pipe transport lives in `src/vs/base/parts/ipc/` (`common/ipc.ts` ProxyChannel, `node/ipc.net.ts`, `node/ipc.mp.ts`).
- `src/vs/platform/environment/` — `common/argv.ts` (parsed-args types), `common/environmentService.ts` (abstract paths/args contract), `node/argv.ts` (yargs schema), `node/userDataPath.ts` (used directly by `mainImpl.ts`), `electron-main/environmentMainService.ts` (main-process paths incl. extensions dir).
- `src/vs/platform/lifecycle/` — `common/lifecycle.ts` (renderer shutdown participants), `electron-main/lifecycleMainService.ts` (app-quit vetos, window-close coordination), `node/` shared shutdown helpers.
- `src/vs/platform/utilityProcess/electron-main/utilityProcess.ts` — the single choke point that turns a module id into a live utility process (`entryPoint` → `VSCODE_ESM_ENTRYPOINT`).

## resources/ (one line each)

- `resources/darwin/` — macOS bundle assets: per-language `.icns` file icons, `bin/code.sh` launcher wrapper.
- `resources/linux/` — `.desktop`/appdata/workspace files, PNG icons, `bin/code.sh`, `copilot-link.sh`.
- `resources/win32/` — `.ico` icons, appx/VisualElements manifests, `bin/` (`.cmd` launchers).
- `resources/server/` — REH distribution: `bin/` + `bin-dev/` (`code-server-*.sh`, `remote-cli`, helpers), icons, `manifest.json`.
- `resources/completions/` — bash/zsh completions for `code`.

## product.json (key steering fields)

- Identity/branding: `nameShort`, `nameLong`, `applicationName` (`code-oss` here), `dataFolderName` (`.vscode-oss`), `urlProtocol`, `win32*`/`darwinBundleIdentifier`/`linuxDesktopName` installer ids.
- Server/tunnel: `serverApplicationName` (`code-server-oss`), `serverDataFolderName`, `tunnelApplicationName`, `serverLicense*`.
- Feature wiring: `builtInExtensions`, `defaultChatAgent`, `webviewContentExternalBaseUrlTemplate`, `trustedExtensionAuthAccess`, `agentsTelemetryAppName`, `sessionsWindowAllowedExtensions`, `voiceWsUrl`.
- Mechanism: `src/bootstrap-meta.ts` holds `BUILD_INSERT_PRODUCT_CONFIGURATION` placeholders that the build patches; in dev it merges optional `product.overrides.json` — the cheapest way to rebrand a dev run.

## Key files to read first

1. `src/mainImpl.ts` — everything that must happen before Electron `ready` (sandbox, userData path, schemes); startup-order landmines live here.
2. `src/bootstrap-fork.ts` — the shared contract for all five utility processes; any new process kind starts here.
3. `src/vs/code/electron-main/app.ts` — the main-process composition root: service init, channel wiring, shared-process spawn, window opening.
4. `src/vs/code/electron-main/main.ts` — single-instance lock + second-instance handoff (how `code .` reaches a running window).
5. `src/vs/code/electron-browser/workbench/workbench.ts` — renderer bootstrap: sandbox config, splash, dynamic workbench load.
6. `src/vs/server/node/server.main.ts` + `src/vs/server/node/serverServices.ts` — REH arg parsing and its DI container.
7. `src/vs/server/node/remoteExtensionHostAgentServer.ts` — HTTP/WS server, connection tokens, ext-host attach.
8. `src/vs/code/electron-utility/sharedProcess/sharedProcessMain.ts` — what the shared process is and which services it owns.
9. `src/server-main.ts` — server-vs-CLI dispatch; shows the env/`remote/node_modules` wiring for dev.
10. `cli/src/lib.rs` + `cli/src/tunnels/code_server.rs` — how the Rust CLI downloads/starts REH and tunnels.
11. `src/vs/platform/utilityProcess/electron-main/utilityProcess.ts` — env contract (`VSCODE_ESM_ENTRYPOINT`, crash-reporter params) for every fork.

## Rework notes

- **Startup order is load-bearing**: `mainImpl.ts` must set userData path, sandbox and schemes *before* `app.ready`; `bootstrap-*` imports "MUST come before other imports" (they mutate globals like `fs`, `process.env`). Reordering imports in entry files silently breaks ASAR/NLS/portable behavior.
- **Two module universes**: Electron main/renderer use Electron's Node with `original-fs` + `node_modules.asar`; server/CLI/remote use plain Node with `remote/node_modules` (dev: `VSCODE_DEV_INJECT_NODE_MODULE_LOOKUP_PATH`). Never import an Electron-linked native module into `vs/server` code.
- **One entrypoint contract, many processes**: adding/removing a process kind means touching `bootstrap-fork.ts` env vars, a `*Starter.ts` in `electron-main`, and the crash-reporter process-type mapping in `nodeCompileCache` — they are coupled by string module ids, not types.
- **`server-main.ts` doubles as remote CLI and cert CLI** — flag parsing there is duplicated with `vs/server/node/server.cli.ts`; keep both in sync when changing server args.
- **Renderer is sandboxed**: renderer code cannot touch Node; anything new must go through a `platform/ipc` channel or the `window.vscode` preload API (`base/parts/sandbox/electron-browser/preload.ts`).
- **Agent host is new/rapidly evolving upstream**: it appears in desktop (utility process), REH (`serverAgentHostManager.ts`), Rust CLI (`cli/src/tunnels/agent_host.rs`), and scripts (`scripts/code-agent-host.sh`); rework touches all four. Same for the Sessions/Agents window (`src/vs/sessions/`) and chat-era boot paths (`defaultChatAgent`/`agentsTelemetryAppName` in `product.json`, `src/vs/workbench/browser/chatPills.ts`-style UI) — expect churn and sparse docs there.
- **This checkout == upstream `main`** (verified: HEAD `b282b1ac7d9` matches `origin/main`, clean tree): rework decisions here track upstream directly, and upstreaming or rebasing changes is straightforward until local commits exist.
- `node_modules` are not installed here; `scripts/*.sh` run `node build/lib/preLaunch.ts` first — don't judge runtime behavior from scripts alone.
