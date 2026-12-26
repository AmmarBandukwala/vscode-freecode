# Build, Test & Tooling

> The compile pipeline is gulp-orchestrated but esbuild-powered: `build/next/` transpiles `src/` to `out/`, and gulp tasks bundle product targets. Tests span Electron/browser/node unit runners plus integration, agent-host E2E, smoke, scenario, sanity and component-fixture suites, all driven from `scripts/`. This page also maps the newer agent build machinery (`build/agent-sdk`, `build/agentHost`, `build/codex`, `build/ripple`, `build/next`, `build/dictation-runtime`).

**Provenance note:** verified with git — this repo is a clean, up-to-date clone of `microsoft/vscode` `main` (`origin = microsoft/vscode`, `HEAD == origin/main`, no fork commits). The Copilot/Agents-era areas below (`build/agent-sdk`, `build/agentHost`, `build/codex`, `build/ripple`, `build/next`, `build/dictation-runtime`) are **new/rapidly evolving upstream** code, not local patches — map and rework them as first-class code.

**Stage A removed (2026-12, branch `copilot-removal-stage-a`):** GitHub Copilot itself is gone from build, test and tooling. Deleted: `extensions/copilot/` (the whole extension incl. its `chat-lib` workspace member, `compile-copilot`/`watch-copilot`/`bundle-copilot-extension-build` lanes, own lint plugin and `.eslintplugin/`), `copilot_shim/` + `resources/win32/bin/copilot.sh` + `build/win32/copilot.iss` + `build/azure-pipelines/copilot-shim/`, `build/azure-pipelines/copilot/`, `build/azure-pipelines/product-copilot-recovery.yml`, `build/copilot-migrate-pr.ts`, the Linux packaging of the `/usr/bin/copilot` shim link (`resources/linux/copilot-link.sh` + debconf `add-copilot-command`), workflows `chat-lib-package.yml`/`chat-perf.yml`/`copilot-setup-steps.yml` + `.github/actions/test-chat-lib/`, the Copilot proxy smoke harness (`test/smoke/scripts/run-agents-window-network-proxy.sh`, `run-agents-window-wsl-kerberos-proxy.ps1`, `test/smoke/network-proxy/`, `test/smoke/src/networkProxy/`), the Copilot-dependent smoke suites (`chatSessions`/`chatSandbox`/`chatModelConfig`/`shellScenarios`) and the Copilot agent-host E2E suites/snapshots, plus every Copilot job/lane in `pr*.yml` and `build/azure-pipelines/` (incl. the Windows `electron-smoke-wsl` job and the unused `VSCODE_PUBLISH_COUNTER` variables). `product.json` lost `defaultChatAgent` and the `copilotVersions` stamp. Kept until Stage B: the `@microsoft/copilot-sdk` runtime dep and its packaged binaries, the unregistered `src/vs/platform/agentHost/node/copilot/` tree, `build/lib/copilot.ts` (SDK platform matrix + packaging filters), the `copilotd` metadata generation in `build/agentHost`, `extensions/github-authentication`, `src/vs/platform/github`, `@vscode/copilot-api`, and the reusable WSL/remote-Dev-Container smoke harness. See `.agents/plans/2026-12-23-copilot-removal-stage-a.md`.

**Stage B removed (2026-12, branch `copilot-removal-stage-b`):** The kept-until-Stage-B items above are now gone too: `@microsoft/copilot-sdk` / `@github/copilot` / `@vscode/copilot-api` left the lockfile and packaged binaries, `src/vs/platform/agentHost/node/copilot/` and `common/meta/copilotd/` were deleted, and with them `build/lib/copilot.ts`, `build/agentHost/` (the `copilotd` metadata generation and its `agent-host:generate-copilot-meta` / `agent-host:check-copilot-meta` scripts), and the agent SDK `copilot` platform entries. `build/agent-sdk/` still packages the claude/codex SDKs, and `build/codex/` still regenerates the vendored Codex protocol types. See `.agents/plans/2026-12-24-copilot-removal-stage-b.md`.

## Day-one commands

Run from repo root; package manager is **pnpm 12.26.0** (`packageManager` in `package.json`), Node 24.x.

| Command | What it does |
|---|---|
| `pnpm install` | Installs root + workspace deps; runs `build/npm/preinstall.ts` / `postinstall.ts` (patches, Electron/node download prep) |
| `pnpm run compile` | Full dev compile: `compile-client` (gulp, esbuild transpile via `build/next`) |
| `pnpm run watch` | Long-running watch: client transpile + client typecheck + extensions |
| `pnpm run build-fast` | Incremental stateful build via `build/next/build-fast.ts` (fastest loop; `build-fast-extensions` for extension copy) |
| `pnpm run transpile-client` | One-shot esbuild transpile `src/` → `out/` via `build/next/index.ts transpile` |
| `pnpm run typecheck-client` | `tsc --noEmit` over `src/tsconfig.json` (types only, no emit) |
| `./scripts/code.sh` (or `code.bat`) | Launch the built desktop app from `.build/electron/…` (preLaunch syncs builtins first) |
| `./scripts/test.sh --run <file>` | Unit tests inside Electron; `--dev` for a debuggable window, `--workers 4`, `--isolate` |
| `pnpm run test-node` | Node-only unit tests (`mocha test/unit/node/index.ts`) |
| `pnpm run test-browser` | Playwright browser unit tests (chromium/webkit) for `common`/`browser` layers |
| `pnpm run test-extension` | Extension integration tests via `@vscode/test-cli` reading root `.vscode-test.js` |
| `pnpm run test-build-scripts` | Unit tests for the build scripts themselves (`cd build && pnpm test`, node --test) |
| `pnpm run test-agent-host-e2e` | Agent Host end-to-end suite (`test/integration/agentHost/runner.ts`) |
| `pnpm run hygiene` / `precommit` | Whitespace/copyright/package.json-consistency checks (`build/hygiene.ts`, `build/gulpfile.hygiene.ts`) |
| `pnpm run oxlint` / `pnpm run stylelint` | Lint TS via oxlint (eslint config converted) and CSS via `build/stylelint.ts` |
| `pnpm run smoketest` | Build + run the smoke UI suite (`test/smoke`) |
| `pnpm run valid-layers-check` | Layering enforcement: `build/checker/layersChecker.ts` + type check |
| `pnpm run compile-web` / `watch-web` | Compile/watch the web client (`gulp compile-web` / `watch-web`) |
| `./scripts/code-web.sh` | Serve the web client locally in a browser |
| `./scripts/code-server.sh` | Run the remote server (`server-main`) locally |
| `pnpm run bundle-mobile` | Build the isolated mobile/Agents web package into `out-mobile/` (`build/next/MOBILE.md`) |
| `pnpm run serve-out-rspack` | Serve compiled `out/` via rspack dev server with component-explorer |
| `pnpm run tsec-compile-check` | tsec security type checks (`src/tsconfig.tsec.json` + exemptions) |
| `pnpm run monaco-compile-check` | Typecheck the Monaco standalone surface (`src/tsconfig.monaco.json`) |
| `pnpm run vscode-dts-compile-check` | Typecheck the public API d.ts (proposed + stable) |
| `pnpm run check-cyclic-dependencies` | Cyclic import check over `out/` |
| `pnpm run download-builtin-extensions` | Sync built-in extensions into `.builtInExtensions/` |

## build/ layout

### Gulpfiles (`pnpm run gulp <task>` runs them; `build/gulpfile.ts` loads all others by glob)

| File | Role |
|---|---|
| `build/gulpfile.ts` | Aggregator + core client tasks: `compile-client`, `transpile-client`, `watch-client`, `compile`, `watch`; also bundles agent-host crypto (`build/next/agentHostCrypto.ts`) |
| `build/gulpfile.vscode.ts` | Desktop product packaging: `vscode`, `vscode-min`, `core-ci`, `core-ci-pr`, `esbuild-vscode-min`, `tsgo-typecheck`; stamps `product.json` (commit, checksums, `agentSdks`) |
| `build/gulpfile.vscode.web.ts` | Web client packaging into `remote/web` (`esbuild-vscode-web`, sourcemaps to CDN) |
| `build/gulpfile.vscode.linux.ts` | Linux `.deb`/`.rpm` packages (desktop file) |
| `build/gulpfile.vscode.win32.ts` | Windows Inno Setup installers per arch/target, signing hook |
| `build/gulpfile.extensions.ts` | Extensions: `compile-extensions`, `watch-extensions`, `compile-extension-media`, `compile-web`, per-extension `watch-extension:*` |
| `build/gulpfile.editor.ts` | Monaco editor: `monacoTypecheckTask`, standalone build/`standaloneEnums.ts` |
| `build/gulpfile.cli.ts` | Builds the Rust `cli/` (cargo, OpenSSL per platform) |
| `build/gulpfile.reh.ts` | Remote server packaging: `vscode-reh` (node) and `vscode-reh-web` bundles; `agentSdks` only for node REH |
| `build/gulpfile.hygiene.ts` | Hygiene task: root `package.json` vs extensions dependency consistency |
| `build/gulpfile.scan.ts` | Produces per-platform min builds for security/virus scanning |

### `build/lib/` (major entries, one line each)

| Entry | Role |
|---|---|
| `compilation.ts` | Gulp compile/watch streams (api proposal + extension point names, codicons, transpile/bundle tasks) |
| `esbuild.ts` | esbuild transpile/bundle runner; `BuildTarget` = desktop/server/server-web/web/mobile + bootstrap entry points |
| `tsb/` | Legacy TypeScript builder/transpiler wrapper (vinyl streams) |
| `watch/` | File watcher used by build scripts |
| `gulp/task.ts`, `gulp/facade.ts` | Task definition helpers wrapping gulp |
| `policies/` | Policy data model + generators (`exportPolicyData.ts`, `policyGenerator.ts`, DTO copy) |
| `stylelint/` | Custom stylelint plugins: design tokens, variable names, selector checks |
| `typings/` | Ambient `.d.ts` for untyped build deps (gulp plugins, asar, rcedit…) |
| `test/` | Unit tests for build scripts (run by `cd build && pnpm run test`) |
| `electron.ts`, `node.ts`, `electronVersion.ts` | Download/locate Electron and remote node; `preLaunch.ts` = what `scripts/code.sh` calls first |
| `builtInExtensions.ts`, `builtInExtensionsCG.ts` | Download built-in extensions into `.builtInExtensions/` (+ component governance) |
| `nls.ts`, `i18n.ts`, `nls-analysis.ts`, `nlsMessages.ts`, `nlsMetadata.ts` | Localization data extraction/merging |
| `git.ts`, `getVersion.ts`, `date.ts`, `util.ts`, `streams.ts`, `stats.ts`, `reporter.ts` | Small shared helpers |
| `tsec.ts`, `tsgo.ts` | Run tsec security checks; run native `tsgo` type checker |
| `oxlintConfig.ts` | Converts `eslint.config.js` → oxlint config (used by `oxlint.config.ts`) |
| `checkCyclicDependencies.ts` | Cyclic-import check over `out/` |
| `treeshaking.ts`, `inlineMeta.ts`, `monacoConditionals.ts` | Bundle tree-shaking / metadata / monaco conditionals |
| `pnpm.ts`, `pnpmLock.ts`, `pnpmHoist.ts`, `azureFeed.ts`, `npmPackage.ts` | pnpm/registry/lockfile plumbing |
| `download.ts`, `asar.ts`, `azureFeed.ts`, `pfx.ts` | Artifact download, asar packing, signing helpers |
| `extensions.ts`, `extensionTarget.ts`, `extractExtensionPoints.ts`, `apiProposalNames.ts` | Extension scanning, extension-point + API-proposal name generation |
| `dependencies.ts`, `dependencyReleaseAge.ts` | Dependency audits incl. release-age embargo |
| `buildEvents.ts` | Machine-readable build lifecycle events (see `build/BUILD_EVENTS.md`) |
| `standalone.ts`, `monaco-api.ts` | Monaco standalone packaging helpers |
| `screenshot*.ts` | Component-fixture screenshot CI helpers |

### Bundlers — what actually exists

- **esbuild is the real bundler/transpiler.** `build/next/index.ts` (CLI: `transpile | build-fast | bundle | bundle-mobile | dev-tunnels-web`) + `build/lib/esbuild.ts`; gulp min tasks call `runEsbuildBundle`. No `build/webpack/` exists.
- `build/rspack/` — only a dev server: `rspack.serve-out.config.mts` serves compiled `out/` with the component-explorer webpack plugin (`pnpm run serve-out-rspack`).
- `build/vite/` — rolldown-vite dev/sample harness (`vite.config.ts`, `workbench-vite.html`, `mobile-multi-diff`), component-explorer vite plugin.
- `test/monaco/webpack.config.js` — the only remaining webpack config (monaco smoke bundle).

### Other build dirs

- `build/checker/` — `layersChecker.ts` custom TS checker enforcing layer rules; per-layer `tsconfig.{browser,node,electron-*,worker}.json`.
- `build/npm/` — `preinstall.ts`/`postinstall.ts`, `patches/` (native module patches), `pnpm/`, `electronTypes.ts`, `nodeGypHeaders.ts`, `update-distro.ts`, `update-all-grammars.ts`, `update-localization-extension.ts`, `mixin-telemetry-docs.ts`, `installWithoutSaving.ts`, `cloudSandbox*.ts`, `headers/`.
- `build/hygiene.ts` — precommit checks (copyright headers, whitespace, BOM, JSON/TS formatting).
- `build/azure-pipelines/` — release pipeline definitions (incl. `common/agent-sdk-produce.yml`).
- `build/monaco/`, `build/darwin/`, `build/linux/`, `build/win32/`, `build/builtin/`, `build/checksums/` — per-product/per-platform packaging assets; `build/checksums/dictation-runtime.txt` pins dictation archive hashes.
- `build/filters.ts`, `build/loader.min`, `build/setup-npm-registry.ts`, `build/oxlint.ts`, `build/stylelint.ts` — misc build utilities.
- `build/tsconfig.json` — typechecks the build scripts themselves (`cd build && pnpm run typecheck`).

## New / rapidly evolving upstream build additions

All labeled "new/rapidly evolving upstream" — recent Copilot/Agents-era code on `main` (see provenance note), not fork patches.

- **`build/agent-sdk/` (new/rapidly evolving upstream)** — Per-platform production of agent SDK tarballs (`claude`, `codex` under `agents/<sdk>/`) uploaded to `main.vscode-cdn.net`; stamps `product.agentSdks` (urlTemplate + per-target SHA-256) into shipped `product.json`. Key files: `produce.ts` (pipeline step), `package.ts` (`buildOne`, `verifyStagedTree`), `upload.ts` (idempotent HEAD-then-upload), `common.ts`; runtime consumer is `src/vs/platform/agentHost/`. Bump procedure + `test/versionSync.test.ts` lockstep check in its README.
- **`build/codex/` (new/rapidly evolving upstream)** — Regenerates vendored Codex app-server protocol types into `src/vs/platform/agentHost/node/codex/protocol/generated/` from the pinned `@openai/codex` binary (`codex-version.txt`). `generate-protocol.mjs` + `check-protocol-sync.ts` (CI drift guard); scripts `codex:gen-protocol` / `codex:check-protocol`.
- **`build/ripple/` (new/rapidly evolving upstream)** — Rust (oxc-based) content-addressed change-impact engine: given two commits, selects which unit/integration test files a change can affect; CI's `Detect Changes` job in `.github/workflows/pr.yml` feeds `unit.txt`/`integration.txt` to runners via `--runList`. Config `vscode.jsonc`; commands `ripple plan|affected|why|blame|replay`; built/cached by `pr-ripple.yml`.
- **`build/next/` (new/rapidly evolving upstream)** — The modern esbuild build system replacing the old TS-compile pipeline: `index.ts` (transpile/bundle CLI), `build-fast.ts` (incremental stateful builds), `bundle.ts`, `transpile.ts`, `nls-plugin.ts`, `private-to-property.ts`, `standalone.ts`, `agentHostCrypto.ts`, `devTunnelsWeb.ts`, `mobile.ts` + `MOBILE.md` (isolated `out-mobile/` Agents web package; `bundle-mobile`, `smoketest-mobile`, `check-mobile-boundary`), `test/`.
- **`build/dictation-runtime/` (new/rapidly evolving upstream)** — Integrity pipeline for the dictation (voice) native runtime: `package.ts` builds per-target archives, `build/checksums/dictation-runtime.txt` pins their SHA-256, packaging stamps `product.dictationRuntime.integrityByTarget`; runtime verifies before extraction. `nuget.ts`/`produce.ts`/`upload.ts` for feed builds.
- **`build/BUILD_EVENTS.md` (new/rapidly evolving upstream)** — Spec for machine-readable JSONL build lifecycle events (`VSCODE_BUILD_EVENTS=1`) emitted by extension watch builds and `extensions/esbuild-common.mts`; implemented in `build/lib/buildEvents.ts`.

## scripts/

| Script | One-liner |
|---|---|
| `scripts/code.sh` / `code.bat` | Launch desktop app from downloaded Electron (runs `build/lib/preLaunch.ts` first) |
| `scripts/code-server.sh`/`.bat`/`.js` | Run the remote server (`out-build`/`out` server-main) locally |
| `scripts/code-web.sh`/`.bat`/`.js` | Serve the web client (out-vscode-web) in a browser |
| `scripts/code-cli.sh`/`.bat` | Run the Rust `code` CLI against the dev checkout |
| `scripts/code-agent-host.sh`/`.js` | Launch the standalone Agent Host process under node (agent-host dev tooling) |
| `scripts/code-sessions-web.sh`/`.js` | Serve the Sessions (mobile/agents) web entry |
| `scripts/code-perf.js` | Perf harness (`pnpm run perf`, uses `@vscode/vscode-perf`) |
| `scripts/code-oss-launcher/` | Managed Code-OSS launcher with CDP wait, fixtures, cleanup (used by E2E) |
| `scripts/node-electron.sh`/`.bat` | Print/run the bundled node or electron binary |
| `scripts/test.sh` / `test.bat` | Electron unit test runner (`test/unit/electron`); flags `--run`, `--glob`, `--workers`, `--isolate`, `--rerun-failed-files` |
| `scripts/test-integration.sh`/`.bat` | Node.js integration tests via `test/integration/electron/testrunner.js` + API suites; suite selection via `integration-test-suites.sh`; also carries the agent-host E2E glob |
| `scripts/test-remote-integration.sh`/`.bat` | Same API suites against a remote (REH) instance |
| `scripts/test-web-integration.sh`/`.bat` | API tests in a browser via `@vscode/test-web` (`test/integration/browser`) |
| `scripts/test-documentation.sh`/`.bat` | Runs `**/*.releaseTest.js` against current docs |
| `scripts/test-agent-host-e2e.sh`/`.bat` | Wrapper for `pnpm run test-agent-host-e2e` (`test/integration/agentHost/runner.ts`, tmpfs/disk storage modes, coverage via `coverage.ts`) |
| `scripts/sync-agent-host-protocol.ts` | Copies type defs from sibling `agent-host-protocol` repo into `src/vs/platform/agentHost/common/state/protocol/` (tabs, import merge, patch overlay) |
| `scripts/xterm-update.js`/`.ps1`, `xterm-symlink.ps1` | Bump/symlink all `@xterm/*` deps |
| `scripts/generate-definitelytyped.sh` | Generate the `@types/vscode` d.ts for a release version |
| `scripts/mock-policy-server/` | Local policy server (`server.ts`, `endpoints.ts`) for policy tests (`pnpm run mock-policy-server`) |
| `scripts/chat-simulation/` | Chat perf/leak simulations: `test-chat-perf-regression.js`, `test-chat-mem-leaks.js` (`perf:chat`, `perf:chat-leak`) |
| `scripts/integration-test-suites.sh` | Shared suite-selection helpers for the integration scripts |

## test/

`test/package.json` is just `{"type":"commonjs"}`; each suite is its own mini-package. Extension integration tests are configured by root `.vscode-test.js` (`@vscode/test-cli`, launches via `scripts/code.sh`).

| Suite | Covers | How to run |
|---|---|---|
| `test/unit/` | All `src/vs/**` unit tests; `electron/` renderer runner, `node/` runner, `browser/` Playwright runner; README documents `--run/--glob/--workers/--isolate/--runList` (ripple feeds `--runList`) | `./scripts/test.sh --run <file>`; `pnpm run test-node`; `pnpm run test-browser` |
| `test/integration/electron/` | Node.js integration test runner (mocha + `testrunner.js`) used by `scripts/test-integration.sh` | `./scripts/test-integration.sh` |
| `test/integration/agentHost/` | Agent Host E2E: real agent-host process, provider/conformance integration tests, tmpfs/disk/split storage, restart-survival lifecycle tests | `pnpm run test-agent-host-e2e` (+ `test-agent-host-e2e-coverage`) |
| `test/integration/browser/` | Browser API tests via `@vscode/test-web` | `./scripts/test-web-integration.sh` |
| `test/smoke/` | Automated UI tests over the built app (Playwright/automation driver) | `pnpm run smoketest` (or `smoketest-no-compile`) |
| `test/automation/` | Reusable UI automation driver package used by smoke/scenario | compiled dependency, not run directly |
| `test/scenario/` | "Runs UI validation scenarios against VS Code and records evidence" (`runScenario.ts`, evidence chapters) | compile then run via its `out/index.js` |
| `test/sanity/` | Release sanity checks against published builds (containers, fixtures, scripts) | per `test/sanity/README.md` |
| `test/monaco/` | Monaco distribution smoke tests (webpack bundle + mocha runner + esm-check) | `cd test/monaco && pnpm install && pnpm run bundle && pnpm test` |
| `test/componentFixtures/` | Component-explorer fixture screenshots/CSS-order scans (`cssOrderScan.mts`, playwright tests, `component-explorer*.json` MCP configs) | `component-fixtures.yml` CI; playwright dir locally |

## Lint & CI

- `eslint.config.js` — single giant flat config; reads `.eslint-ignore`, `.eslint-allowed-javascript-files`, `.eslint-allowed-bracket-notation-files`; encodes the layer map (`common`→∅, `node`/`browser`→`common`, …) and newer architectural import bans (e.g. contrib/chat must not import contrib/sessions; Local-customization-only prompt/plugin/MCP services).
- `oxlint.config.ts` — runs the same eslint rules through oxlint via `build/lib/oxlintConfig.ts` conversion (`pnpm run oxlint`, `oxlint-tsgolint` for type-aware rules); `build/oxlint.ts` is the runner.
- `.eslint-plugin-local/` — ~60 custom rules (`code-*.ts`, `vscode-dts-*.ts`): layering (`code-layering`), import hygiene (`code-import-patterns`, `code-no-runtime-import`, `code-no-http-import`, `code-amd-node-module`), disposal/leaks (`code-no-potentially-unsafe-disposables`, `code-ensure-no-disposables-leak-in-test`), observables (`code-no-observable-get-in-reactive-context`, `code-prefer-event-or-observable`), NLS (`code-no-unexternalized-strings`, `code-translation-remind`), API surface (`vscode-dts-*` naming/thenable/literal rules), newer agent-era rules (`code-declare-service-brand`, `code-no-private-agent-host-meta-import`, `code-agent-host-uri-mapping`); own tests in `tests/`.
- `tsconfig` files: `src/tsconfig.json` (+ `tsconfig.base.json`) app build/typecheck; `tsconfig.monaco.json`, `tsconfig.tsec.json` (+ `src/tsec.exemptions.json`), `tsconfig.vscode-dts.json`, `tsconfig.vscode-proposed-dts.json`, `tsconfig.defineClassFields.json` for the `*-compile-check` scripts; `build/tsconfig.json` for build scripts; `test/unit/tsconfig.json` for unit tests.
- Hygiene: `pnpm run precommit` → `build/hygiene.ts` (headers/whitespace/format) + `gulpfile.hygiene.ts` (package.json dependency sync).
- `.github/workflows/` main pipelines:
  - `pr.yml` ("Code OSS") — the PR gate: `Detect Changes` (ripple) + Linux/Windows unit/integration/agent-host-E2E jobs.
  - `pr-linux-test.yml` / `pr-win32-test.yml` / `pr-darwin-test.yml` — per-OS test workflows (darwin currently not called from pr.yml); `pr-linux-cli-test.yml` — Rust CLI tests.
  - `pr-ripple.yml` — builds/caches the ripple binary; `pr-workspace-images.yml` (+ `-release`) — prebaked dependency workspace images; `pr-pnpm-store.yml` — pnpm store cache.
  - `component-fixtures.yml` (+ `-publish`) — fixture screenshots & CSS order; `css-order-scan.yml` — daily cascade-order scan.
  - `sessions-e2e.yml` — Sessions E2E (currently disabled trigger); `codeql.yml`, `rulesets.yml`, `issue-triage.*`.
  - Dirs: `caches/`, `shared/issue-triage/`, `workspace_image/` (image build script + win32).
- `.devcontainer/` — Codespaces/devcontainer with VNC (port 5901/6080) for GUI dev.
- `.config/` — 1ES pipeline toolkit (`1espt/PipelineAutobaseliningConfig.yml`) and Guardian (security scan) config.
- `.mcp.json` — configures one MCP server for agent tooling: `component-explorer` (stdio, `npm exec component-explorer mcp -p ./test/componentFixtures/component-explorer.json --use-daemon`).

## Key files to read first

1. `package.json` scripts block — the command surface for everything below.
2. `build/gulpfile.ts` + `build/lib/compilation.ts` + `build/lib/esbuild.ts` — how `src/` becomes `out/`.
3. `build/next/index.ts` + `build/next/build-fast.ts` — the modern esbuild/fast-build path (the future of the pipeline).
4. `build/gulpfile.vscode.ts` — packaging, product.json stamping (agentSdks, checksums).
5. `test/unit/README.md` + `scripts/test.sh` — the test loop you'll live in.
6. `build/ripple/README.md` + `build/ripple/vscode.jsonc` — how CI decides which tests run.
7. `build/agent-sdk/README.md` — the agent SDK supply chain (build → CDN → product.json → runtime verify).
8. `eslint.config.js` header + `.eslint-plugin-local/code-layering.ts` — the architectural rules the rework must respect.

## Rework notes

- Two compile paths coexist (gulp+tsb legacy vs `build/next` esbuild); `compile-client` still goes through gulp but transpiles via esbuild — expect consolidation toward `build/next`/`build-fast`.
- Ripple's `runEverything`/`runEveryIntegrationTest` lists in `build/ripple/vscode.jsonc` must be updated whenever a new build/test entry point is added, or CI silently under-selects.
- Agent-host supply chain (agent-sdk, codex protocol, agent-host-protocol sync) is pin-driven: version bumps are multi-file, lockstep-checked changes — follow each README's procedure, don't hand-edit generated files.
- Test selection (`--runList`) is now CI's default path; local full runs and ripple-selected runs must stay equivalent (`--isolate` guards against cross-file leakage).
