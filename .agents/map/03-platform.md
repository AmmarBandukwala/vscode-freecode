# src/vs/platform — Service Layer

> The platform layer is ~112 modules of cross-process services sitting between `vs/base` (pure utilities) and `vs/editor` / `vs/workbench` (UI). It defines the service interfaces, dependency-injection container, registry/contribution machinery, IPC plumbing, and the node/electron-main implementations for everything the workbench consumes: files, storage, configuration, extensions, remote connections, telemetry, UI primitives, and — since 2025/26 — the entire Copilot/agent-host stack.
>
> Note on provenance: this repo is a clean, up-to-date clone of `microsoft/vscode` main (no fork commits). Nothing here is a fork addition. Modules from the 2025–26 Copilot/Agents era are instead marked **new/rapidly evolving upstream** in the inventory below — expect churn there. See [Provenance](#provenance--newrapidly-evolving-upstream).
>
> **Stage A removed (2026-12, branch `copilot-removal-stage-a`):** In the platform layer, GitHub Copilot itself is gone: `agentHostMain.ts` no longer registers the Copilot provider and `agentHost/node/copilot/copilotSandboxCertificateCli.ts` was deleted, but the rest of `agentHost/node/copilot/` (~116 files) stays as **unregistered Stage B residue**; all Copilot agent-host E2E/provider-integration suites and snapshots were deleted. `dialogs` lost the About-dialog Copilot version cleanup; `extensionManagement` lost its Copilot bundled-extension/gallery/CLI entries; `product/common/product.ts` no longer reads Copilot version metadata. Kept: `defaultAccount`, `endpoint`, `github`, `chat`, `mcp`, and every other module below — the agent host still serves claude/codex. See `.agents/plans/2026-12-23-copilot-removal-stage-a.md`.
>
> **Stage B removed (2026-12, branch `copilot-removal-stage-b`):** The residue above is retired: `agentHost/node/copilot/` is deleted, `@microsoft/copilot-sdk` / `@github/copilot` / `@vscode/copilot-api` left the lockfile, and `build/agentHost/` + `build/copilot.ts` are gone. The host registers only claude/codex, and local/BYOK models serve every utility and UI flow (the loopback proxies in `agentHost/node/localModels/` and `node/byokLm/` replaced CAPI). Kept for interop/external contracts: `copilotCliConfig` (legacy Copilot CLI settings interop), `copilotEntraAuthentication` + `extensions/github-authentication` (Microsoft/Copilot service sign-in), the `copilotcli` telemetry provider value, `chat.agentHost.copilot.*` setting ids, and the `CopilotOtel*`/`CopilotSessionSync` policy names. See `.agents/plans/2026-12-24-copilot-removal-stage-b.md`.

## The platform module pattern

A module is a folder named after its domain, subdivided by **target** (TypeScript compilation target / process context):

- `common/` — target-agnostic code: service **interfaces**, decorators, events, types. Everything else may import from here.
- `browser/` — DOM/renderer code (workbench, web).
- `node/` — Node.js implementations (shared process, server, pty host).
- `electron-main/` — main-process implementations; `electron-browser/` — renderer-only Electron glue; `electron-utility/` — utility-process code.
- `test/` — unit tests, usually mirrored by target (`test/common/`, `test/node/`).

Minimal modules are `common/` + `test/` only (pure contracts): e.g. `src/vs/platform/registry` (`common/platform.ts`), `src/vs/platform/instantiation` (`common/*.ts`, `test/`), `src/vs/platform/workspace`, `src/vs/platform/undoRedo`.

Full-stack example — `src/vs/platform/files`:
- `common/files.ts` — `IFileService` interface + DTOs + IPC channel constants.
- `common/fileService.ts` — the actual service implementation (lives in common so any host can run it).
- `common/diskFileSystemProvider.ts` / `common/diskFileSystemProviderClient.ts` — provider contract + remote-proxy client.
- `node/diskFileSystemProvider.ts` — real Node disk implementation.
- `electron-main/`, `browser/`, `test/` — process wiring, browser file provider, tests.

IPC convention: channel ids + `ProxyChannel` glue live in `*Ipc.ts` files, e.g. `src/vs/platform/storage/common/storageIpc.ts` (contract) ↔ `src/vs/platform/storage/electron-main/storageIpc.ts` (main-side registration); same pattern in `src/vs/platform/request/common/requestIpc.ts`, `src/vs/platform/debug/common/extensionHostDebugIpc.ts`, `src/vs/platform/mcp/common/mcpManagementIpc.ts`.

## Service & registry pattern

- **Decorator**: `createDecorator<T>('serviceName')` in `src/vs/platform/instantiation/common/instantiation.ts` (line ~109) yields a `ServiceIdentifier<T>`; `IInstantiationService` itself is created this way.
- **Interface + implementation pair**: interface & decorator in common, e.g. `IStorageService` in `src/vs/platform/storage/common/storage.ts` (decorator) and `storageService.ts` (interface); implementations per target, e.g. `src/vs/platform/storage/electron-main/storageMainService.ts`, browser/web variants in workbench.
- **Registration**: `registerSingleton(IService, StorageMainService, InstantiationType.Eager|Delayed)` in `src/vs/platform/instantiation/common/extensions.ts` populates the `baseExtensions` contribution point; `ServiceCollection`/`InstantiationService` in the same folder resolve the dependency graph (`graph.ts`).
- **Registry / contribution points**: the global `Registry` singleton in `src/vs/platform/registry/common/platform.ts` (`Registry.add(id, data)`) is the extension mechanism; consumers include `Registry.add('baseExtensions', …)` (instantiation), the menus/actions registry (`src/vs/platform/actions/common/actions.ts`), commands (`src/vs/platform/commands/common/commands.ts`), and JSON schemas (`src/vs/platform/jsonschemas/common/jsonContributionRegistry.ts`).
- **DI bootstrap per process**: `src/vs/platform/ipc/common/services.ts` + `electron-browser/services.ts` wire renderer channels to main-process services.

## Module inventory

All 112 directories under `src/vs/platform/`, grouped. Each row: module → one-line purpose.

### Core infrastructure — DI, registry, commands, context (14)

| Module | Purpose |
| --- | --- |
| `registry` | Global `Registry` singleton: named contribution-point store all extensible subsystems build on. |
| `instantiation` | DI container: `createDecorator`, `InstantiationService`, `ServiceCollection`, `SyncDescriptor`, dependency graph. |
| `commands` | Command registry and `ICommandService`: ids, handlers, argument validation, command metadata. |
| `actions` | Action & menu registry: `MenuRegistry`, menu ids, submenus, `IAction`/`IAction2` plumbing. |
| `action` | Shared action primitives: `ILocalizedString`, `Categories`, action metadata types (split out of `actions`). |
| `contextkey` | Context-key expression language and `IContextKeyService` — declarative UI state used everywhere. |
| `keybinding` | Keybinding service: parsing, resolution, user keybinding rules, keyboard dispatch contracts. |
| `globalKeybindings` | OS-level global keybindings registered from the main process (e.g. agents window shortcuts). *new/rapidly evolving upstream* (2026). |
| `undoRedo` | `IUndoRedoService`: unified undo/redo element stacks shared across editors and tools. |
| `observable` | Platform glue for the observable library: `observableMemento`, hot/reloadable class wrappers. |
| `uriIdentity` | `IUriIdentityService`: canonical URI equality (case-sensitivity, authority) for file-adjacent services. |
| `path` | Path service: canonicalization/normalization of OS paths across platforms. |
| `product` | `IProductService`: typed access to `product.json` constants, quality flags, built-in identities. |
| `jsonschemas` | JSON schema contribution registry used by settings, extensions, and config validation. |

### Process, IPC & environment (13)

| Module | Purpose |
| --- | --- |
| `environment` | `IEnvironmentService`: CLI args, argv.json, user-data paths, install layout. |
| `launch` | Main-service to spawn a new Code instance with args/env (`launchMainService`). |
| `process` | `IProcessMainService`: spawn and manage extension-host/utility processes from main. |
| `ipc` | IPC bootstrap: `IMainProcessService`, channel registry, renderer↔main service wiring. |
| `protocol` | Main-process URL protocol registration (`vscode:` etc.) and open-url forwarding. |
| `request` | HTTP request service (node / electron-utility) with IPC proxying. |
| `shell` | Login-shell environment resolution (`shellEnv`) in node. |
| `utilityProcess` | Electron utility-process lifecycle and messaging. |
| `sharedProcess` | Shared-process bootstrap: singleton network/cache services. |
| `sandbox` | Electron sandbox-mode helpers, preload wiring, message-port plumbing. |
| `native` | `INativeHostService`: OS-level app/window operations (zoom, relaunch, dialogs) from main. |
| `checksum` | `IChecksumService`: native hashing (node implementation). |
| `sign` | Request-signing service used to authenticate to relays/tunnels. |

### Window & lifecycle (7)

| Module | Purpose |
| --- | --- |
| `window` | Window types, open/create options, window config shared across processes. |
| `windows` | Main-process window management: `windowsMainService`, state persistence, agents window. |
| `auxiliaryWindow` | Auxiliary (detached popup) window creation in the main process. |
| `lifecycle` | Startup/shutdown phases, `ILifecycleMainService`, quit vetoes, hot-exit coordination. |
| `backup` | Backup path conventions + main-process backup service for untitled/edited files. |
| `gpu` | GPU status/info surfacing in main for diagnostics and crash triage. |
| `update` | Per-OS update services (darwin, win32, linux) and update flow contracts. |

### Storage, configuration & security (10)

| Module | Purpose |
| --- | --- |
| `storage` | `IStorageService` value storage, main-process storage (`storageMainService`), storage IPC. |
| `state` | Legacy global-state (`storage.json`) store in node. |
| `configuration` | Configuration registry, defaults, `IConfigurationService` core and configuration models. |
| `userData` | Profile-content migration services (move/sync user data folders). |
| `userDataProfile` | Profile management: creation, switching, per-profile storage and templates. |
| `userDataSync` | Settings/extensions/keybindings sync engine (accounts, sync resources, conflicts). |
| `secrets` | `ISecretStorageService` contract for keychain-backed secret storage. |
| `encryption` | `IEncryptionService` wrapping Electron `safeStorage` (main + contracts). |
| `policy` | Enterprise policy / managed-settings service (file-based policies). |
| `networkFilter` | Domain allow/block filtering applied to network requests (agent policy). *new/rapidly evolving upstream* (2026). |

### Extensions (5)

| Module | Purpose |
| --- | --- |
| `extensions` | Extension manifest types, scanners, validators, enabled-extensions, API proposals list. |
| `extensionManagement` | Install/uninstall/update/marketplace services (local, server, profiles). |
| `extensionResourceLoader` | Loading extension resources in browser/web contexts. |
| `extensionRecommendations` | Recommendation service: config-driven and filesystem-based extension suggestions. |
| `languagePacks` | Language-pack detection and display-language switching. |

### Remote & connectivity (5)

| Module | Purpose |
| --- | --- |
| `remote` | Remote agent protocol: socket framing, connection lifecycle, authority parsing, reconnect. |
| `remoteTunnel` | Dev-tunnel ("remote tunnel") service contracts + node/browser implementations. |
| `tunnel` | Port-forwarding tunnel service (node) used by the CLI and workbench. |
| `download` | `IDownloadService` for background file downloads with progress. |
| `url` | `IURLService`: URL open/claim protocol across main and renderers. |

### Files & workspace (3)

| Module | Purpose |
| --- | --- |
| `files` | `IFileService`, disk file-system providers, recursive watchers, file IPC channels. |
| `workspace` | Workspace identifier types (`IWorkspaceIdentifier`, folders/workspace file) and parsing. |
| `workspaces` | Workspace-context service (main/node): resolve workspace config, workspace storage paths. |

### Telemetry & diagnostics (8)

| Module | Purpose |
| --- | --- |
| `telemetry` | `ITelemetryService`/transports, common properties, level gating, sender across targets. |
| `otel` | OpenTelemetry contracts and node exporter glue (agent-host OTEL pipeline). *new/rapidly evolving upstream* (2026). |
| `log` | `ILogService`, logger factory, rotating file loggers, level filtering. |
| `diagnostics` | Process diagnostics service: enumerate extension hosts, tunnels, pty hosts. |
| `profiling` | CPU/heap profiling service spanning renderer, main, and utility processes. |
| `meteredConnection` | Metered-connection detection to throttle bandwidth-heavy features. |
| `userInteraction` | User-gesture tracking service (gates telemetry and idle behavior). *new/rapidly evolving upstream* (2026). |
| `assignment` | Experimentation/feature-flag service (TAS `tas-client` flight assignments). |

### Account, identity & external services (4)

| Module | Purpose |
| --- | --- |
| `defaultAccount` | `IDefaultAccountService`: Copilot account state surfaced at platform level. *new/rapidly evolving upstream* (2025). |
| `endpoint` | Build-time constants: Copilot license agreement text and integration id (rewritten in prod builds). *new/rapidly evolving upstream* (2026). |
| `externalServices` | Marketplace endpoint constants + `serviceMachineId` machine-id storage. |
| `github` | Platform-level GitHub auth/API access (device flow, REST) shared by auth and agent host. *new/rapidly evolving upstream* (2026). |

### UI primitives (23)

| Module | Purpose |
| --- | --- |
| `quickinput` | Quick-pick/input widget framework and `IQuickInputService` contracts. |
| `notification` | Notification model, severity/urgency, `INotificationService` core. |
| `dialogs` | `IDialogService` contracts + native dialog implementations (main + IPC). |
| `menubar` | Native application menu bar: item model, main-process menus, IPC sync. |
| `contextview` | Anchored floating-widget renderer (positioning, layers) underpinning hovers/pickers. |
| `domWidget` | Composable lightweight DOM widget primitives. |
| `hover` | Hover widget primitives (content hovers, rich hover contracts). |
| `list` | List/tree widget event and row plumbing shared by workbench lists. |
| `actionWidget` | Menu-driven action rendering (action items, dropdown buttons). |
| `theme` | Color registry, product/icon theme primitives, variant theming. |
| `layout` | `ILayoutService` (window/root containers, modals) + z-index registry. |
| `progress` | `IProgressService` contract and progress location types. |
| `clipboard` | Clipboard read/write across browser, main, and utility contexts. |
| `dnd` | Drag-and-drop MIME/data helpers. |
| `keyboardLayout` | Keyboard layout scanning in main for user keybinding resolution. |
| `accessibility` | Accessibility support helpers and `IAccessibilityService` primitives. |
| `accessibilitySignal` | Accessibility sound-signal registry and playback. |
| `markdown` | `IMarkdownRenderer` browser widget with sanitization and link handling. |
| `imageResize` | Client-side image resize service (paste/attach flows). |
| `history` | Context-scoped history dropdown widget (input history UX). |
| `webWorker` | Web-worker bootstrap and keep-warm plumbing. |
| `opener` | `IOpenerService`: open external URIs/links with confirmation policies. |
| `label` | `ILabelService`: formatting of resource URIs/paths with provider schemes. |

### Editor & runtime services (6)

| Module | Purpose |
| --- | --- |
| `editor` | Shared editor input/model contracts (`IResourceEditorInput` etc.) used below the workbench. |
| `markers` | `IMarkerService`: problem/marker registry and severities. |
| `terminal` | Terminal backend: pty host protocol, terminal process management (node/electron-main). |
| `externalTerminal` | Open an external terminal at a path from the main process. |
| `debug` | Extension-host debug launch contracts + main-service (`extensionHostDebug`). |
| `webview` | Main-process webview/iframe management and webview focus data. |

### Copilot / agent platform — new/rapidly evolving upstream (12)

| Module | Purpose |
| --- | --- |
| `agentHost` | Out-of-process agent host (largest module, ~100 common files): sessions, proxy channels, credentials/sealing, changesets/checkpoints, BYOK, policy readiness, catalog/customization management; serves claude/codex (Copilot adapter and `node/copilot/` removed in Stage B). Has its own `AGENTS.md`. |
| `agentPlugins` | Parsers for agent plugin (skills/plugins) manifests and contents. |
| `artifactIntegrations` | Artifact integration registry/runtime: external artifact execution, consent, validation, notices. |
| `customizationMarketplace` | Marketplace sources for agent customizations (plugins/skills), incl. MCP-gallery-backed provider. |
| `chat` | Platform-level chat contracts: chat settings, session history/archive, agents-window invitation, AI agent env. |
| `mcp` | MCP server management: gallery, allowlist policy, config resolution, resource scanning, CLI management. |
| `git` | Lightweight local git service (object ids, local git state) for the agent host. |
| `dataChannel` | Generic data-channel abstraction used for agent-host file/stream transfer. |
| `browserView` | Integrated browser: webview session service (common/electron-main/node) behind the browser tool. |
| `webContentExtractor` | `IWebContentExtractorService`: fetch + extract readable web content for agents. |
| `localTranscription` | Local speech-to-text backend for chat dictation (node, model management). |
| `onboarding` | Onboarding "Try this" handoff from release notes/docs into the product. |

### Dev & test utilities (2)

| Module | Purpose |
| --- | --- |
| `cssDev` | Dev-only CSS service (node) for runtime CSS bundling during development. |
| `test` | Shared electron-main test services (`workbenchTestServices`) used by integration tests. |

**Total: 112 directories, all covered above.**

## Provenance — new/rapidly evolving upstream

Verified with `git log --diff-filter=A` (first commit, author, PR). These modules are upstream code under active development, not fork-local; expect interface churn:

| Module | First commit (author, date, PR) |
| --- | --- |
| `agentHost` | TylerLeonhardt, active through Dec 2026, #353272 (daily upstream churn) |
| `agentPlugins` | Martin Aeschlimann, Dec 2026, #352185 |
| `artifactIntegrations` | Benjamin Simmonds, Dec 2026, #351889 |
| `customizationMarketplace` | Martin Aeschlimann, Dec 2026, #352266 |
| `chat` | platform-level split for the agents window, 2026 |
| `mcp` | Connor Peet, Mar 2025 (MCP rollout) |
| `git` | agent-host git service, 2026 |
| `dataChannel` | Henning Dieterichs, Aug 2025 |
| `browserView` | Kyle Cutler, Jan 2026, #278677 (Integrated Browser) |
| `webContentExtractor` | Tyler Leonhardt, Mar 2025, #243609 |
| `localTranscription` | Megan Rogge, Jul 2026, #326044 |
| `onboarding` | Nick Trogh, Sep 2026, #337713 |
| `defaultAccount` | Copilot bot, Nov 2025, #278599 (moved workbench→platform) |
| `endpoint` | Don Jayamanne, Jun 2026, #320997 |
| `github` | Aug 2026, #330673 (reusable platform API service) |
| `globalKeybindings` | Jul 2026, #323871 (system-wide keybindings) |
| `otel` | May 2026 (agent-host native-SDK OTel) |
| `networkFilter` | Apr 2026, #308434 (agent network filter policy) |
| `userInteraction` | Feb 2026 (focus/hover mocking for inline completions) |

Long-standing upstream (do **not** treat as new): `assignment` (2021), `externalServices` (2022), `auxiliaryWindow` (2023), `observable` (2024), `layout` (2019).

## Dependencies

- **Uses**: `vs/base` only (common/browser/node utilities). Platform modules may depend on each other; the layering rule is `base → platform → editor → workbench → code` (enforced by `vscode-dts`/layer linting and import review).
- **Used by**: `src/vs/editor` (contextkey, keybinding, instantiation, telemetry, theme…), `src/vs/workbench` (nearly everything), `src/vs/code` (electron main/browser entry points), `src/vs/server` (remote server reuses node implementations), `src/vs/sessions` (agents window reuses `agentHost`, `chat`, `windows`, `quickinput`…), and `extensions/*` via the proposed-API surface.

## Key files to read first

- `src/vs/platform/instantiation/common/instantiation.ts` — `createDecorator`, `IInstantiationService`; the DI root of everything.
- `src/vs/platform/instantiation/common/extensions.ts` — `registerSingleton`, the `baseExtensions` contribution point.
- `src/vs/platform/registry/common/platform.ts` — the `Registry` contribution-point singleton (whole file is short).
- `src/vs/platform/files/common/files.ts` — canonical example of a large service interface + IPC DTOs.
- `src/vs/platform/storage/common/storage.ts` — storage scopes, `IStorageService` decorator; pairs with `electron-main/storageMainService.ts`.
- `src/vs/platform/configuration/common/configuration.ts` — configuration registry and `IConfigurationService` core.
- `src/vs/platform/contextkey/common/contextkey.ts` — context-key expression parser/evaluator used by menus, views, keybindings.
- `src/vs/platform/commands/common/commands.ts` — `CommandsRegistry`, `ICommandService`.
- `src/vs/platform/extensions/common/extensions.ts` — the extension manifest type (`IExtensionManifest`), the contract the whole ecosystem depends on.
- `src/vs/platform/ipc/common/services.ts` — how renderer processes bind to main-process channels.
- `src/vs/platform/remote/common/remoteAgentConnection.ts` — remote connection lifecycle; core of remote development.
- `src/vs/platform/agentHost/AGENTS.md` + `src/vs/platform/agentHost/common/agentHostChannel.ts` — entry point into the newest, fastest-moving subsystem.

## Rework notes

- **Most coupled / most dangerous to change**: `instantiation` and `registry` (every service in the repo flows through them); `contextkey` (menus, views, keybindings, and the agent harness all evaluate expressions); `commands`/`actions` (menu identity and command metadata ripple into every contribution); `files` (interface is implemented by disk, remote, browser, and in-memory providers plus IPC proxies); `configuration` and `storage` (data-format changes need migration paths); `extensions` (manifest shape is an external API contract).
- **`agentHost` is the biggest churn risk**: ~100 files in `common/` alone, its own `AGENTS.md`, and daily upstream commits; its channels (`agentHostChannel.ts`, `*Client*Channel.ts`) cross process, main, and workbench boundaries — reworking it invalidates large parts of `sessions` and `workbench/contrib/chat`.
- **IPC blast radius**: any interface change in a module with `*Ipc.ts` files (storage, request, mcp, debug, terminal, extensionManagement…) must keep main↔renderer↔utility-process versions in lockstep; old-client/new-server compatibility matters for remote.
- **Safe to touch first**: small single-purpose contracts (`checksum`, `uriIdentity`, `path`, `label`, `dnd`, `clipboard`, `imageResize`, `externalServices`, `endpoint`) — few implementors, narrow contracts.
- **Naming drift to watch**: `action` vs `actions`, `window` vs `windows` vs `auxiliaryWindow`, `workspace` vs `workspaces`, `state` vs `storage`, `tunnel` vs `remoteTunnel` — easy to edit the wrong module; the tables above disambiguate.
