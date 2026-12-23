# src/vs/base — Foundation Layer

> The lowest layer of the VS Code source: environment-agnostic utilities (`common`), DOM helpers and lightweight UI widgets (`browser`), Node.js helpers (`node`), and a handful of small cross-process "parts" (`parts`). It must never import from `platform/`, `editor/`, `workbench/`, or `sessions/` — everything above builds on base, base builds on nothing but itself.

## At a glance

| Path | Purpose |
| --- | --- |
| `src/vs/base/common/` | Environment-agnostic utilities: arrays, async, events, cancellation, lifecycle, observables, URI, JSON, diff, etc. (~130 entries) |
| `src/vs/base/browser/` | DOM manipulation, keyboard/mouse input, dnd, and the core widget toolkit under `browser/ui/` |
| `src/vs/base/node/` | Node.js helpers: promisified fs, processes, ripgrep, crypto/hash, streams, zip |
| `src/vs/base/parts/` | Five small self-contained feature slices (IPC, storage, request, sandbox, contextmenu) that still obey base's layering rules |
| `src/vs/base/test/` | Unit tests mirroring `common/`, `browser/`, `node/` |
| `src/vs/amdX.ts` | AMD loader shim (legacy `define()` interop for bundled/external AMD modules) |
| `src/vs/nls.ts` | Localization runtime: `localize()` / `localize2()` reading `globalThis._VSCODE_NLS_MESSAGES` |

## Layering rules (enforced)

Defined in `eslint.config.js` (`local/code-layering` rule, plugin at `.eslint-plugin-local/code-layering.ts`). Each folder may import only:

| Folder | May import |
| --- | --- |
| `common` | nothing else (not even browser/node) |
| `node` | `common` |
| `browser` | `common` |
| `electron-browser` | `common`, `browser` |
| `electron-utility` | `common`, `node` |
| `electron-main` | `common`, `node`, `electron-utility` |

`base` as a whole is importable by every higher layer; base itself imports nothing outside `vs/base` plus `vs/nls.ts`/`vs/amdX.ts` shims and vendored third-party code.

## common/ utility families

Grouped; representative files only (directory has ~130 entries).

| Family | Representative files | Notes |
| --- | --- | --- |
| Collections/arrays | `arrays.ts`, `arraysFind.ts`, `collections.ts`, `map.ts`, `set.ts`-style helpers in `collections.ts`, `linkedList.ts`, `prefixTree.ts`, `ternarySearchTree.ts`, `resourceTree.ts` | `resourceTree.ts` is the URI-keyed R-tree used everywhere for file lookups |
| Async | `async.ts` (2.7k lines: `Delayer`, `ThrottledDelayer`, `Barrier`, `DeferredPromise`, `RunOnceScheduler`, `SequencerQueue`, `Promises`), `sequencer` in same file | The single most-imported file in base |
| Cancellation | `cancellation.ts` (`CancellationToken`, `CancellationTokenSource`, `MutableCancellationToken`) | Canonical internal cancellation type; `AbortSignal` adapted only at native boundaries (see `AGENTS.md`) |
| Events | `event.ts` (`Emitter`, `Event`, `EventEmitter`, `Relay`, `AsyncEmitter`, `Stopwatch`) | The `Event<T>` functional stream pattern |
| Lifecycle | `lifecycle.ts` (`Disposable`, `DisposableStore`, `MutableDisposable`, `combinedDisposable`, `toDisposable`) | `IDisposable` contract for the whole codebase |
| Decorators | `decorators.ts` (`memoize`, `debounce`, `throttle`, `once`), `decorators/cancelPreviousCalls.ts` | |
| Observables | `observable.ts` (8-line facade), `observableInternal/` (`base.ts`, `transaction.ts`, `reactions/`, `observables/` — `observableValue.ts`, `derived.ts`, `observableSignal.ts`, `lazyObservableValue.ts`, `map.ts`, `set.ts`, `logging/`, `debugName.ts`) | Real implementation lives in `observableInternal`; import via `observable.ts` facade. `commonFacade/` and `experimental/` subdirs |
| Iterators | `iterator.ts` (`Iterable`, `AsyncIterable` helpers, `stopIteratingWhen`) | Modern code prefers iterators over arrays |
| Strings/text | `strings.ts`, `normalization.ts`, `filters.ts`, `fuzzyScorer.ts`, `search.ts`, `labels.ts`, `markdownLinks.ts`, `linkedText.ts`, `htmlContent.ts`, `charCode.ts` | |
| URI/resources | `uri.ts` (`URI` class), `resources.ts` (URI helpers), `extpath.ts`, `path.ts`, `uriIpc.ts`, `uriTemplate.ts`, `uriTransformer.ts`, `marshalling.ts`, `marshallingIds.ts` | `resources.ts` is the working set for path logic |
| IDs/random | `idGenerator.ts` (`generateUuid` legacy), `uuid.ts` (`generateUuid` v4), `sequence.ts`, `hash.ts` | |
| JSON | `json.ts`, `jsonc.ts`, `jsonEdit.ts`, `jsonSchema.ts`, `jsonFormatter.ts`, `jsonErrorMessages.ts`, `jsonRpcProtocol.ts`, `yaml.ts` | |
| Types/validation | `types.ts` (`Branded`, `isDefined`, `assertType`), `validation.ts`, `equals.ts`, `objects.ts`, `comparers.ts`, `functional.ts`, `controlFlow.ts` (`assertNever`) | |
| Platform/product | `platform.ts` (`isWindows`, `isNative`, `isWeb`, `getAppRoot`), `product.ts` (`IProductConfiguration`), `desktopEnvironmentInfo.ts`, `navigator.ts` | Runtime environment detection (user-agent parsing lives in `platform.ts`) |
| Network | `network.ts` (`Schemas`, `FileAccess`, `AppResourcePath`), `ports.ts`, `sseParser.ts`, `oauth.ts`, `policy.ts`, `managedSettings.ts` | |
| Keys/commands | `keybindings.ts`, `keyCodes.ts`, `keybindingLabels.ts`, `keybindingParser.ts`, `actions.ts`, `iconLabels.ts`, `codicons.ts` + `codiconsLibrary.ts`/`codiconsMetadata.ts`/`codiconsUtil.ts` | |
| Diff/text model primitives | `diff/diff.ts`, `diff/diffChange.ts`, `editArcTracker.ts`, `range.ts`, `history.ts` | Algorithmic core for editor diffs |
| Time/numbers | `date.ts`, `stopwatch.ts`, `performance.ts`, `numbers.ts`, `paging.ts`, `semver/` (vendored) | |
| Color/theming | `color.ts`, `themables.ts`, `image.ts`, `media.ts` | |
| Misc | `errors.ts`, `errorMessage.ts`, `console.ts`, `assert.ts`, `cache.ts`, `lazy.ts`, `buffer.ts`, `stream.ts`, `glob.ts`, `zip.ts` (browser-side), `qrCode.ts`, `process.ts`, `processes.ts` (common types), `product.ts`, `hotReload.ts` + `hotReloadHelpers.ts`, `worker/webWorker.ts` + `worker/webWorkerBootstrap.ts`, `marked/` (vendored), `naturalLanguage/korean.ts`, `ime.ts`, `dataTransfer.ts`, `scrollable.ts`, `layout.ts`, `defaultAccount.ts` | |

## browser/ — DOM utilities & widgets

Top-level DOM/input helpers:

| File | Purpose |
| --- | --- |
| `dom.ts` | 3.1k-line core: `h`/`append`/`removeNode`, `Dimension`, `windowOpen`, `isHTMLElement`, mutation/resize observers |
| `fastDomNode.ts` | Cached DOM node wrapper for hot render paths |
| `domSanitize.ts`, `trustedTypes.ts`, `dompurify/` | Sanitization (DOMPurify vendored) |
| `domStylesheets.ts`, `cssValue.ts`, `overlayLayoutElement.ts` | CSS/style helpers, overlay positioning |
| `keyboardEvent.ts`, `mouseEvent.ts`, `globalPointerMoveMonitor.ts`, `touch.ts` | Normalized input events |
| `dnd.ts` | Drag-and-drop MIME helpers (`DataTransfers` interop) |
| `browser.ts`, `window.ts`, `pixelRatio.ts`, `fonts.ts`, `canIUse.ts` | Window/env introspection |
| `markdownRenderer.ts`, `htmlToMarkdown.ts`, `formattedTextRenderer.ts` | Markdown ⇄ HTML rendering |
| `broadcast.ts`, `indexedDB.ts`, `iframe.ts`, `contextmenu.ts`, `deviceAccess.ts` | Browser API wrappers |
| `animatedValue.ts`, `animationSync.ts` | Animation primitives |
| `performance.ts`, `history.ts` | Perf marks, browser history |

### browser/ui/ — widget toolkit (each is a folder; `widget.ts` is the shared base class)

`actionbar`, `animations`, `aria`, `breadcrumbs`, `button`, `centered`, `codicons`, `contextview`, `countBadge`, `dialog`, `dnd`, `dropdown`, `findinput`, `grid`, `highlightedlabel`, `hover`, `iconLabel`, `icons`, `inputbox`, `keybindingLabel`, `list` (virtualized list — the workbench's workhorse), `menu`, `mouseCursor`, `pixelSpinner`, `progressbar`, `radio`, `resizable`, `sash` (drag handles), `scrollbar`, `segmentedIconToggle`, `selectBox`, `severityIcon`, `splitview` (split layout core), `table`, `toggle`, `toolbar`, `tree` (on top of list).

## node/ — Node.js helpers

| File | Purpose |
| --- | --- |
| `pfs.ts` | `Promises` namespace: promisified fs with retry/`rimraf`/`mkdirp`; the sanctioned fs API |
| `processes.ts` | `ChildProcess` spawn wrapper with tree-kill (`terminateProcess.sh`, `ps.sh`, `ps.ts`) |
| `ripgrep.ts` | Locate/download ripgrep for search |
| `crypto.ts`, `fileHash.ts` | Hashing primitives + file hashing |
| `nodeStreams.ts`, `zip.ts` | Stream helpers, zip read/write (Node side) |
| `id.ts`, `macAddress.ts`, `libc.ts`, `osReleaseInfo.ts`, `osDisplayProtocolInfo.ts`, `windowsVersion.ts`, `unc.ts` | Machine/OS identity & quirks |
| `shell.ts`, `powershell.ts`, `terminalEncoding.ts` | Shell quoting/encoding |
| `profiling.ts`, `nodeCompileCache.ts`, `ports.ts`, `filePublishLock.ts`, `nls.ts` | Profiling, V8 compile cache, port probing, NLS loading in Node |

## parts/ inventory

Every part subdirectory:

| Part | Purpose |
| --- | --- |
| `parts/contextmenu/` | Native (Electron) context-menu model + main/browser channels (`common/contextmenu.ts`, `electron-main/`, `electron-browser/`) |
| `parts/ipc/` | IPC abstractions: `common/ipc.ts` (protocol/channels), `ipc.net.ts` (socket-based), `ipc.mp.ts` (message ports), `ipc.electron.ts`, `node/ipc.cp.ts` (child-process), `electron-main/ipcMain.ts`, `common/webSocketFraming.ts` |
| `parts/request/` | HTTP request abstraction: `common/request.ts` (stream API), `common/fetch.ts` + `requestImpl.ts` (fetch impl) |
| `parts/sandbox/` | Electron sandbox/renderer isolation: `common/sandboxTypes.ts`, `electron-browser/preload.ts` + `preload-aux.ts` + `globals.ts`, `node/electronTypes.ts` |
| `parts/storage/` | Key-value storage database: `common/storage.ts` (`IStorageDatabase` interface), `node/storage.ts` (SQLite-backed impl) |

## Key concepts & patterns

- **Event<T>**: `(listener, thisArgs?, disposables?) => IDisposable` — push streams built by `Emitter` (`common/event.ts`); relays/multiplexers compose them.
- **CancellationToken**: `common/cancellation.ts`; long-running APIs take one token; `AbortSignal` only at native/3rd-party boundaries.
- **Disposable**: `common/lifecycle.ts`; every listener/subscription returns `IDisposable` collected into `DisposableStore`.
- **Observables**: real code in `common/observableInternal/`, public surface re-exported by `common/observable.ts`; transaction-based fine-grained reactivity (`derived`, `observableValue`, `autorun`, `autorunDelta`).
- **Environment split**: same-name files across `common`/`browser`/`node` (e.g. `zip.ts`, `processes.ts`, `ports.ts`, `performance.ts`, `history.ts`) are resolved per-target at build time — never import a `browser` file from `common`.
- **ESM + `.js` specifiers**: all imports use `.js` extensions; base is fully ESM.

## Dependencies

- **Uses**: nothing outside `vs/base` (plus `vs/nls.ts`, `vs/amdX.ts`, vendored `marked`/`semver`/`dompurify`).
- **Used by**: every other layer — `platform/`, `editor/`, `workbench/`, `code/`, `sessions/`, CLI, server bootstraps (`src/bootstrap-*.ts`).

## Localization / AMD shims

- `src/vs/nls.ts` — `localize()`/`localize2()`/`getNLSLanguage()` reading `globalThis._VSCODE_NLS_MESSAGES`; build-time extraction rewrites call sites; `pseudo` language for testing. Node-side message loading in `src/vs/base/node/nls.ts`.
- `src/vs/amdX.ts` — AMD `define()` interop: buffers `DefineCall`s, resolves external AMD modules (e.g. from `node_modules.asar`), used by the loader in `src/bootstrap-*`; not part of day-to-day base work.

## Tests

- Mirror the source tree: `src/vs/base/test/common/` (~93 entries), `test/browser/` (incl. `test/browser/ui/` with 21 per-widget dirs), `test/node/` (with `fixtures/` and `__snapshots__`).
- Naming: `<file>.test.ts` next to its sibling; perf tests `*.perf.test.ts`; integration `*.integrationTest.ts` (e.g. `test/node/processes/processes.integrationTest.ts`).
- Shared test infra in `test/common/`: `timeTravelScheduler.ts` (deterministic async), `mock.ts`, `snapshot.ts`, `executionGraph.ts`, `virtualScheduling/`, `observables/` + `observableInternal/` test suites.

## Key files to read first

- `src/vs/base/common/event.ts` — the `Emitter`/`Event` pattern used by all ~10k listeners in the app.
- `src/vs/base/common/lifecycle.ts` — `Disposable`/`DisposableStore`; memory-management contract everywhere.
- `src/vs/base/common/cancellation.ts` — cancellation contract (see `AGENTS.md` cancellation guidance).
- `src/vs/base/common/async.ts` — scheduling/queueing toolbox; imported nearly everywhere.
- `src/vs/base/common/observable.ts` + `common/observableInternal/` — the reactive core newer code migrates toward.
- `src/vs/base/common/uri.ts` + `common/resources.ts` — `URI` and path semantics; most bugs live here.
- `src/vs/base/common/platform.ts` — runtime environment flags (`isWeb`, `isNative`, `isWindows`…).
- `src/vs/base/browser/dom.ts` — the DOM toolbox; know before touching any UI.
- `src/vs/base/browser/ui/list/list.ts` + `ui/tree/` + `ui/splitview/` — the virtualized widgets underpinning all workbench views.
- `src/vs/base/node/pfs.ts` — the only sanctioned fs access path in Node layers.
- `src/vs/base/parts/ipc/common/ipc.ts` — the channel/protocol model behind all process boundaries.
- `eslint.config.js` (codeLayers block, ~line 27) — the machine-checked layering contract.

## Rework notes

- **Layering is lint-enforced** (`local/code-layering`): a `common → browser` or `base → platform` import fails lint; don't "fix" by moving code up — split the file per environment instead.
- **Name-collision splits** (`zip.ts`, `processes.ts`, `ports.ts`, `performance.ts`, `history.ts` exist in 2–3 environments): when editing one, check whether the sibling in another folder needs the same change.
- `common/observable.ts` is a thin facade — extend `observableInternal/`, never add API surface directly to the facade.
- Vendored code (`common/marked/`, `common/semver/`, `browser/dompurify/`) has `cgmanifest.json`/license files; don't refactor it.
- `parts/` is not a dumping ground: each part is a minimal cross-process slice; heavier service code belongs in `vs/platform/`.
- `test/common/timeTravelScheduler.ts` is required for any async test work in base — reuse it rather than real timers.
- Fork status: `origin` is `microsoft/vscode` and recent history is upstream; **no fork-specific additions detected in `src/vs/base/`** — treat everything here as upstream code and keep diffs minimal to ease rebases.
