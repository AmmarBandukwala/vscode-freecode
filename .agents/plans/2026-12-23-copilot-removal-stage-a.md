# Copilot Removal — Stage A (Product Strip) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship desktop and REH builds containing zero Copilot extension/runtime/shim/endpoint surface, while the provider-neutral Chat/Agents UI and the agent host (minus its Copilot adapter) keep compiling and running.

**Architecture:** Deletion-first: remove whole directories, then repair the wiring (workspace, build system, product.json, type sweep) until every gate passes. `@microsoft/copilot-sdk` becomes devDependency-only (type imports remain valid; packaging merges production deps only). `@vscode/copilot-api` stays a runtime dep until Stage B (claude/codex agents use `CAPIClient`).

**Tech Stack:** TypeScript, pnpm workspaces, gulp + esbuild (`build/next`), Electron packaging, Node.

**Spec:** `.agents/plans/copilot-removal-design.md` (rev 2) — read both before starting any task.

## Global Constraints

- Repo root: `/Users/ammarbanduk/Documents/Workspace/vscode`; branch `copilot-removal-stage-a` (created off `main` at `6ce2d486896`); commit prefix `copilot-removal(A):`.
- pnpm only (pinned `pnpm@12.26.0`); never npm/yarn install. Node per `.nvmrc` (24.22.3).
- Tabs for indentation; do not hard-wrap Markdown prose in edited docs.
- Never delete or edit anything under `src/vs/workbench/contrib/chat`, `src/vs/sessions`, `src/vs/workbench/contrib/{sessions,chatWindow,browserView,onboarding}` — provider-neutral UI stays in Stage A.
- Keep `@vscode/copilot-api` in root `dependencies` and `src/typings/copilot-api.d.ts`; keep `pnpm-workspace.yaml` lines `@github/copilot*` / `@microsoft/copilot-sdk*` onlyBuiltDependencies pins (dev-install needs them until B); keep `agent-host:generate-copilot-meta` / `check-copilot-meta` scripts and `src/vs/platform/agentHost/common/meta/copilotd/` (Stage B).
- Every task ends with its listed checks passing and a commit; do not push.
- Line anchors below were verified 2026-12-23 against `b282b1ac7d9`; re-verify with grep before editing (they drift).

## Review Focus

- **Agent host with zero registered providers** must still boot (utility process starts, no crash loop) — Task 2 pins this with the existing agentHost startup tests.
- **Runtime reads of `defaultChatAgent` that typecheck cannot see** (context keys, JSON-driven reads) must degrade to "feature hidden", not throw — Task 6's guards + `--grep chat`/`--grep account` unit runs.
- **Stale `build-fast` state** (`build/next` state.json saved with a `copilot` lane) must not crash the new build-fast — Task 3 adds a compat test before the refactor.
- **The ripgrep exclude filter** (`getRipgrepExcludeFilter`, lives in `build/lib/copilot.ts` but is ripgrep-only) must keep bundling `rg` after the file is deleted — Task 4 relocates it; Task 9's bundle grep proves `rg` present, `tgrep` absent.
- **About dialog with `copilotVersions` absent** must render without `undefined` lines — Task 2 updates `dialog.ts` + `dialog.test.ts`.

---

### Task 1: Extension, workspace, and script lanes

**Files:**
- Delete: `extensions/copilot/` (whole tree)
- Modify: `pnpm-workspace.yaml` (drop `extensions/copilot`, `extensions/copilot/chat-lib` member lines)
- Modify: `package.json` (scripts `compile` line 33 → drop `compile-copilot` lane; delete `compile-copilot` 35, `watch-copilot` 67, `watch-copilotd` 68, `kill-watch-copilotd` 69, `copilot:setup` 106, `copilot:get_token` 107; `watch` 44 and `watch-transpile` 45 → drop `watch-copilot` lane)
- Regenerate: `pnpm-lock.yaml`

**Interfaces:**
- Produces: no npm script or workspace member references `extensions/copilot`; later tasks' `pnpm run compile` / `watch` must not mention copilot.

- [ ] **Step 1:** `git rm -r --quiet extensions/copilot` (109 MB tree).
- [ ] **Step 2:** Edit `pnpm-workspace.yaml` and `package.json` per Files. Keep lines 42-43 (`agent-host:*-copilot-meta`) and the two `onlyBuiltDependencies` copilot pins.
- [ ] **Step 3:** Run `pnpm install` — expect exit 0 and a regenerated `pnpm-lock.yaml` without `extensions/copilot` importers.
- [ ] **Step 4:** Verify: `grep -c "copilot" package.json` → only the two `agent-host:` script lines remain (expect `2`); `grep -n "extensions/copilot" pnpm-workspace.yaml pnpm-lock.yaml` → no matches.
- [ ] **Step 5:** Commit: `git add -A && git commit -m "copilot-removal(A): remove copilot extension, workspace members, and build lanes"`

### Task 2: Agent-host Copilot adapter, SDK to devDependency, About dialog

**Files:**
- Delete: `src/vs/platform/agentHost/node/copilot/` (148 ts files)
- Delete: copilot-only tests in `src/vs/platform/agentHost/test/node/` — every `copilot*.test.ts` / `copilot*.integrationTest.ts`, `localModelBridge/` (its code lived under `node/copilot/localModelBridge/`), `providerIntegration/copilotCustomizations.integrationTest.ts`, `e2e/providers/copilot*` (enumerate with `ls` + grep for imports of deleted paths; keep `claude*`, `codex*`, `shared/*` tests unless they import deleted files)
- Modify: `src/vs/platform/agentHost/node/agentHostMain.ts` (import line 31, comment 84, `registerProvider(... CopilotAgent ...)` line 249)
- Modify: `package.json` (move `@microsoft/copilot-sdk` 120 from `dependencies` to `devDependencies`; delete `copilotRuntimeVersion` 282)
- Modify: `build/gulpfile.vscode.ts` — ONLY the runtime-version guard 47-49 and the `copilotVersions` stamp 208-210 (they read the deleted `copilotRuntimeVersion` field; leaving them here would make every gulp invocation throw until Task 4)
- Modify: `src/vs/platform/product/common/product.ts` (delete `copilotVersions` block ~61-66)
- Modify: `src/vs/platform/dialogs/electron-browser/dialog.ts` (drop `@github/copilot: {8}` / `@microsoft/copilot-sdk: {9}` from the About string ~30 and their args ~25-26, 39-40; renumber placeholders) and `src/vs/platform/dialogs/test/electron-browser/dialog.test.ts`
- Modify: `build/next/index.ts` (delete entries 115-116 `vs/platform/agentHost/node/copilot/extensionHost/*`; fix any other copilot refs found by grep)
- Check for dangling importers first: `grep -rn "node/copilot/" src --include='*.ts' | grep -v "src/vs/platform/agentHost/node/copilot/" | grep -v test` — repair each (expected: `agentHostServices.ts` may import the cert CLI `copilotSandboxCertificateCli`; if so, delete that registration and its `src/server-main.ts`/`server-cli.ts` call sites too, since the CLI serves the Copilot sandbox)

**Interfaces:**
- Produces: `agentHostMain.ts` registers only non-Copilot providers; `@microsoft/copilot-sdk` resolvable for `import type` only; `product.copilotVersions` no longer exists (type `IDefaultChatAgent` untouched here — Task 6).

- [ ] **Step 1:** Run the dangling-importer grep above; write down the repair list before deleting.
- [ ] **Step 2:** `git rm -r --quiet src/vs/platform/agentHost/node/copilot` and the copilot-only test files.
- [ ] **Step 3:** Apply the Modify edits (agentHostMain, package.json dep move, product.ts, dialog.ts + test, build/next/index.ts, plus repair list).
- [ ] **Step 4:** Run `pnpm install` (lockfile drops runtime SDK), then `pnpm run typecheck-client` — expect exit 0; fix any surfaced dangling imports.
- [ ] **Step 5:** Build once so tests can run: `pnpm run build-fast` (first run compiles client + extensions; later tasks reuse its output). Then run `./scripts/test.sh --grep "dialogs"` and `./scripts/test.sh --grep "agent host"` — expect pass (agent-host boot tests now run with zero Copilot providers: this pins Review Focus #1).
- [ ] **Step 6:** Commit: `git add -A && git commit -m "copilot-removal(A): remove agent-host copilot adapter, demote copilot-sdk to devDependency"`

### Task 3: build-fast copilot lane removal

**Files:**
- Modify: `build/next/build-fast.ts` (remove `'copilot'` from `BuildLane` 26-27, `COPILOT_BUILD_ARGS` 22, snapshot/state fields 35/48/66/220, plan logic 85/107/144-145/240/380-381/386/390-395/405-406/422/462)
- Modify: `build/next/index.ts` (help text 902)
- Modify: `build/next/test/build-fast.test.ts` (drop copilot-lane cases; 26 copilot mentions)

**Interfaces:**
- Produces: `BuildLane = 'client' | 'extensions'`; state.json readers must ignore a legacy `copilot` field (Review Focus #3).

- [ ] **Step 1:** In `build/next/test/build-fast.test.ts`, add a test: reading a saved state.json that still contains a `copilot` lane field yields a valid plan (no throw). Run it; expect FAIL against current code only if the reader is strict — if it already passes, keep the test as the pin and note so in the commit message.
- [ ] **Step 2:** Refactor `build-fast.ts` to two lanes; delete copilot logic; update remaining tests.
- [ ] **Step 3:** Run the build-fast tests (runner per `build/package.json` scripts, e.g. `pnpm -C build test` — confirm script name there) — expect pass.
- [ ] **Step 4:** `pnpm run build-fast --client-only` on the repo — expect success (real state file compat check).
- [ ] **Step 5:** Commit: `git add -A && git commit -m "copilot-removal(A): drop copilot lane from build-fast"`

### Task 4: Desktop packaging strip

**Files:**
- Modify: `build/gulpfile.vscode.ts` — import 28 (drop `compileCopilotExtensionBuildTask`), import 30 (drop all copilot helpers; import `getRipgrepExcludeFilter` from new module), prebuilds/filters 255-262, asarUnpack entry 273, shim packaging 432-444, win32 native-patch globs `**/tgrep.exe` + `**/MicrosoftAuthClientCore.dll` (~524-527), series entry 619 (guard 47-49 and stamp 208-210 already removed in Task 2)
- Modify: `build/gulpfile.extensions.ts` — delete `compileCopilotExtensionBuildTask` (~282-287) and `packageCopilotExtensionStream` usage; check `build/lib/extensions.ts` for the stream function and delete it there too
- Create: `build/lib/ripgrep.ts` — move `getRipgrepExcludeFilter(platform, arch): string[]` verbatim from `build/lib/copilot.ts:149-157`
- Modify: `build/gulpfile.reh.ts` — only the `getRipgrepExcludeFilter` import switches to `./lib/ripgrep.ts` (rest of REH is Task 5)
- Modify: `build/lib/test/extensions.test.ts` — drop the 24 copilot packaging asserts
- Delete: `copilot_shim/`, `resources/win32/bin/copilot.sh`, `build/win32/copilot.iss`, `build/azure-pipelines/copilot/`, `build/azure-pipelines/copilot-shim/`, `build/azure-pipelines/product-copilot-recovery.yml`
- Modify: `build/gulpfile.vscode.win32.ts` — remove any `copilot.iss` / copilot-shim setup references (`grep -in copilot` to confirm sites)

**Interfaces:**
- Produces: `build/lib/ripgrep.ts` exporting `getRipgrepExcludeFilter(platform: string, arch: string): string[]` (consumed by Tasks 4-5 gulpfiles).

- [ ] **Step 1:** Create `build/lib/ripgrep.ts` with the moved function + Microsoft copyright header.
- [ ] **Step 2:** Apply all `gulpfile.vscode.ts` edits; verify `grep -in copilot build/gulpfile.vscode.ts` → zero matches.
- [ ] **Step 3:** Apply gulpfile.extensions.ts / lib/extensions.ts / reh import / extensions.test.ts edits; delete the six paths above; fix gulpfile.vscode.win32.ts.
- [ ] **Step 4:** Run `pnpm -C build run typecheck` — expect exit 0. Run the build tests touching extensions packaging — expect pass.
- [ ] **Step 5:** Smoke the gulpfile graph: `pnpm run gulp --tasks > /dev/null` — expect exit 0 (all gulpfiles load without the deleted helpers).
- [ ] **Step 6:** Commit: `git add -A && git commit -m "copilot-removal(A): strip copilot from desktop packaging, shim, and win32 assets"`

### Task 5: REH strip and `build/lib/copilot.ts` deletion

**Files:**
- Modify: `remote/package.json` — delete `@microsoft/copilot-sdk` (19) and `copilotRuntimeVersion` (66); **keep** `@vscode/copilot-api` (21)
- Modify: `build/gulpfile.reh.ts` — import 27 (`compileCopilotExtensionBuildTask`), import 34 (copilot helpers; keep `getRipgrepExcludeFilter` from `./lib/ripgrep.ts`), prebuilds/filters 360-364, win32 native-patch copilot globs ~490, series entry 554
- Delete: `build/lib/copilot.ts`
- Regenerate: `remote/pnpm-lock.yaml` (`pnpm install` inside `remote/`)

- [ ] **Step 1:** Apply edits; `grep -in copilot build/gulpfile.reh.ts remote/package.json` → zero matches.
- [ ] **Step 2:** `git rm build/lib/copilot.ts`; verify `grep -rn "lib/copilot" build --include='*.ts'` → zero matches.
- [ ] **Step 3:** Run `pnpm install` in `remote/` (regenerates its lockfile) and at root — both exit 0.
- [ ] **Step 4:** `pnpm -C build run typecheck` and `pnpm run gulp --tasks` — both exit 0.
- [ ] **Step 5:** Commit: `git add -A && git commit -m "copilot-removal(A): strip copilot runtime from REH and delete build/lib/copilot.ts"`

### Task 6: product.json endpoints + `defaultChatAgent` type sweep

**Files:**
- Modify: `product.json` — delete the `defaultChatAgent` object; remove `GitHub.copilot-chat` from `trustedExtensionAuthAccess.github` / `.github-enterprise` (delete the keys if the arrays empty); same for `builtInExtensionsEnabledWithAutoUpdates`
- Modify: `src/vs/base/common/product.ts:306` — `readonly defaultChatAgent?: IDefaultChatAgent;`
- Modify: every file `typecheck-client` then flags (~40 of the 71 `defaultChatAgent` readers across `workbench/contrib` (33), `workbench/services` (5), `workbench/api` (2), `platform/extensionManagement` (2), `platform/{product,github,configuration}`, `editor/{common,contrib}`, `sessions/browser`) — guard each read (early-return / hide-the-feature pattern matching how each site already handles "chat unavailable")

**Interfaces:**
- Produces: `IProductConfiguration.defaultChatAgent?: IDefaultChatAgent` — all later tasks and Stage B rely on the optional type.

- [ ] **Step 1:** Make the type optional first; run `pnpm run typecheck-client` and capture the full error list — that list is the work queue (pins Review Focus #2's static half).
- [ ] **Step 2:** Edit `product.json` (validate with `node -e "JSON.parse(require('fs').readFileSync('product.json','utf8'))"`).
- [ ] **Step 3:** Work the queue: guard each read site. Copilot-gated features (default account provider, entitlement/quota UI, gallery Copilot-migration entries) must go silent, not throw.
- [ ] **Step 4:** `pnpm run typecheck-client` → exit 0.
- [ ] **Step 5:** `./scripts/test.sh --grep "chat"` and `./scripts/test.sh --grep "account"` and `./scripts/test.sh --grep "extension management"` → pass (fix tests that asserted Copilot-endpoint behavior by deleting those cases — deleted functionality takes its tests).
- [ ] **Step 6:** Commit: `git add -A && git commit -m "copilot-removal(A): remove defaultChatAgent endpoints and guard all readers"`

### Task 7: Test-source cleanup (integration, smoke, agent-host e2e)

**Files:**
- Modify: `scripts/test-integration.sh` — drop `copilot` from `KNOWN_SUITES` (102), delete `suite_copilot()` (351-353) and its `should_run_suite` registration (390)
- Modify: `test/smoke/src/areas/chat/*` and `test/smoke/src/areas/agentsWindow/*` — delete specs that require a Copilot provider (all of `chatSandbox/chatSessions/chatModelConfig/shellScenarios` flows that sign in or call Copilot; keep `chatDisabled.test.ts` if it passes provider-less — run it); delete `buildCopilotChatToken` / `getCopilotSmokeTestEnv` in `test/smoke/src/utils.ts` once no spec imports them; audit `test/smoke/src/areas/browserView/browserView.test.ts` copilot usage
- Modify: `test/integration/agentHost/` — delete copilot-provider specs (enumerate with `grep -ril copilot`); keep provider-neutral harness files unless they import deleted specs
- Modify: `.vscode-test.js` if it references the copilot extension suite (grep)

- [ ] **Step 1:** Enumerate all three areas with `grep -ril copilot`; classify each hit: delete-spec vs strip-copilot-codepath (decide by whether the spec can pass with zero providers).
- [ ] **Step 2:** Apply deletions/edits; `bash -n scripts/test-integration.sh` → clean.
- [ ] **Step 3:** Compile smoke tests (`pnpm -C test/smoke run compile` — confirm script name in its package.json) → exit 0.
- [ ] **Step 4:** Commit: `git add -A && git commit -m "copilot-removal(A): prune copilot-dependent integration and smoke tests"`

### Task 8: Dev tooling and CI hygiene

**Files:**
- Modify: `.vscode/launch.json` (24), `.vscode/settings.json` (200 `copilot_shim/Cargo.toml`; keep 75 copilotd-meta entry), `.vscode/tasks.json` ("Copilot - Build" task 208-223, its dependency in 244, watch task detail 27)
- Modify: `.github/workflows/*` — remove steps/lanes referencing deleted paths (`extensions/copilot`, `copilot_shim`, `build/azure-pipelines/copilot*`); audit `pr.yml`, `pr-{linux,darwin,win32}-test.yml`, `workspace_image/image.ts`, `pr-workspace-images.yml`, `pr-pnpm-store.yml`; leave issue-triage label configs alone (upstream repo labels, harmless)
- Modify: `build/azure-pipelines/` remaining references (grep for the deleted yml paths in other pipeline files)

- [ ] **Step 1:** `grep -rin "extensions/copilot\|copilot_shim\|copilot.iss\|watch-copilot\|compile-copilot" .vscode .github build/azure-pipelines scripts` → repair every hit.
- [ ] **Step 2:** Verify: same grep → zero matches; `grep -ril copilot .vscode` → only the copilotd-meta settings entry (line 75).
- [ ] **Step 3:** Commit: `git add -A && git commit -m "copilot-removal(A): clean copilot references from dev tooling and CI"`

### Task 9: Full verification gate

No new deletions — run everything, fix fallout, commit fixes as `copilot-removal(A): verification fixes`.

- [ ] **Step 1:** `pnpm install` → 0. `pnpm run typecheck-client` → 0. `pnpm run compile` → 0. `pnpm -C build run typecheck` → 0.
- [ ] **Step 2:** `pnpm run build-fast` → 0 (client + extensions lanes, no copilot lane).
- [ ] **Step 3:** Boot smoke: `./scripts/code.sh --disable-extensions &`, wait for window, kill; app log shows no uncaught errors and no Copilot network calls (`grep -i copilot` on the run log → only benign matches, e.g. copilot-api strings in kept agent code).
- [ ] **Step 4:** `./scripts/test.sh` full unit run → pass (or record pre-existing upstream failures for comparison against `git stash` baseline).
- [ ] **Step 5:** `pnpm run oxlint` over every file changed in Tasks 1-8 (`git diff --name-only b282b1ac7d9..HEAD -- '*.ts' '*.mts' | xargs pnpm run oxlint`) → clean.
- [ ] **Step 6:** Desktop bundle: `pnpm run gulp vscode-darwin-arm64-min` → 0, then: `find ../VSCode-darwin-arm64 -ipath '*copilot*' ! -ipath '*copilot-api*'` → empty; packaged `product.json` has no `defaultChatAgent`/`copilotVersions`; `rg` binary present, `tgrep` absent (Review Focus #4).
- [ ] **Step 7:** REH bundle: confirm task name via `pnpm run gulp --tasks | grep reh-darwin`, run `vscode-reh-darwin-arm64-min` → 0, same greps on `../VSCode-reh-darwin-arm64` (name per gulpfile.reh.ts).
- [ ] **Step 8:** Update `.agents/map/07-build-test-tooling.md` and `.agents/map/03-platform.md` with a "Stage A removed" note listing deleted surfaces (map maintenance rule from `.agents/README.md`). Commit.

---

**After Task 9:** run the whole-branch review (per chosen execution skill), then report to the user with the gate outputs before Stage B design begins.
