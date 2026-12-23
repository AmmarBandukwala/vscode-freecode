# extensions/ & src/vscode-dts — Bundled Extensions & Public API

`extensions/` holds the ~96 built-in extensions that ship with every VS Code build: TextMate grammars, language-server clients, feature extensions (git, copilot, npm…), themes, and the test harnesses. `src/vscode-dts/` holds the single public API contract (`vscode.d.ts`) plus 192 proposed-API files that extensions opt into via `enabledApiProposals`. Together they define the boundary between the workbench core and everything that ships as an "extension".

**Fork status (verified):** `origin` is `https://github.com/microsoft/vscode.git` and `HEAD` is exactly `origin/main` (0 local commits). **There are no fork-specific extensions.** The candidates flagged as possible fork additions — `copilot`, `prompt-basics`, `pdf-preview`, `mermaid-markdown-features`, `theme-modern-icons` — are all recent *upstream* microsoft/vscode additions (added via upstream PRs #249569, #346100, #352005, #352486; copilot's tree is full of upstream PR commits). They are "new relative to older VS Code releases", not fork additions.

## Workspace layout

- `extensions/package.json` — workspace root `vscode-extensions`; holds dependencies *shared by all extensions*: `typescript ^6.0.3`, `esbuild 0.28.1`, `@parcel/watcher`, `minimatch`, `path-browserify`, `vscode-grammar-updater`.
- `pnpm-workspace.yaml` (repo root) — lists `extensions` plus each *compiled* extension as a workspace package (e.g. `extensions/git`, `extensions/copilot`, `extensions/copilot/chat-lib`, `extensions/json-language-features` + `/server`, `extensions/html-language-features` + `/server`, `extensions/css-language-features` + `/server`). Grammar-only and theme extensions are **not** workspace packages (no deps). Notable settings: `hoistWorkspacePackages: false` (so workspace packages named `git`, `npm`, `gulp`, `emmet` don't shadow real npm packages), `minimumReleaseAge: 10080` with an exclude list (`@github/copilot*`, `@microsoft/copilot-sdk*`, `@openai/codex*`, …), and an override mapping `pdfjs-dist>@napi-rs/canvas` to `-` for `pdf-preview`.
- Shared build plumbing at `extensions/` root: `esbuild-common.mts`, `esbuild-extension-common.mts`, `esbuild-webview-common.mts` (+ `esbuild-common.test.mts`) — shared esbuild config used by each extension's `esbuild.mts`; `tsconfig.base.json` — base config every extension tsconfig extends; `CONTRIBUTING.md` — canonical anatomy of a built-in extension (`package.json`, `src/`, `tsconfig.json`, `esbuild.mts`, `.vscodeignore`; `out/` = dev build, `dist/` = production bundle); `cgmanifest.json`.
- Every publisher is `vscode` except `copilot`, whose publisher is `GitHub`.
- Extension-adjacent workspace packages *outside* `extensions/` (also in `pnpm-workspace.yaml` and the gulpfile `compilations` list): `.vscode/extensions/vscode-selfhost-import-aid`, `.vscode/extensions/vscode-selfhost-test-provider`, `.vscode/extensions/vscode-pr-pinger` — team self-host tooling extensions, not shipped.

### Quick counts

| Category | Count |
|---|---|
| Language syntax / basic grammars | 48 |
| Language intelligence (client/server) | 6 |
| Feature extensions | 26 |
| Themes (color + icon) | 12 |
| Test / dev extensions | 4 |
| Other (`types`, not an extension) | 1 |
| **Directories total** | **97** (96 extensions) |

## Extension inventory

97 directories: **96 extensions + 1 support folder** (`types`). Every extension directory has a `package.json` (verified). Counts: 48 grammars, 6 language-intelligence, 26 feature, 12 themes, 4 test/dev, 1 other.

### (a) Language syntax / basic grammars (48) — grammar-only, no code, not workspace packages

Each contributes `contributes.languages` + a TextMate grammar in `syntaxes/` and editor config in `language-configuration.json`.

| Directory | Language |
|---|---|
| `extensions/bat` | Windows Batch |
| `extensions/clojure` | Clojure |
| `extensions/coffeescript` | CoffeeScript |
| `extensions/cpp` | C/C++ |
| `extensions/csharp` | C# |
| `extensions/css` | CSS/Less/SCSS basic grammar |
| `extensions/dart` | Dart |
| `extensions/diff` | Diff/patch |
| `extensions/docker` | Dockerfile |
| `extensions/dotenv` | .env files |
| `extensions/fsharp` | F# |
| `extensions/go` | Go |
| `extensions/groovy` | Groovy |
| `extensions/handlebars` | Handlebars |
| `extensions/hlsl` | HLSL shaders |
| `extensions/html` | HTML |
| `extensions/ini` | INI/properties |
| `extensions/java` | Java |
| `extensions/javascript` | JavaScript (+ regex injection) |
| `extensions/json` | JSON/JSONC |
| `extensions/julia` | Julia |
| `extensions/latex` | LaTeX/BibTeX |
| `extensions/less` | Less |
| `extensions/log` | Log files |
| `extensions/lua` | Lua |
| `extensions/make` | Makefiles |
| `extensions/markdown-basics` | Markdown basic grammar |
| `extensions/objective-c` | Objective-C |
| `extensions/perl` | Perl/POD |
| `extensions/php` | PHP basic grammar |
| `extensions/powershell` | PowerShell |
| `extensions/prompt-basics` | Prompt/Instructions docs (`.prompt.md`, `.instructions.md`) syntax highlighting — *upstream addition (2025)* |
| `extensions/pug` | Pug/Jade |
| `extensions/python` | Python basic grammar |
| `extensions/r` | R |
| `extensions/razor` | Razor (C# HTML) |
| `extensions/restructuredtext` | reStructuredText |
| `extensions/ruby` | Ruby |
| `extensions/rust` | Rust |
| `extensions/scss` | SCSS |
| `extensions/shaderlab` | ShaderLab |
| `extensions/shellscript` | Shell script |
| `extensions/sql` | SQL |
| `extensions/swift` | Swift |
| `extensions/typescript-basics` | TypeScript basic grammar |
| `extensions/vb` | Visual Basic |
| `extensions/xml` | XML/XSL/DTD |
| `extensions/yaml` | YAML |

### (b) Language intelligence (6) — client (+ bundled language server) extensions

| Directory | What it provides | Entry |
|---|---|---|
| `extensions/typescript-language-features` | JS/TS IntelliSense via tsserver; also `web/` (browser) variant | `main: ./out/extension`, `browser: ./dist/browser/extension` |
| `extensions/json-language-features` | JSON validation/completion via `json-language-features/server` (client+server packages) | `client/out/node/jsonClientMain` |
| `extensions/html-language-features` | HTML/CSS-in-HTML intelligence via `html-language-features/server` | `client/out/node/htmlClientMain` |
| `extensions/css-language-features` | CSS/SCSS/Less intelligence via `css-language-features/server` | `client/out/node/cssClientMain` |
| `extensions/markdown-language-features` | Markdown preview, smart editing, link/path completion, diagnostics; also activates on `prompt` language | `out/extension`, `browser: ./dist/browser/extension` |
| `extensions/php-language-features` | PHP validation via built-in PHP linter | `out/phpMain` |

### (c) Feature extensions (26) — ship product capabilities

| Directory | What it provides | Entry / activation |
|---|---|---|
| `extensions/git` | Full Git integration (183 commands, 35 enabled proposals); depends on `vscode.git-base` | `main: ./out/main`, `*` |
| `extensions/git-base` | Git file-system utilities, git-config/diff/commit grammars shared by git/github | `out/extension.js`, `*` |
| `extensions/github` | GitHub integration: PR create/publish, `github://` scheme, repo detection | `out/extension.js`, `*` |
| `extensions/github-authentication` | GitHub OAuth auth provider (`github`, `github-enterprise`) | `out/extension.js` |
| `extensions/microsoft-authentication` | Microsoft Entra ID auth provider (uses `packageMocks/keytar` override) | `out/extension.js` |
| `extensions/copilot` | **GitHub Copilot Chat** (publisher `GitHub`, ~46 MB): chat participant, agent mode, tools, `chat-lib/` sub-package | `dist/extension`, `onStartupFinished` — *upstream addition, now in core repo* |
| `extensions/configuration-editing` | IntelliSense/safe edits for `settings.json`, `keybindings.json`, `settings_sync` JSON | `out/configurationEditingMain` |
| `extensions/emmet` | Emmet abbreviation expansion (node + browser worker) | `out/node/emmetNodeMain` |
| `extensions/npm` | npm script task provider, dependency upgrades | `out/npmMain`, `onTaskType:npm` |
| `extensions/grunt` | Grunt task provider | `out/main`, `onTaskType:grunt` |
| `extensions/gulp` | Gulp task provider | `out/main`, `onTaskType:gulp` |
| `extensions/jake` | Jake task provider | `out/main`, `onTaskType:jake` |
| `extensions/merge-conflict` | Inline merge-conflict decorators and code lens | `out/mergeConflictMain`, `onStartupFinished` |
| `extensions/search-result` | Read-only editor for "Search: Find in Files" results | `out/extension.js`, `onLanguage:search-result` |
| `extensions/references-view` | References / call-hierarchy / type-hierarchy side panel | `out/extension`, command-activated |
| `extensions/simple-browser` | Minimal webview browser (`simpleBrowser.api.open`) | `out/extension` |
| `extensions/terminal-suggest` | Terminal shell-integration completions (commands, flags, paths) | `out/terminalSuggestMain`, `onTerminalShellIntegration:*` |
| `extensions/debug-auto-launch` | Node.js `--inspect` auto-attach | `out/extension`, `onStartupFinished` |
| `extensions/debug-server-ready` | "Server ready" action to open URL/port on debug | `out/extension`, `onDebugResolve` |
| `extensions/extension-editing` | Lints extension manifests (icon paths, bundle sizes, markdown links) | `out/extensionEditingMain`, `onLanguage:json` |
| `extensions/ipynb` | `.ipynb` notebook serializer + update-notebook command | `out/ipynbMain.node.js`, `browser: ./dist/browser/ipynbMain.browser.js` |
| `extensions/notebook-renderers` | Built-in output renderers (html, image, error, json, ansi…) | notebookRenderer contributions, no main |
| `extensions/markdown-math` | KaTeX math in Markdown preview/notebooks | `out/extension` |
| `extensions/tunnel-forwarding` | Auto port-forwarding for ports detected in terminals | `out/extension`, `onTunnel` |
| `extensions/pdf-preview` | Built-in PDF viewer custom editor on pdf.js | `out/extension`, `browser: ./dist/browser/extension` — *upstream addition (#346100)* |
| `extensions/mermaid-markdown-features` | Mermaid diagrams in Markdown preview, notebooks and chat (incl. experimental flowchart editing) | `out/extension`, webview-activated — *upstream addition (#352005)* |

### (d) Themes (12) — color themes + icon themes, no code

| Directory | What it provides |
|---|---|
| `extensions/theme-defaults` | The default color themes: `themes/` has `dark_vs/dark_plus/dark_modern`, `light_*`, `hc_*`, plus new `2026-dark.json`/`2026-light.json`; `fileicons/` has the minimal icon theme (`vs_minimal-icon-theme.json`) |
| `extensions/theme-abyss` | Abyss color theme |
| `extensions/theme-kimbie-dark` | Kimbie Dark color theme |
| `extensions/theme-monokai` | Monokai color theme |
| `extensions/theme-monokai-dimmed` | Monokai Dimmed color theme |
| `extensions/theme-quietlight` | Quiet Light color theme |
| `extensions/theme-red` | Red color theme |
| `extensions/theme-solarized-dark` | Solarized Dark color theme |
| `extensions/theme-solarized-light` | Solarized Light color theme |
| `extensions/theme-tomorrow-night-blue` | Tomorrow Night Blue color theme |
| `extensions/theme-seti` | Seti file-icon theme |
| `extensions/theme-modern-icons` | "VS Code Modern Icons" monochrome + color file-icon themes — *upstream addition (#352486)* |

### (e) Test / dev extensions (4)

| Directory | What it provides |
|---|---|
| `extensions/vscode-api-tests` | Integration tests for the extension API (run against real API surface) |
| `extensions/vscode-colorize-tests` | Colorization correctness tests (tokenize fixtures, `test-colorize` task) |
| `extensions/vscode-colorize-perf-tests` | Colorization performance tests |
| `extensions/vscode-test-resolver` | Fake remote resolver (`resolveAuthority: test`/`wsl`) for remote dev testing |

### (f) Other (1)

| Directory | What it provides |
|---|---|
| `extensions/types` | Not an extension: ambient `.d.ts` globals for extension code (`lib.textEncoder.d.ts`, `lib.url.d.ts`) |

## Anatomy of an extension (`extensions/git/package.json`)

- Identity: `name: git`, `publisher: vscode`, `version: 10.0.0`, `engines.vscode: ^1.5.0`; display strings are NLS tokens (`%displayName%`) resolved from `package.nls.json`.
- `activationEvents`: `["*", "onEditSession:file", "onFileSystem:git", "onFileSystem:git-show"]` — eager activation.
- `main: "./out/main"` (dev build output; production bundle goes to `dist/` via `esbuild.mts`). Git has **no** `browser` field (desktop-only); web-capable extensions add one (e.g. `typescript-language-features` → `./dist/browser/extension`).
- `extensionDependencies: ["vscode.git-base"]`; `capabilities: { virtualWorkspaces: true, untrustedWorkspaces: { supported: false } }`.
- `enabledApiProposals`: 35 entries (e.g. `scmHistoryProvider`, `contribEditSessions`, `workspaceTrust`) — these gate the `vscode.proposed.*.d.ts` typings and runtime `checkProposedApiEnabled` checks.
- `contributes` keys: `commands` (183), `keybindings`, `menus`, `submenus`, `configuration`, `colors`, `configurationDefaults`, `viewsWelcome`, `continueEditSession`.
- Scripts wire to gulp: `compile: gulp compile-extension:git`, `watch: gulp watch-extension:git`.

## The public API (`src/vscode-dts`)

- `src/vscode-dts/vscode.d.ts` — the stable API, ~21,500 lines, one file.
- 192 `vscode.proposed.<name>.d.ts` files + `README.md` (194 files total). Notable families: chat/AI (`chatSessionsProvider`, `chatProvider`, `chatParticipantAdditions`, `languageModelSystem`, `mcpServerDefinitions`, `remoteCodingAgents`, `agentsWindowConfiguration`), SCM (`scmHistoryProvider`, `scmArtifactProvider`, `scmMultiDiffEditor`), editors (`customEditorDiffs`, `documentDiff`, `tabInputMultiDiff`), search (`findFiles2`, `textSearchProvider2`), terminals (`terminalShellEnv`, `terminalQuickFixProvider`), plus dozens of `contrib*` menu-point proposals.
- Lifecycle (per `src/vscode-dts/README.md`): add a `vscode.proposed.X.d.ts` → the registry `src/vs/platform/extensions/common/extensionsApiProposals.ts` is regenerated automatically by `pnpm run watch` / `pnpm run gulp compile-api-proposal-names` (checked in CI by `check-api-proposal-names`) → implementation guards access with `checkProposedApiEnabled`/`isProposedApiEnabled` → extensions opt in via `package.json#enabledApiProposals` (external devs run `npx vscode-dts dev`) → graduation means merging the declaration into `vscode.d.ts` and deleting the proposal.
- Runtime consumption: the ExtHost assembles the `vscode` module in `src/vs/workbench/api/common/extHost.api.impl.ts` (note: **common**, not `browser/` — it runs in both node and browser ext hosts); proposal gating lives beside it in `extHost.api.impl.ts` / `extHostExtensionService`.

### Inside `extensions/copilot` (the outlier)

- `src/` splits into `extension/` (desktop/node host), `platform/`, `lib/`, `shared-fetch-utils/`, `util/`; `chat-lib/` is its own workspace package with its own `tsconfig`/`vitest.config.ts`.
- Multiple tsconfigs (`tsconfig.json`, `tsconfig.base.json`, `tsconfig.worker.json`) and a `vite.config.ts` — Copilot builds with vite/esbuild on its own schedule, not the shared `esbuild-common.mts` path.
- Has its own `build/`, `script/`, `test/`, `docs/`, `cgmanifest.json` — effectively a repo inside the repo; rework touching it should check `build/azure-pipelines/copilot/` CI steps.

## How extensions get bundled

- `build/gulpfile.extensions.ts` — the driver. A hard-coded `compilations` array lists every compiled extension's `tsconfig.json` (client/server sub-projects listed separately); `createExtensionTasks()` compiles with tsgo/esbuild into `.build/extensions/<name>`; tasks `compile-extension:<name>` / `watch-extension:<name>` are what each extension's npm scripts call. Copilot is compiled separately (`compileCopilotExtensionBuildTask`, see `build/lib/copilot.ts` and `build/azure-pipelines/copilot/builtin-steps.yml`).
- 30 extensions have their own `esbuild.mts` (production bundle to `dist/`), importing `extensions/esbuild-common.mts`; the rest are tsc-only or grammar/theme folders copied verbatim.
- Product packaging: `build/gulpfile.vscode.ts`, `build/gulpfile.vscode.web.ts`, `build/gulpfile.reh.ts` pull `.build/extensions/**` into the product, excluding per-platform built-ins; `build/lib/extensions.ts` handles the built-in-extension packaging metadata.
- `build/builtin/` — a tiny Electron app (`main.js` with a folder picker) run via `scripts/code.sh --builtin` to toggle which built-in extensions are active in a dev instance; it is *not* the bundler itself.

## Key files to read first / Rework notes

- `extensions/CONTRIBUTING.md` — the canonical anatomy + build conventions for a built-in extension; read before touching any extension.
- `build/gulpfile.extensions.ts` — the `compilations` list is the source of truth for "which extensions are compiled"; adding/removing a compiled extension requires editing this array.
- `src/vscode-dts/README.md` + `src/vs/platform/extensions/common/extensionsApiProposals.ts` — proposal lifecycle; the registry is generated, never hand-edit.
- `src/vs/workbench/api/common/extHost.api.impl.ts` — where `vscode.d.ts` meets implementation; any API rework lands here.
- Rework hot spots: `extensions/copilot` (46 MB, own workspace sub-package `chat-lib`, separate CI pipeline — treat as a semi-internal product); `extensions/git` (largest non-copilot feature extension, 35 proposals, version 10.0.0); the client+server triads (`json-`/`html-`/`css-language-features`) which pin external `vscode-*-languageservice` packages (see `pnpm-workspace.yaml` overrides); grammar-only extensions are cheap to regenerate via `vscode-grammar-updater`.
- NLS pattern everywhere: manifests use `%token%` strings resolved from sibling `package.nls*.json` files (e.g. `extensions/git/package.nls.json`); renaming a token without updating the nls file breaks the extension's UI strings — check both files in any edit.
- Since this checkout is exactly `origin/main`, any rework diff will be clean against upstream — rebase strategy matters more than merge history.
