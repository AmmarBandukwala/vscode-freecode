# Copilot Removal — Stage A (Product Strip) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship desktop and REH builds containing zero Copilot extension/shim/endpoint surface and no registered Copilot provider, while the provider-neutral Chat/Agents UI and the agent host (with its now-unregistered Copilot adapter code intact until Stage B) keep compiling and running.

**Architecture:** Deletion-first for everything separable (extension, shim, endpoints, packaging lanes); unregister-not-delete for the entangled agent-host adapter (import-graph recon: 142/148 `node/copilot/` files are required by kept code). `@microsoft/copilot-sdk` and `@vscode/copilot-api` stay runtime deps until Stage B (documented residue; SDK bundles the Copilot runtime binaries which therefore also ship until B).

**Tech Stack:** TypeScript, pnpm workspaces, gulp + esbuild (`build/next`), Electron packaging, Node.

**Spec:** `.agents/plans/copilot-removal-design.md` (rev 3) — read both before starting any task.

## Global Constraints

- Repo root: `/Users/ammarbanduk/Documents/Workspace/vscode`; branch `copilot-removal-stage-a` (created off `main` at `6ce2d486896`); commit prefix `copilot-removal(A):`.
- pnpm only (pinned `pnpm@12.26.0`); never npm/yarn install. Node per `.nvmrc` (24.22.3).
- Tabs for indentation; do not hard-wrap Markdown prose in edited docs.
- Never delete or edit anything under `src/vs/workbench/contrib/chat`, `src/vs/sessions`, `src/vs/workbench/contrib/{sessions,chatWindow,browserView,onboarding}` — provider-neutral UI stays in Stage A.
- Keep `@vscode/copilot-api` AND `@microsoft/copilot-sdk` in root `dependencies` and in `remote/package.json` (rev-3: SDK stays a runtime dep until B — 4 kept-reachable `node/copilot/` files import it as runtime values, incl. `localModelBridge/shim/copilotRequestHandler.ts`); keep `src/typings/copilot-api.d.ts`; keep `pnpm-workspace.yaml` lines `@github/copilot*` / `@microsoft/copilot-sdk*` onlyBuiltDependencies pins; keep `agent-host:generate-copilot-meta` / `check-copilot-meta` scripts and `src/vs/platform/agentHost/common/meta/copilotd/` (Stage B).
- Do NOT delete `src/vs/platform/agentHost/node/copilot/` (except the 4 files named in Task 2), do NOT delete `build/lib/copilot.ts` (trim only), do NOT remove the `build/next/index.ts` copilot bootstrap entries, do NOT touch the SDK/runtime prebuilds / ASAR-unpack / win32 native-patch globs in the gulpfiles — all of that is Stage B (rev-3).
- Every task ends with its listed checks passing and a commit; do not push.
- Line anchors below were verified 2026-12-23 against `b282b1ac7d9`; re-verify with grep before editing (they drift).

## Review Focus

- **Agent host with the Copilot provider unregistered** must still boot and still register its other providers (claude/codex) — Task 2 pins this with the existing agentHost startup tests.
- **Runtime reads of `defaultChatAgent` that typecheck cannot see** (context keys, JSON-driven reads) must degrade to "feature hidden", not throw — Task 6's guards + `--grep chat`/`--grep account` unit runs.
- **Stale `build-fast` state** (`build/next` state.json saved with a `copilot` lane) must not crash the new build-fast — Task 3 adds a compat test before the refactor.
- **`copilotVersions`/`copilotRuntimeVersion` removal with SDK still shipping** — every remaining reader (`agentHostTelemetryService`, `managedSettings`, `copilotAgent`) uses optional chaining and must degrade silently; Task 2 removes the stamp + About lines + `dialog.test.ts` update, and the gulpfile guard must go in the same commit (it throws on a missing field).
- **Shim removal vs SDK-bundled binaries**: Task 4 deletes `copilot_shim/` and its packaging, but `tgrep`/SDK platform binaries still ship via `@microsoft/copilot-sdk` until B — Task 9's bundle grep allows SDK paths and forbids shim/extension paths.

---

### Task 1: Extension, workspace, and script lanes

**Files:**
- Delete: `extensions/copilot/` (whole tree)
- Modify: `pnpm-workspace.yaml` (drop `extensions/copilot`, `extensions/copilot/chat-lib` member lines)
- Modify: `package.json` (scripts `compile` line 33 → drop `compile-copilot` lane; delete `compile-copilot` 35, `watch-copilot` 67, `watch-copilotd` 68, `kill-watch-copilotd` 69, `copilot:setup` 106, `copilot:get_token` 107; `watch` 44 and `watch-transpile` 45 → drop `watch-copilot` lane)
- Regenerate: `pnpm-lock.yaml`

**Interfaces:**
- Produces: no npm script or workspace member references `extensions/copilot`; later tasks' `pnpm run compile` / `watch` must not mention copilot.

- [x] **Step 1:** `git rm -r --quiet extensions/copilot` (109 MB tree).
- [x] **Step 2:** Edit `pnpm-workspace.yaml` and `package.json` per Files. Keep lines 42-43 (`agent-host:*-copilot-meta`) and the two `onlyBuiltDependencies` copilot pins.
- [x] **Step 3:** Run `pnpm install` — expect exit 0 and a regenerated `pnpm-lock.yaml` without `extensions/copilot` importers.
- [x] **Step 4:** Verify: `grep -c "copilot" package.json` → only the two `agent-host:` script lines remain (expect `2`); `grep -n "extensions/copilot" pnpm-workspace.yaml pnpm-lock.yaml` → no matches.
- [x] **Step 5:** Commit: `git add -A && git commit -m "copilot-removal(A): remove copilot extension, workspace members, and build lanes"`

### Task 2: Unregister the Copilot provider + drop Copilot version metadata (rev-3 scope)

**Files:**
- Modify: `src/vs/platform/agentHost/node/agentHostMain.ts` (drop the `CopilotAgent` import ~31, comment ~84, `registerProvider(... CopilotAgent ...)` ~249) — provider code stays on disk until B but never activates
- Delete: `src/vs/platform/agentHost/node/copilot/copilotSandboxCertificateCli.ts` + `src/vs/platform/agentHost/test/node/copilotSandboxCertificateCli.test.ts`
- Modify: `src/server-main.ts` (delete the `agent-host-ca` branch ~48-56 and the `'agent-host-ca'` / `'agent-host-ca-confirm'` entries in the arg lists ~28-29; check the usage/help text for the flag too)
- Do NOT delete `prompts/allPrompts.ts` / `anthropicPrompt.ts` / `openaiPrompt.ts` — `copilotSessionLauncher.ts:69` side-effect-imports the barrel (production, kept until B); `agentHostPromptRegistry.test.ts` stays untouched
- Modify: `package.json` (delete `copilotRuntimeVersion` ~282; **keep** the `@microsoft/copilot-sdk` dependency — rev-3)
- Modify: `src/vs/platform/product/common/product.ts` (delete the `copilotVersions` stamp block ~61-66 and the `copilotRuntimeVersion` member of the package-config type ~12; keep `copilotVersions?` in `src/vs/base/common/product.ts` — kept readers use `?.`)
- Modify: `build/gulpfile.vscode.ts` — ONLY the runtime-version guard 47-49 and the `copilotVersions` stamp 208-210 (they read the deleted `copilotRuntimeVersion` field; leaving them would make every gulp invocation throw), and drop `getCopilotRuntimeVersion` from the `./lib/copilot.ts` import line 30
- Modify: `src/vs/platform/dialogs/electron-browser/dialog.ts` (drop the Copilot version lines from the About string ~25-40 incl. `formatCopilotVersion`) and `src/vs/platform/dialogs/test/electron-browser/dialog.test.ts`

**Interfaces:**
- Produces: `agentHostMain.ts` registers only non-Copilot providers (claude/codex); `product.copilotVersions` is never stamped (type member stays, readers degrade via `?.`); no `copilotRuntimeVersion` in any package.json; `@microsoft/copilot-sdk` remains a runtime dep (Task 4/5 packaging for it stays).

- [x] **Step 1:** Re-verify anchors with grep; confirm the only production import of `CopilotAgent` is `agentHostMain.ts` (earlier grep: rest are comments).
- [x] **Step 2:** Apply all Files edits.
- [x] **Step 3:** `pnpm run typecheck-client` — expect exit 0.
- [x] **Step 4:** Build once so tests can run: `pnpm run build-fast` (first run compiles client + extensions; later tasks reuse its output). Then run `./scripts/test.sh --grep "dialogs"` and `./scripts/test.sh --grep "agent host"` — expect pass (agent-host boot tests now run with the Copilot provider unregistered: this pins Review Focus #1).
- [x] **Step 5:** Commit: `git add -A && git commit -m "copilot-removal(A): unregister copilot provider, drop copilot version metadata"`

### Task 3: build-fast copilot lane removal

**Files:**
- Modify: `build/next/build-fast.ts` (remove `'copilot'` from `BuildLane` 26-27, `COPILOT_BUILD_ARGS` 22, snapshot/state fields 35/48/66/220, plan logic 85/107/144-145/240/380-381/386/390-395/405-406/422/462)
- Modify: `build/next/index.ts` (help text 902)
- Modify: `build/next/test/build-fast.test.ts` (drop copilot-lane cases; 26 copilot mentions)

**Interfaces:**
- Produces: `BuildLane = 'client' | 'extensions'`; state.json readers must ignore a legacy `copilot` field (Review Focus #3).

- [x] **Step 1:** In `build/next/test/build-fast.test.ts`, add a test: reading a saved state.json that still contains a `copilot` lane field yields a valid plan (no throw). Run it; expect FAIL against current code only if the reader is strict — if it already passes, keep the test as the pin and note so in the commit message.
- [x] **Step 2:** Refactor `build-fast.ts` to two lanes; delete copilot logic; update remaining tests.
- [x] **Step 3:** Run the build-fast tests (runner per `build/package.json` scripts, e.g. `pnpm -C build test` — confirm script name there) — expect pass.
- [x] **Step 4:** `pnpm run build-fast --client-only` on the repo — expect success (real state file compat check).
- [x] **Step 5:** Commit: `git add -A && git commit -m "copilot-removal(A): drop copilot lane from build-fast"`

### Task 4: Desktop packaging strip (extension + shim only; SDK/runtime packaging stays until B)

**Files:**
- Modify: `build/gulpfile.vscode.ts` — import 28 (drop `compileCopilotExtensionBuildTask`), import 30 (drop `renderCopilotShimLauncher`; **keep** the SDK/runtime helpers `ensureCopilotPlatformPackage`, `getCopilotExcludeFilter`, `getCopilotTgrepExcludeFilter`, `getCopilotRuntimePrebuildFiles`, `getRipgrepExcludeFilter` — rev-3), shim packaging 432-444, series entry 619. **Keep until B:** prebuilds/filters 255-262, asarUnpack entry 273, win32 native-patch globs `**/tgrep.exe` + `**/MicrosoftAuthClientCore.dll` (~524-527) — these bundle SDK-shipped binaries. (Guard 47-49 and stamp 208-210 already removed in Task 2.)
- Modify: `build/gulpfile.extensions.ts` — delete `compileCopilotExtensionBuildTask` (~282-287) and `packageCopilotExtensionStream` usage; check `build/lib/extensions.ts` for the stream function and delete it there too
- Modify: `build/lib/copilot.ts` — delete only `renderCopilotShimLauncher` + `CopilotShimLauncherOptions` (shim-only exports); the file itself survives until B
- Modify: `build/lib/test/extensions.test.ts` — drop the copilot **extension/shim** packaging asserts (keep any SDK/runtime-binary asserts)
- Delete: `copilot_shim/`, `resources/win32/bin/copilot.sh`, `build/win32/copilot.iss` (rev-4: the three `build/azure-pipelines/copilot*` deletions moved to Task 8 — `buildOnlyDependencies.test.ts` and `testCheckpointTemplates.test.ts` read those templates through surviving pipeline ymls, so deleting them here breaks the build test suite until the CI sweep lands)
- Modify: `build/gulpfile.vscode.win32.ts` — remove any `copilot.iss` / copilot-shim setup references (`grep -in copilot` to confirm sites)

**Interfaces:**
- Produces: no packaging path builds or bundles the copilot extension or shim; `build/lib/copilot.ts` still exports the SDK/runtime helpers consumed by Tasks 4-5 gulpfiles.

- [x] **Step 1:** Apply all `gulpfile.vscode.ts` edits; verify `grep -in "copilot" build/gulpfile.vscode.ts` shows only SDK/runtime-helper lines (prebuilds, filters, asarUnpack, native-patch globs) — no extension/shim references.
- [x] **Step 2:** Apply gulpfile.extensions.ts / lib/extensions.ts / lib/copilot.ts / extensions.test.ts edits; delete the six paths above; fix gulpfile.vscode.win32.ts.
- [x] **Step 3:** Run `pnpm -C build run typecheck` — expect exit 0. Run the build tests touching extensions packaging — expect pass.
- [x] **Step 4:** Smoke the gulpfile graph: `pnpm run gulp --tasks > /dev/null` — expect exit 0 (all gulpfiles load without the deleted helpers).
- [x] **Step 5:** Commit: `git add -A && git commit -m "copilot-removal(A): strip copilot extension and shim from desktop packaging and win32 assets"`

### Task 5: REH copilot-extension packaging strip

**Files:**
- Modify: `remote/package.json` — delete `copilotRuntimeVersion` (66) only; **keep** `@microsoft/copilot-sdk` (19) and `@vscode/copilot-api` (21) until B (rev-3)
- Modify: `build/gulpfile.reh.ts` — import 27 (`compileCopilotExtensionBuildTask`) and the copilot-extension series entry ~554 + any copilot-extension packaging lines. **Keep until B:** import 34 SDK/runtime helpers, prebuilds/filters 360-364, win32 native-patch copilot globs ~490
- No `build/lib/copilot.ts` deletion, no `build/lib/ripgrep.ts` (rev-3)

- [x] **Step 1:** Apply edits; `grep -in copilot build/gulpfile.reh.ts` shows only SDK/runtime-helper lines; `grep -in copilot remote/package.json` shows only the two kept dependency lines.
- [x] **Step 2:** Run `pnpm install` in `remote/` and at root — both exit 0.
- [x] **Step 3:** `pnpm -C build run typecheck` and `pnpm run gulp --tasks` — both exit 0.
- [x] **Step 4:** Commit: `git add -A && git commit -m "copilot-removal(A): strip copilot extension packaging from REH"`

### Task 6: product.json endpoints + `defaultChatAgent` type sweep

**Files:**
- Modify: `product.json` — delete the `defaultChatAgent` object; remove `GitHub.copilot-chat` from `trustedExtensionAuthAccess.github` / `.github-enterprise` (delete the keys if the arrays empty); same for `builtInExtensionsEnabledWithAutoUpdates`
- Modify: `src/vs/base/common/product.ts:306` — `readonly defaultChatAgent?: IDefaultChatAgent;`
- Modify: every file `typecheck-client` then flags (~40 of the 71 `defaultChatAgent` readers across `workbench/contrib` (33), `workbench/services` (5), `workbench/api` (2), `platform/extensionManagement` (2), `platform/{product,github,configuration}`, `editor/{common,contrib}`, `sessions/browser`) — guard each read (early-return / hide-the-feature pattern matching how each site already handles "chat unavailable")

**Interfaces:**
- Produces: `IProductConfiguration.defaultChatAgent?: IDefaultChatAgent` — all later tasks and Stage B rely on the optional type.

- [x] **Step 1:** Make the type optional first; run `pnpm run typecheck-client` and capture the full error list — that list is the work queue (pins Review Focus #2's static half).
- [x] **Step 2:** Edit `product.json` (validate with `node -e "JSON.parse(require('fs').readFileSync('product.json','utf8'))"`).
- [x] **Step 3:** Work the queue: guard each read site. Copilot-gated features (default account provider, entitlement/quota UI, gallery Copilot-migration entries) must go silent, not throw.
- [x] **Step 4:** `pnpm run typecheck-client` → exit 0.
- [x] **Step 5:** `./scripts/test.sh --grep "chat"` and `./scripts/test.sh --grep "account"` and `./scripts/test.sh --grep "extension management"` → pass (fix tests that asserted Copilot-endpoint behavior by deleting those cases — deleted functionality takes its tests).
- [x] **Step 6:** Commit: `git add -A && git commit -m "copilot-removal(A): remove defaultChatAgent endpoints and guard all readers"`

### Task 7: Test-source cleanup (integration, smoke, agent-host e2e)

**Files:**
- Modify: `scripts/test-integration.sh` — drop `copilot` from `KNOWN_SUITES` (102), delete `suite_copilot()` (351-353) and its `should_run_suite` registration (390)
- Modify: `test/smoke/src/areas/chat/*` and `test/smoke/src/areas/agentsWindow/*` — delete specs that require a Copilot provider (all of `chatSandbox/chatSessions/chatModelConfig/shellScenarios` flows that sign in or call Copilot; keep `chatDisabled.test.ts` if it passes provider-less — run it); delete `buildCopilotChatToken` / `getCopilotSmokeTestEnv` in `test/smoke/src/utils.ts` once no spec imports them; audit `test/smoke/src/areas/browserView/browserView.test.ts` copilot usage
- Modify: `test/integration/agentHost/` — delete copilot-provider specs (enumerate with `grep -ril copilot`); keep provider-neutral harness files unless they import deleted specs
- Modify: `.vscode-test.js` if it references the copilot extension suite (grep)

- [x] **Step 1:** Enumerate all three areas with `grep -ril copilot`; classify each hit: delete-spec vs strip-copilot-codepath (decide by whether the spec can pass with zero providers).
- [x] **Step 2:** Apply deletions/edits; `bash -n scripts/test-integration.sh` → clean.
- [x] **Step 3:** Compile smoke tests (`pnpm -C test/smoke run compile` — confirm script name in its package.json) → exit 0.
- [x] **Step 4:** Commit: `git add -A && git commit -m "copilot-removal(A): prune copilot-dependent integration and smoke tests"`

### Task 8: Dev tooling and CI hygiene

**Files:**
- Modify: `.vscode/launch.json` (24), `.vscode/settings.json` (200 `copilot_shim/Cargo.toml`; keep 75 copilotd-meta entry), `.vscode/tasks.json` ("Copilot - Build" task 208-223, its dependency in 244, watch task detail 27)
- Modify: `.github/workflows/*` — remove steps/lanes referencing deleted paths (`extensions/copilot`, `copilot_shim`, `build/azure-pipelines/copilot*`); audit `pr.yml`, `pr-{linux,darwin,win32}-test.yml`, `workspace_image/image.ts`, `pr-workspace-images.yml`, `pr-pnpm-store.yml`; leave issue-triage label configs alone (upstream repo labels, harmless)
- Modify: `build/azure-pipelines/` remaining references (grep for the deleted yml paths in other pipeline files)
- Delete (moved from Task 4, rev-4): `build/azure-pipelines/copilot/`, `build/azure-pipelines/copilot-shim/`, `build/azure-pipelines/product-copilot-recovery.yml` — together with the surviving references in platform pipeline ymls and the copilot expectations in `build/lib/test/testCheckpointTemplates.test.ts`, `build/lib/test/buildOnlyDependencies.test.ts`, `build/lib/test/detectChanges.test.ts`, `.github/actions/detect-changes/detect.ts`, and `build/azure-pipelines/oss/cargo-section4.test.ts` (parses the deleted `copilot_shim/Cargo.lock`)

- [x] **Step 1:** `grep -rin "extensions/copilot\|copilot_shim\|copilot.iss\|watch-copilot\|compile-copilot" .vscode .github build/azure-pipelines scripts` → repair every hit.
- [x] **Step 2:** Verify: same grep → zero matches; `grep -ril copilot .vscode` → only the copilotd-meta settings entry (line 75).
- [x] **Step 3:** Commit: `git add -A && git commit -m "copilot-removal(A): clean copilot references from dev tooling and CI"`

### Task 9: Full verification gate

No new deletions — run everything, fix fallout, commit fixes as `copilot-removal(A): verification fixes`.

- [x] **Step 1:** `pnpm install` → 0. `pnpm run typecheck-client` → 0. `pnpm run compile` → 0. `pnpm -C build run typecheck` → 0.
- [x] **Step 2:** `pnpm run build-fast` → 0 (client + extensions lanes, no copilot lane).
- [x] **Step 3:** Boot smoke: `./scripts/code.sh --disable-extensions &`, wait for window, kill; app log shows no uncaught errors and no Copilot network calls (`grep -i copilot` on the run log → only benign matches, e.g. copilot-api strings in kept agent code). Accepted: benign `CopilotCliAgentPluginDiscovery` WARNs (kept agent-host residue) and a *caught* `ErrorNoTelemetry` "No default agent contributed" (ChatSetupContribution no-ops without `defaultChatAgent`, by design).
- [x] **Step 4:** `./scripts/test.sh` full unit run → 84920 passing / 622 pending / 135 failing; all 135 are 5000ms rAF-throttle timeouts in suites untouched by the branch (MultiEditorTabsControl ×109, Spotlight, Notification telemetry, misc) that pass in isolation (414/0), plus `ChatListWidget` "falls back to a full refresh" reproduced on a `b282b1ac7d9` worktree baseline (pre-existing environmental). Branch-caused fallout fixed in `56879b7ddfc`: 4 `buildUpgradeUrlWithRedirect` assertions, 3 `ChatStatusDashboard` Copilot tests + orphan helper, `ChatStatusBarEntry` setup (sinon can't stub absent `product.defaultChatAgent` → synthetic assign). Post-review confirmation run on the final tree (`5551d63`): 84903/622/135 with an identical failure set.
- [x] **Step 5:** `pnpm run oxlint` over every file changed in Tasks 1-8 (`git diff --name-only b282b1ac7d9..HEAD -- '*.ts' '*.mts' | xargs pnpm run oxlint`) → clean (63 files + the 6 verification-fix files).
- [x] **Step 6:** Desktop bundle: `pnpm run gulp vscode-darwin-arm64-min` → 0, then: `find ../VSCode-darwin-arm64 -ipath '*copilot*' ! -ipath '*copilot-api*' ! -ipath '*copilot-sdk*' ! -ipath '*agentHost/node/copilot*' ! -ipath '*@github/copilot*'` → empty (rev-3 allowlist: SDK + bundled runtime + unregistered agent-host tree are documented residue until B); packaged `product.json` has no `defaultChatAgent`/`copilotVersions`; no copilot-shim binary or `extensions/copilot` dir in the bundle; `rg` present.
- [x] **Step 7:** REH bundle: `vscode-reh-darwin-arm64-min` → 0; same find-gate empty on `../VSCode-reh-darwin-arm64`; its `product.json` has no `defaultChatAgent`/`copilotVersions`/copilot keys; `rg` present.
- [x] **Step 8:** Update `.agents/map/07-build-test-tooling.md` and `.agents/map/03-platform.md` with a "Stage A removed" note listing deleted surfaces (map maintenance rule from `.agents/README.md`). Commit (`bd8fcee5f11`). During this, a real miss surfaced and was fixed in `56879b7ddfc`: Linux deb/rpm `/usr/bin/copilot` shim-link machinery.

---

**After Task 9:** run the whole-branch review (per chosen execution skill), then report to the user with the gate outputs before Stage B design begins.
