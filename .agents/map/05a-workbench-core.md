# src/vs/workbench — Shell, Services & Extension Host (core)

> The application layer of VS Code: the workbench shell (layout + parts), the ~97 workbench services that sit between `vs/platform` and features, and the extension-host machinery that implements the public `vscode` API. Feature code lives in `src/vs/workbench/contrib/` — that is a **separate page** (`05b-workbench-contrib.md`); this page covers everything else under `src/vs/workbench/`.

## At a glance

| Path | Purpose |
| --- | --- |
| `src/vs/workbench/workbench.common.main.ts` | Composition root shared by desktop & web: ~287 side-effect imports (core, actions, services, ~139 contrib contributions) |
| `src/vs/workbench/workbench.desktop.main.ts` | Desktop composition root: common + `electron-browser/` bindings; exports `main` |
| `src/vs/workbench/workbench.web.main.ts` | Web composition root: common + browser bindings |
| `src/vs/workbench/workbench.web.main.internal.ts` | Embedder-facing re-exports (`create`, `window`, `workspace`, …) for web embedders |
| `src/vs/workbench/browser/` | The shell: `workbench.ts`, `layout.ts`, `parts/`, `actions/`, plus the web entry (`web.main.ts`) |
| `src/vs/workbench/common/` | Shared editor inputs, context keys, contribution registry, workbench config nodes |
| `src/vs/workbench/services/` | 97 workbench service directories (see inventory below) |
| `src/vs/workbench/api/` | Extension host + public API: `common/` (protocol + extHost actors), `browser/` (mainThread actors), `node/` & `worker/` (host processes) |
| `src/vs/workbench/electron-browser/` | Desktop-only shell: `desktop.main.ts`, `window.ts`, native titlebar/dialogs |
| `src/vs/workbench/test/` | Workbench-level tests (`browser/`, `common/`, `electron-browser/`) |
| `src/vs/workbench/contrib/` | Feature contributions — **covered by the sibling page** |

## Composition (`*.main.ts`)

These files are pure import registries — importing them *is* the wiring. Merge conflicts and "why isn't my service registered?" bugs concentrate here.

- `src/vs/workbench/workbench.common.main.ts` — first imports `src/vs/editor/editor.all.ts`, then the extension host UI side (`api/browser/extensionHost.contribution.ts`), shell contributions (`browser/workbench.contribution.ts`, `browser/workbench.zenMode.contribution.ts`), global actions (`browser/actions/*`), API extension points (`services/actions/common/menusExtensionPoint.ts`, `api/common/configurationExtensionPoint.ts`, `api/browser/viewsExtensionPoint.ts`), part contributions, then ~100 service implementations (side-effect `registerSingleton`) and ~139 `contrib/*/browser|common` contributions. **Anything common to desktop+web must go here** (banner at top of file).
- `src/vs/workbench/workbench.desktop.main.ts` — imports `workbench.common.main.js`, then `electron-browser/desktop.main.ts` + `desktop.contribution.ts`, electron-browser service implementations (native text file, update, menubar, extension host starter…), electron-browser contrib contributions, and `export { main } from './electron-browser/desktop.main.js'`.
- `src/vs/workbench/workbench.web.main.ts` — same shape with browser implementations (`browser/web.main.ts`, `services/textfile/browser/browserTextFileService.ts`, …) and web contrib variants.
- `src/vs/workbench/workbench.web.main.internal.ts` — stable embedder API surface: re-exports `create` from `src/vs/workbench/browser/web.factory.ts` plus `env/window/workspace/commands/logger/Menu` facades. Do not remove exports (comment in file warns embedders depend on them).

Consumers: `src/vs/code/electron-browser/workbench/workbench.ts` (desktop renderer) and `src/vs/code/browser/workbench/workbench.ts` (web) load these bundles; `src/vs/sessions/` (Agents/Sessions window app) reuses the workbench via its own entry files.

Desktop vs web in one line: identical common core; desktop binds services to Electron IPC (`electron-browser/`) and runs the extension host as a **local process** (`api/node/`), web binds to browser APIs (`browser/`) and runs it in a **web worker** (`api/worker/`); native titlebar/dialogs/menubar are replaced by DOM equivalents.

## The shell (`browser/`)

- `src/vs/workbench/browser/workbench.ts` — `class Workbench extends Layout`: renders all parts into the DOM, wires notification widgets (center/toasts/alerts/status), runs `IWorkbenchContribution`s at lifecycle phases, persists/restores UI state.
- `src/vs/workbench/browser/layout.ts` — abstract `class Layout implements IWorkbenchLayoutService`: the `Grid` of parts, sashes, part visibility, zen mode, compact/mobileness; `LayoutStateModel` (bottom of file) persists layout to storage.
- `src/vs/workbench/browser/part.ts` — `Part` base class + grid helpers (`relayoutWorkbenchParts`, overlay corners).
- `src/vs/workbench/browser/composite.ts` / `panecomposite.ts` — base classes for composite panels (viewlets, pane composites).
- The `Parts` enum lives in `src/vs/workbench/services/layout/browser/layoutService.ts` (not in `browser/`): TITLEBAR, BANNER, ACTIVITYBAR, SIDEBAR, PANEL, AUXILIARYBAR, **SESSIONS_PART**, **CUSTOM_VIEW_GRID_PART**, **CHAT_PART**, EDITOR, STATUSBAR. The last three are new/rapidly evolving upstream additions for the Agents window / modern layout.

### Parts (`browser/parts/`)

| Part dir | Purpose |
| --- | --- |
| `parts/titlebar/` | Custom titlebar, command center (`commandCenterControl.ts`), window title model; desktop overrides in `electron-browser/parts/titlebar/` |
| `parts/banner/` | Dismissible banner strip below titlebar |
| `parts/activitybar/` | Activity bar (`activitybarPart.ts`) + menu-based activity bar |
| `parts/sidebar/` | Primary side bar (hosts view containers) |
| `parts/editor/` | Editor part: `editorPart.ts`, `editorGroupView.ts`, tabs (`editorTabsControl.ts`), breadcrumbs, `editorInput` resolution, `modalEditorPart.ts`, `auxiliaryEditorPart.ts`, binary/diff editors, `editorStatus.ts` |
| `parts/panel/` | Bottom panel (terminal/problems/output host) |
| `parts/auxiliarybar/` | Right-hand auxiliary bar (chat host) |
| `parts/sessions/` | Sessions/Agents-window part: `sessionsPart.ts`, session grid layout, mobile layout, empty state |
| `parts/chat/` | `chatHostPart.ts` — standalone chat part host |
| `parts/partGrid/` | Custom view grid part (draggable/reflowable part cards) |
| `parts/statusbar/` | Status bar (`statusbarPart.ts`, `statusbarModel.ts`) |
| `parts/notifications/` | Notification center, toasts, alerts, status, accessible view |
| `parts/dialogs/` | DOM dialog handler + `dialog.web.contribution.ts` (native override in `electron-browser/parts/dialogs/`) |
| `parts/views/` | Tree views, `viewPaneContainer.ts`, `viewsViewlet.ts` |
| `parts/compositeBar.ts`, `paneCompositeBar.ts`, `paneCompositePart.ts`, `globalCompositeBar.ts` | Shared tab-strip machinery for composite parts |

### Other `browser/` entries

- `browser/web.main.ts` — `class BrowserMain`: web bootstrap, builds the service collection, instantiates `Workbench`. `browser/web.factory.ts` — embedder `create()`; `browser/web.api.ts` — `Menu` facade.
- `browser/window.ts` — `BaseWindow`/`BrowserWindow`: window-level listeners (zoom, fullscreen, external URIs); desktop subclass in `electron-browser/window.ts`.
- `browser/actions/` — global actions: `windowActions.ts`, `workspaceActions.ts`, `navigationActions.ts`, `layoutActions.ts`, `developerActions.ts`, `helpActions.ts`, `quickAccessActions.ts`, `listCommands.ts`, `textInputActions.ts`, `widgetNavigationCommands.ts`.
- `browser/workbench.contribution.ts` — registers the `workbench.*` configuration tree + config migrations; `browser/workbench.zenMode.contribution.ts` — zen-mode settings.
- `browser/appearanceCustomization/` — icon/color appearance customization editor (model, widget, telemetry).
- `browser/managementModal/` — shared management modal component (+ `management-modal.design.md`).
- Chat pill widgets: `chatPills.ts`, `chatResourcePill.ts`, `chatDropdownPill.ts`, `chatChangesPill.ts`, `chatImagePreview.ts`, `chatPillHover.ts` — pill rendering primitives used by chat inputs.
- Misc: `codeeditor.ts` (standalone-editor-in-workbench helper), `dnd.ts`, `quickaccess.ts`, `labels.ts`, `contextkeys.ts` (workbench context keys handler), `style.ts`, `download.ts`, `animatedCounterWidget.ts`, `changesStatsWidget.ts`, `feedbackInputWidget.ts`.

## `common/`

- `common/editor.ts` — `IEditorInput`/`IEditorPane`/`IEditor` interfaces + `EditorExtensions` registry; `common/editor/` — concrete inputs/models (`editorInput.ts`, `textEditorModel.ts`, `diffEditorInput.ts`, `editorGroupModel.ts`, `editorOptions.ts`).
- `common/contributions.ts` — `IWorkbenchContribution` + `WorkbenchPhase` registry (the hook `contrib/` hangs off).
- `common/contextkeys.ts` — workbench context keys (`isFullscreen`, `isCompactMode`, `isAuxiliaryBarMaximized`, …).
- `common/configuration.ts` — `workbenchConfigurationNodeBase`, migration registry; `common/theme.ts`, `common/resources.ts`, `common/views.ts`, `common/activity.ts`, `common/composite.ts`, `common/panecomposite.ts`, `common/component.ts`, `common/dialogs.ts`, `common/memento.ts`, `common/notifications.ts`, `common/comments.ts`, `common/windowCommandContext.ts`.
- Chat/sessions domain bits: `chatIssue.ts`, `chatPullRequest.ts`, `chatSessionCommands.ts`, `chatSessionFileChange.ts`, `chatBackgroundShell.ts`, `sessionChatCustomizations.ts`, `sessionComparisonConstants.ts`, `sessionArtifactOpenTelemetry.ts`, `canvasReference.ts`, `agentsColors.ts`, `agentsSizes.ts`, `notificationTelemetry.ts`, `appearanceCustomization/`.

## Services inventory (`services/`)

Each dir follows `common/` (interfaces) + `browser/` (shared impl) + `electron-browser/`/`node/`/`worker/` (platform impls) + `test/`.

### Shell & UI

| Dir | One-liner |
| --- | --- |
| `layout/` | `IWorkbenchLayoutService`, `Parts` enum, positions, visibility, zen/modern-UI settings (impl: `browser/layout.ts`) |
| `views/` | `IViewDescriptorService`/`IViewsService` — which views exist and which part hosts them |
| `panecomposite/` | `IPaneCompositePartService` — open/focus composite panels |
| `statusbar/` | `IStatusbarPartService` — status bar entry model |
| `banner/` | `IBannerService` — show/dismiss banners |
| `quickinput/` | `IQuickInputService` — quick pick/input host |
| `contextmenu/` | Context menu service (electron-browser only; DOM fallback elsewhere) |
| `outline/` | `IOutlineService` — outline/breadcrumb providers |
| `progress/` | Window & per-part progress |
| `dialogs/` | `IDialogService` (impl `common/dialogService.ts`; native override) |
| `notification/` | `INotificationService` impl (UI widgets in `browser/parts/notifications/`) |
| `actions/` | Workbench menu IDs + `menusExtensionPoint.ts` |
| `commands/` | `ICommandService` impl (execute, diff command registry) |
| `label/` | `ILabelService` — resource names, formatting, icons |
| `host/` | `IHostService` — focus, open/reload windows |
| `auxiliaryWindow/` | Secondary (auxiliary) window service |
| `accessibility/` | Screen-reader / accessibility support service |
| `userAttention/` | Is the user looking at this window? |
| `userActivity/` | Idle/activity detection |
| `driver/` | Automation driver interface for integration tests |

### Editors & documents

| Dir | One-liner |
| --- | --- |
| `editor/` | `IEditorService`, `IEditorGroupsService`, `ICodeEditorService`, `IEditorResolverService` |
| `history/` | `IHistoryService` — navigation history |
| `workingCopy/` | Working copies, backups, local history service |
| `textfile/` | `ITextFileService` — read/write text via file providers |
| `files/` | File service bridge (elevated writes, native file dialogs) |
| `filesConfiguration/` | `files.*` settings service |
| `untitled/` | `IUntitledTextEditorService` |
| `model/` | Workbench text model service (model creation for inputs) |
| `textmodelResolver/` | Resolve URI → `ITextModel` |
| `textresourceProperties/` | Line/size properties used by labels |
| `textMate/` | TextMate tokenization service registration |
| `treeSitter/` | Tree-sitter tokenization support |
| `decorations/` | `IDecorationsService` (gutter icons/colors) |
| `search/` | `ISearchService` (ripgrep bridge per target) |
| `preferences/` | Settings editor service |
| `configuration/` | Resource-scoped workbench configuration service |
| `configurationResolver/` | Variable substitution (`${workspaceFolder}` …) |
| `suggest/` | Simple suggest widget reused by non-editor inputs |
| `inlineCompletions/` | Inline completions service bridge |
| `language/` | Language service (languageId → metadata) |
| `languageDetection/` | Language detection service |
| `languageStatus/` | Language status bar items |
| `notebook/` | `INotebookDocumentService` (common) |
| `output/` | `IOutputService` — output channel registry |

### Extensions, auth & AI

| Dir | One-liner |
| --- | --- |
| `extensions/` | **The big one**: extension host lifecycle — `abstractExtensionService.ts`, `extensionHostManager.ts`, `rpcProtocol.ts`, `localProcessExtensionHost.ts`, `webWorkerExtensionHost.ts`, `remoteExtensionHost.ts`, scanners |
| `extensionManagement/` | Install/uninstall/gallery management, enablement |
| `extensionRecommendations/` | Ignored recommendations + workspace extensions config |
| `authentication/` | Auth providers/sessions + usage & access tracking |
| `secrets/` | `ISecretStorageService` |
| `mcp/` | MCP server registry/management/gallery services |
| `github/` | GitHub REST API service |
| `accounts/` | GitHub Enterprise account helpers |
| `assignment/` | Flight/experiment assignment (refines platform `IAssignmentService`) |
| `chat/` | `IChatEntitlementService` (Copilot plan/quota) |
| `agentHost/` | Workbench side of the agent-host process (fs, resources, local models) |
| `agentsMode/` | "Agents mode" window mode + enablement |
| `agentEditorComments/` | Comments on agent edits service |
| `aiEmbeddingVector/` | Embedding vector service |
| `aiRelatedInformation/` | Related-info (code search) service |
| `aiSettingsSearch/` | Semantic settings search |
| `dataChannel/` | Data channels for chat artifacts |
| `localTranscription/` | Local voice transcription |
| `sessions/` | Sessions/Agents-window domain: session changes, ports, workspaces, appearance |
| `browserView/` | Embedded browser view service (Playwright-driven) |
| `imageResize/` | Image resize service |

### Platform integration

| Dir | One-liner |
| --- | --- |
| `environment/` | Shell environment / argv service |
| `encryption/` | `IEncryptionService` |
| `integrity/` | Installation integrity verification |
| `checksum/` | Checksum computation |
| `power/` | Power-save blocking |
| `process/` | Process service (relaunch) |
| `utilityProcess/` | Electron utility-process access |
| `sharedProcess/` | Shared-process IPC channels |
| `request/` | `IRequestService` (fetch) |
| `url/` | URL service / opener |
| `tunnel/` | Port forwarding tunnels |
| `remote/` | Remote explorer + remote extension scanning |
| `update/` | Update service per target |
| `menubar/` | Native menubar service (electron-browser) |
| `title/` | Window title service |
| `clipboard/` | Clipboard service |
| `path/` | Path service (home, tmp, …) |
| `timer/` | Startup timers / perf marks |
| `lifecycle/` | Workbench lifecycle phases (`common/lifecycle.ts`) |
| `log/` | Workbench log service wiring |
| `storage/` | Profile-aware storage service |
| `userData/` | User data initialization (`userDataInit.ts`) |
| `userDataProfile/` | Profile management + import/export |
| `userDataSync/` | Settings sync workbench service |
| `workspaces/` | Workspaces service (multi-root workspace editing, edit-session identity) |
| `policies/` | OS policy reporting |
| `localization/` | Locale / language-pack service |
| `telemetry/` | Workbench telemetry service |
| `themes/` | `IWorkbenchThemeService` (+ `README.md` on `workbench.sizeCustomizations`) |
| `terminal/` | Embedder terminal bridge |
| `keybinding/` | Keybinding service + keyboard layout |

## Extension host (`api/`)

### Layout

| Dir | Contents |
| --- | --- |
| `api/common/` | `extHost.protocol.ts` (all `ExtHost*`/`MainThread*` interfaces + `MainContext`/`ExtHostContext` proxy-ID maps, ~4.4k lines), `extHost.api.impl.ts` (`createApiFactoryAndRegisterActors` — assembles the `vscode` namespace), `extensionHostMain.ts` (`class ExtensionHostMain`), ~120 `extHost*.ts` actors, `extHostTypes.ts` + `extHostTypes/` (enums/classes), `extHost.common.services.ts` (DI), `extHostRpcService.ts`, `extHostRequireInterceptor.ts` (module loading), `extHostExtensionActivator.ts`, `extHostApiCommands.ts` (commands backing the API), `shared/` |
| `api/browser/` | ~105 `mainThread*.ts` actors (UI-side implementations), `extensionHost.contribution.ts` (imports them all, registers `MainThreadExtensionService`), `statusBarExtensionPoint.ts`, `viewsExtensionPoint.ts` |
| `api/node/` | Desktop ext-host process: `extensionHostProcess.ts` (entry), `extHost.node.services.ts`, node overrides (terminal, task, debug, search, disk FS provider…) |
| `api/worker/` | Web ext-host worker: `extensionHostWorkerMain.ts`, `extensionHostWorker.ts`, `extHost.worker.services.ts` |
| `api/test/` | `browser/` (~94 tests, e.g. `extHost.api.impl.test.ts`), `common/`, `node/` |

### RPC pattern (extHost ↔ mainThread)

1. **Contract**: every cross-process interface and its proxy ID is declared in `src/vs/workbench/api/common/extHost.protocol.ts` — `export const MainContext = { MainThreadDocuments: … }` (UI side) and `ExtHostContext = { ExtHostDocuments: … }` (host side).
2. **Transport**: `src/vs/workbench/services/extensions/common/rpcProtocol.ts` (`class RPCProtocol`) + `proxyIdentifier.ts`, over a `MessagePort` (web worker) or process stream (node).
3. **UI side**: `src/vs/workbench/services/extensions/common/extensionHostManager.ts` creates the `RPCProtocol`, `set()`s each `MainThread*` instance (instantiated via `ExtHostCustomersRegistry` / `api/browser/extensionHost.contribution.ts`) and `getProxy()`s `ExtHostContext` IDs to call into the host.
4. **Host side**: `api/node/extensionHostProcess.ts` / `api/worker/extensionHostWorkerMain.ts` construct `ExtensionHostMain` (`api/common/extensionHostMain.ts`), which builds its own `RPCProtocol` and calls `createApiFactoryAndRegisterActors` (`api/common/extHost.api.impl.ts`): each `extHost*.ts` actor is instantiated, `rpcService.set(ExtHostContext.X, actor)` registers it, and the returned factory *is* the `vscode` module extensions `require()`.
5. **Rule of thumb**: public API method → `extHost.api.impl.ts` → `extHost<Feature>.ts` (host side) → `ExtHostContext.MainThread…` proxy → `mainThread<Feature>.ts` (UI side) → workbench service.

## `electron-browser/` vs `browser/` split

`browser/` runs in **both** desktop and web renderer; `electron-browser/` is desktop-only and may use Electron IPC.

- `electron-browser/desktop.main.ts` — `class DesktopMain` + `export function main()`: reads `INativeWindowConfiguration`, builds the native service collection, instantiates `Workbench`.
- `electron-browser/desktop.contribution.ts` — native configuration registrations/contributions.
- `electron-browser/window.ts` — `class NativeWindow extends BaseWindow` (`browser/window.ts`): menubar commands, zoom, fullscreen via IPC.
- `electron-browser/parts/titlebar/` — native `menubarControl.ts` + titlebar part override; `electron-browser/parts/dialogs/` — native dialog handler.
- `electron-browser/actions/` — `windowActions.ts`, `installActions.ts`, `developerActions.ts`.

## Tests (`test/`)

- `src/vs/workbench/test/browser/` — shell tests: `layout.test.ts`, `part.test.ts`, `actions/`, `parts/` (editor, titlebar, statusbar, sidebar, banner, chat, sessions, partGrid…), plus shared `workbenchTestServices.ts` (mock service bag used across the repo).
- `src/vs/workbench/test/common/` — `common/` tests + `workbenchTestServices.ts`.
- `src/vs/workbench/test/electron-browser/` — native menubar, window actions, tree-sitter tokenization.
- Extension-host tests live under `src/vs/workbench/api/test/` instead.

## Dependencies

- Imports `vs/base`, `vs/platform`, `vs/editor` (and `vs/nls`); nothing in those layers may import workbench.
- Consumed by: `src/vs/code/electron-browser/workbench/` (desktop renderer HTML/entry), `src/vs/code/browser/workbench/` (web), `src/vs/sessions/` (Agents/Sessions window app), and `src/vs/server`/remote server indirectly via `contrib/remote`.
- `contrib/` depends on this page's code (services + `common/contributions.ts` registry), never the reverse.

## Key files to read first

1. `src/vs/workbench/workbench.common.main.ts` — the wiring map.
2. `src/vs/workbench/browser/workbench.ts` + `browser/layout.ts` — shell bootstrap & layout.
3. `src/vs/workbench/services/layout/browser/layoutService.ts` — `Parts` enum, layout contract.
4. `src/vs/workbench/common/contributions.ts` — how features plug in.
5. `src/vs/workbench/api/common/extHost.protocol.ts` — the entire cross-process surface.
6. `src/vs/workbench/api/common/extHost.api.impl.ts` — where `vscode` is assembled.
7. `src/vs/workbench/services/extensions/common/extensionHostManager.ts` + `rpcProtocol.ts` — RPC plumbing.
8. `src/vs/workbench/electron-browser/desktop.main.ts` + `browser/web.main.ts` — the two boot paths.

## Rework notes

- The `*.main.ts` files are import registries: any feature move touches them; expect merge friction and keep sections (`//#region`) tidy.
- The `Parts` enum lives in the **layout service**, not `browser/` — adding/removing a part means coordinated edits in `services/layout/browser/layoutService.ts`, `browser/layout.ts`, `browser/workbench.ts`, and a new `browser/parts/*` dir.
- Newer parts (`SESSIONS_PART`, `CHAT_PART`, `CUSTOM_VIEW_GRID_PART`) and the `browser/parts/sessions|chat|partGrid` dirs are new/rapidly evolving upstream code tied to the Agents window; the `src/vs/sessions/` app reuses them.
- `services/extensions/` + `api/` together form the extension-host boundary; changes there are API-breaking for extensions (proposed-API gating in `services/extensions/common/extensionsProposedApi.ts`).
- Repo status: this is a clean, up-to-date clone of `microsoft/vscode` `main` (no local commits). Nothing here is fork-specific; the Copilot/Agents-era code (sessions, agents mode, agent host, chat parts, appearance customization, management modal) is **new/rapidly evolving upstream** — expect churn and re-verify these areas against upstream before large reworks.
