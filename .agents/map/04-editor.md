# src/vs/editor — Editor Core

The editor core: a framework-agnostic text editor (TextModel + viewModel + DOM view) that ships both inside the workbench and standalone as the `monaco-editor` npm package. Everything here must stay free of workbench dependencies; the public standalone surface is frozen in `src/vs/monaco.d.ts`. This repo is a clean clone of `microsoft/vscode` main and this area's history is all upstream commits — nothing fork-specific here.

## At a glance

| Area | What lives there |
| --- | --- |
| `src/vs/editor/editor.main.ts` | Standalone (Monaco) entry: imports `editor.all` + standalone-only features, re-exports `editor.api` |
| `src/vs/editor/editor.api.ts` | Builds the `monaco` global API object (`monaco.editor`, `monaco.languages`) |
| `src/vs/editor/editor.all.ts` | Side-effect import list that registers core widget + every contrib; workbench loads this too |
| `src/vs/editor/editor.worker.start.ts` | Web-worker bootstrap for the monaco-editor distribution (RPC to `EditorWorker`) |
| `src/vs/monaco.d.ts` | Generated public API declaration (276 KB) — the API contract for Monaco |
| `src/tsconfig.monaco.json` | Type-check scope proving Monaco independence: editor + `base/{common,browser}` + `platform/*/common|browser` only |
| `src/vs/editor/common/` | DOM-free core: model, cursor, viewModel, layout, config, services interfaces, languages, diff |
| `src/vs/editor/browser/` | DOM layer: widget, view parts, controller/input, browser service impls, GPU renderer |
| `src/vs/editor/contrib/` | 60 editor contributions (features), each `common?/browser/test?` |
| `src/vs/editor/standalone/` | Standalone-only glue: minimal service set, theme service, public API factories, Monarch |
| `src/vs/editor/test/` | Unit tests mirroring `common/`, `browser/`, `node/` |

## Layering

Strict one-way layering, enforced by `src/tsconfig.monaco.json` for the Monaco build:

- `common/` — no DOM. Data structures, algorithms, **service interfaces** (`common/services/*.ts` defines e.g. `IModelService`, `ILanguageFeaturesService`, `IEditorWorkerService`).
- `browser/` — DOM widget + **service implementations** (e.g. interface `IEditorWorkerService` in common, impl in `browser/services/editorWorkerService.ts`).
- `contrib/` and `standalone/` — sit on top; contribs register via `registerEditorContribution` (`browser/editorExtensions.ts`) and are pulled in only by `editor.all.ts`.
- `standalone/browser/standaloneServices.ts` provides a minimal service collection so Monaco runs without the workbench; the workbench instead binds real `vs/platform/*` services around the same editor code.

## common/ — major areas

| Dir/file | Purpose (representative files) |
| --- | --- |
| `common/core/` | Value types & text primitives: `position.ts`, `range.ts`, `selection.ts`, `edits/stringEdit.ts` (immutable edit ops), `text/abstractText.ts`, `wordHelper.ts` |
| `common/model/` | `textModel.ts` = the `TextModel` document; `pieceTreeTextBuffer/` (piece-tree buffer), `bracketPairsTextModelPart/` (bracket tree), `guidesTextModelPart.ts`, `editStack.ts` (undo/redo), `intervalTree.ts` (decorations), `textModelSearch.ts`, `mirrorTextModel.ts` (worker-side replica) |
| `common/cursor/` | `cursor.ts` + `cursor*Operations.ts` — all cursor/selection/edit operations, multi-cursor via `cursorCollection.ts`; `common/cursorCommon.ts` shared types |
| `common/viewModel/` | `viewModelImpl.ts` — maps model lines to screen lines (wrapping, `modelLineProjection.ts`, `monospaceLineBreaksComputer.ts`, `glyphLanesModel.ts`, `overviewZoneManager.ts`) |
| `common/viewLayout/` | Pure layout math: `viewLayout.ts`, `linesLayout.ts`, `lineHeights.ts`, `viewLineRenderer.ts` (renders a line to `RenderLineOutput` without DOM) |
| `common/config/` | `editorOptions.ts` (every editor option, typed schema), `editorConfiguration.ts`, `fontInfo.ts`, `diffEditor.ts` |
| `common/services/` | Service interfaces + shared impls: `modelService.ts`, `languageFeaturesService.ts`, `languagesRegistry.ts`, `editorWorker.ts` (worker entry class), `semanticTokens*`, `markerDecorationsService.ts`, `textModelSync/` (worker sync protocol), `treeSitter/` |
| `common/tokens/` | Token storage: `lineTokens.ts`, `contiguousTokensStore.ts`, `sparseMultilineTokens.ts` |
| `common/languages/` + `common/languages.ts` | Language registry, provider interfaces (`CodeActionProvider` etc.), `languageConfigurationRegistry.ts`, `supports/` (onEnter, indentRules, brackets); `languages.ts` is the big provider/API module |
| `common/diff/` | Diff algorithms: `linesDiffComputers.ts` (default/legacy/external), `defaultLinesDiffComputer/`, `rangeMapping.ts` |
| `common/commands/` | Primitive edit commands (replace, shift, surround, trim whitespace) |
| Top-level files | `editorCommon.ts` (`IEditorContribution` contract), `editorTheme.ts`, `editorContextKeys.ts`, `editorAction.ts`, `standalone/standaloneEnums.ts` (enum copies for the standalone API) |

## browser/ — major areas

| Dir | Purpose |
| --- | --- |
| `browser/widget/codeEditor/` | `codeEditorWidget.ts` = `CodeEditorWidget` (the editor object); `codeEditorContributions.ts` = contrib registry/instantiation policy; `embeddedCodeEditorWidget.ts` |
| `browser/widget/diffEditor/` | `diffEditorWidget.ts` + `diffEditorViewModel.ts` + `components/` & `features/` (side-by-side/inline diff UI) |
| `browser/widget/multiDiffEditor/` | Virtualized multi-file diff list (source control view) |
| `browser/widget/markdownRenderer/` | Standalone markdown renderer widget (used by hover etc.) |
| `browser/view/` | View composition pieces: `viewPart.ts` (base render part), `dynamicViewOverlay.ts` (overlay base), `viewController.ts`, `viewLayer.ts` (CSS layer ids), `renderingContext.ts` |
| `browser/viewParts/` | ~30 render parts: `viewLines/`, `viewCursors/`, `selections/`, `margin/`, `lineNumbers/`, `minimap/`, `overviewRuler/`, `editorScrollbar/`, `contentWidgets/`, `overlayWidgets/`, `viewZones/`, `indentGuides/`, plus GPU variants `viewLinesGpu/`, `editorViewGpu/`, `rulersGpu/`, `gpuMark/` |
| `browser/controller/` | Input: `mouseHandler.ts`, `pointerHandler.ts`, `mouseTarget.ts`, `dragScrolling.ts`, `editContext/` (two input implementations: `textArea/textAreaEditContext.ts` and `native/nativeEditContext.ts` using the browser EditContext API) |
| `browser/services/` | Impls: `codeEditorService.ts` (shared editor state: options, models, reference resolution), `editorWorkerService.ts` (main-thread half of worker RPC), `bulkEditService.ts`, `openerService.ts`, `markerDecorations.ts` |
| `browser/config/` | DOM font measurement: `domFontInfo.ts`, `charWidthReader.ts`, `fontMeasurements.ts`, `editorConfiguration.ts` |
| `browser/gpu/` | Experimental WebGPU renderer: `viewGpuContext.ts`, `atlas/` (texture atlases), `raster/` (glyph rasterization), `rectangleRenderer.wgsl.ts` (shader), `renderStrategy/` |
| Top-level files | `view.ts` = the `View` composition root wiring all parts; `editorBrowser.ts` (`ICodeEditor`/`IDiffEditor` interfaces); `observableCodeEditor.ts` (observable wrapper around ICodeEditor); `coreCommands.ts`; `editorExtensions.ts` (`EditorAction`, contribution registration) |

## contrib inventory

All under `src/vs/editor/contrib/<name>/`; each is an `IEditorContribution` and/or `EditorAction` registered from its `*contribution*.ts` file (imported by `editor.all.ts`).

| Contrib | Purpose |
| --- | --- |
| `anchorSelect` | Set a selection anchor, then select from anchor to cursor |
| `bracketMatching` | Highlight matching bracket; commands to select/jump to the pair |
| `caretOperations` | Caret ops: move caret by line up/down, transpose characters |
| `clipboard` | Copy/cut/paste commands and clipboard data handling |
| `codeAction` | Quick fixes / refactorings: lightbulb, code action menu, auto-fix |
| `codelens` | Render and execute CodeLens items above lines |
| `colorPicker` | Color decorations + inline color picker widget |
| `comment` | Toggle/indent line and block comments |
| `contextmenu` | Custom editor context menu |
| `cursorUndo` | Undo/redo of cursor and selection positions |
| `diffEditorBreadcrumbs` | Breadcrumbs contribution for the diff editor |
| `dnd` | Drag-and-drop of text within the editor |
| `documentSymbols` | Document symbol provider commands (outline data) |
| `dropOrPasteInto` | Smart paste/drop via providers (paste as URI, etc.) |
| `editorState` | Shared helper: save/restore editor state across async operations |
| `find` | Find/replace widget and incremental search |
| `floatingMenu` | Floating toolbar menu near the selection (experimental) |
| `folding` | Folding ranges, folding controls in the margin |
| `fontZoom` | Zoom editor font in/out commands |
| `format` | Format document/range actions; formatter conflict picker |
| `gotoError` | Navigate between errors/warnings markers |
| `gotoSymbol` | Go to definition/declaration/implementation/type def/references + peek |
| `gpu` | Commands to toggle the experimental GPU-rendered editor view |
| `hover` | Content hover (with markdown renderer) and editor help |
| `indentation` | Reindent lines, detect indentation from content |
| `inlayHints` | Render inlay hints (type hints) from providers |
| `inlineCompletions` | Ghost-text inline completions (the Copilot-facing API) |
| `inlineProgress` | Small progress spinner at the cursor position |
| `insertFinalNewLine` | Command to insert a final newline |
| `lineSelection` | Expand selection to full lines |
| `linesOperations` | Copy/move/delete/duplicate/sort lines, case transforms |
| `linkedEditing` | Linked editing of matching regions (e.g. HTML tags) |
| `links` | Detect and open document links in text |
| `longLinesHelper` | Guard against extremely long lines (skip heavy rendering) |
| `message` | Lightweight status-message service for editor commands |
| `middleScroll` | Middle-click-to-scroll gesture |
| `multicursor` | Add cursors above/below, to line ends, in selection |
| `parameterHints` | Signature help widget |
| `peekView` | Peek view container UI (references, definition peek) |
| `placeholderText` | Placeholder text for empty editors |
| `quickAccess` | Quick access for commands/symbols/lines from the editor |
| `readOnlyMessage` | Show a message when editing a read-only editor |
| `rename` | Rename symbol inline UI |
| `sectionHeaders` | Detect section headers and render them (embedded editors) |
| `semanticTokens` | Fetch document/viewport semantic tokens, merge with syntax tokens |
| `smartSelect` | Expand / shrink selection |
| `snippet` | Snippet sessions (`SnippetController2`), tab stops |
| `stickyScroll` | Pin enclosing scopes as sticky headers at top |
| `structuralDiff` | Syntax-aware structural diff computation for the diff editor |
| `suggest` | IntelliSense completion widget + controller (largest contrib) |
| `symbolIcons` | Icon classes for symbol kinds |
| `toggleTabFocusMode` | Toggle Tab-focus mode (accessibility) |
| `tokenization` | Debug command to dump tokens for a range |
| `unicodeHighlighter` | Highlight ambiguous/invisible/unusual Unicode characters |
| `unusualLineTerminators` | Detect & remove U+2028/U+2029 line terminators |
| `wordHighlighter` | Highlight other occurrences of the word under the cursor |
| `wordOperations` | Word-based select/move/delete commands |
| `wordPartOperations` | Sub-word (camelCase-aware) variants of the above |
| `zoneWidget` | Base class for widgets anchored in a view zone (peek zones) |

## standalone/ — what makes Monaco standalone

- `standalone/browser/standaloneServices.ts` — registers a minimal service collection (instantiation service, keybinding service, context key service, …) so the editor runs with zero workbench.
- `standalone/browser/standaloneThemeService.ts` + `standalone/common/themes.ts` — self-contained theme/color-registry implementation; `standalone-tokens.css` for default token colors.
- `standalone/browser/standaloneEditor.ts` / `standaloneLanguages.ts` — implement `createMonacoEditorAPI()` / `createMonacoLanguagesAPI()` consumed by `editor.api.ts` (`monaco.editor.create`, `languages.registerTextMateLanguage`-style APIs).
- `standalone/browser/standaloneCodeEditor.ts` — `StandaloneCodeEditor`/`StandaloneEditor` adding standalone-only behaviors (quick input, simple suggestions).
- `standalone/browser/colorizer.ts` — headless syntax highlighting to HTML (no editor instance).
- `standalone/browser/` extras: `quickInput/`, `quickAccess/`, `inspectTokens/`, `referenceSearch/`, `toggleHighContrast/`, `iPadShowKeyboard/`, `standaloneWebWorker.ts`, `standaloneTreeSitterLibraryService.ts`.
- `standalone/common/monarch/` — the Monarch tokenizer DSL used by `languages.setMonarchTokensProvider`.

## Monaco build (pointer only)

- `build/gulpfile.editor.ts` — extracts editor sources into a standalone tree, applies `build/lib/monacoConditionals.ts` (strips `// #region monaco-md:ignore` etc.), bundles, and regenerates `src/vs/monaco.d.ts` via `build/lib/monaco-api.ts` using `build/monaco/monaco.d.ts.recipe` + `monaco.usage.recipe`.
- `build/monaco/` — npm package template for the published `monaco-editor` (`package.json`, READMEs, LICENSE, `version.txt`).
- `test/monaco/` — smoke-tests the packaged distribution (`pnpm run bundle && pnpm run test`).

## Key concepts & patterns

- **TextModel vs viewModel**: `common/model/textModel.ts` holds the document (piece-tree buffer, decorations, undo stack) with no notion of fonts/wrapping; `common/viewModel/viewModelImpl.ts` projects model lines onto *screen* lines (wrapping, injected text, view zones). Rendering and cursor math work on screen coordinates; APIs speak model coordinates.
- **Layout/render split**: `common/viewLayout/viewLineRenderer.ts` computes line rendering as pure data; `browser/viewParts/viewLines/` paints it. `viewLayout.ts` maintains `linesLayout.ts` (heights) and viewport data — the hot path for scrolling.
- **Editor services**: interfaces in `common/services/`, workbench impls in `vs/platform/*` or bound in `vs/editor/browser/services/`, standalone impls in `standalone/browser/standaloneServices.ts`. The editor never imports `vs/workbench`.
- **Contributions**: `registerEditorContribution(id, ctor, instantiation)` (`browser/editorExtensions.ts`) + `codeEditorContributions.ts` lazily instantiates per-editor instances (`BeforeModel`/`AfterFirstRender`/`Lazy`). All wiring happens via `editor.all.ts` imports.
- **Worker offloading**: tokenization, diffing, bracket-pair computation and word-completion run in a web worker (`common/services/editorWorker.ts` + `browser/services/editorWorkerService.ts` RPC, models mirrored via `common/services/textModelSync/` and `common/model/mirrorTextModel.ts`).
- **Language features**: provider interfaces in `common/languages.ts` / `common/languages/`; `LanguagesRegistry` (`common/services/languagesRegistry.ts`) + `languageConfigurationRegistry.ts` map selectors → providers/config; contribs consume them via `ILanguageFeaturesService`.
- **Input handling**: two interchangeable edit contexts (`textArea` textarea-based, `native` EditContext API) behind `browser/controller/editContext/editContext.ts`.
- **GPU rendering path**: experimental WebGPU view (`browser/gpu/`, `viewParts/*Gpu`) toggled via `contrib/gpu`; DOM path remains the default.

## Dependencies

- **Uses**: `vs/base/{common,browser}` only, plus a curated subset of `vs/platform/*/common|browser` (see `src/tsconfig.monaco.json` includes/excludes). No `vs/workbench`, no `vs/editor` → workbench imports.
- **Used by**: `src/vs/workbench/` (binds platform services, imports `editor.all`), the Monaco distribution (`editor.main.ts` → `monaco.d.ts`), `extensions/` via the published package.

## Tests

- Colocated under `src/vs/editor/test/` mirroring source layout: `test/common/` (model, core, viewModel, viewLayout, services…), `test/browser/` (widget, view, viewParts, gpu…), `test/node/` (diffing). Helpers: `test/common/testTextModel.ts`, `test/browser/testCodeEditor.ts`, `test/browser/editorTestServices.ts`.
- Run via the repo-wide runners: `./scripts/test.sh` (Electron, see `test/unit/README.md`, supports `--run`/`--glob`/`--workers`), `pnpm run test-browser` (Playwright chromium/webkit), and `test/monaco/` for the packaged Monaco smoke test.

## Key files to read first

- `src/vs/editor/editor.all.ts` — the feature wiring list.
- `src/vs/editor/browser/widget/codeEditor/codeEditorWidget.ts` — `CodeEditorWidget`, the central editor object.
- `src/vs/editor/browser/view.ts` — the DOM `View` composition root.
- `src/vs/editor/common/model/textModel.ts` — the document model.
- `src/vs/editor/common/viewModel/viewModelImpl.ts` — model→screen projection.
- `src/vs/editor/common/config/editorOptions.ts` — every option, one typed schema.
- `src/vs/editor/browser/editorBrowser.ts` — `ICodeEditor`/`IDiffEditor` public interfaces.
- `src/vs/editor/browser/editorExtensions.ts` — how contribs/actions register.
- `src/vs/editor/common/services/modelService.ts` + `src/vs/editor/common/services/languageFeaturesService.ts` — the two service hubs.
- `src/vs/editor/standalone/browser/standaloneServices.ts` — the minimal runtime that proves layering.
- `src/vs/editor/common/viewLayout/viewLineRenderer.ts` — the rendering hot path (pure).
- `src/vs/monaco.d.ts` — the frozen public API surface.

## Rework notes

- **Render loop**: `ViewImpl` (browser/view.ts) → `viewParts/viewLines` → `common/viewLayout/viewLineRenderer.ts`; viewport-only rendering via `viewLinesViewportData.ts`. Any change here is performance-critical (large files, fast scrolling).
- **Hot paths**: piece-tree buffer edits (`common/model/pieceTreeTextBuffer/`), token store lookups (`common/tokens/`), line-height/offset math (`linesLayout.ts`), decoration interval tree, `cursor.ts` operations.
- **Worker RPC** (`editorWorkerService` ↔ `editorWorker`) is a compatibility boundary — protocol changes break the published Monaco worker.
- **API freeze**: anything reachable from `editor.api.ts` must keep `monaco.d.ts` stable; the build regenerates and checks it (`build/lib/monaco-api.ts`).
- **GPU renderer** (`browser/gpu/`) is new and experimental — parallel DOM and GPU render paths must be kept in sync when touching view parts.
- `contrib/suggest`, `contrib/inlineCompletions`, `contrib/hover`, and `widget/diffEditor` are the largest/most complex contribs; `widget/multiDiffEditor` has custom virtualization worth care.
