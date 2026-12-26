# Design: Remove GitHub Copilot from the Solution

Date: 2026-12-23 · Status: **landed** — Stage A shipped on `copilot-removal-stage-a`; Stage B (`.agents/plans/2026-12-24-copilot-removal-stage-b.md`, landed 2026-12-26 on `copilot-removal-stage-b`) resolved every "documented residue until Stage B" item below: `@microsoft/copilot-sdk`/`@github/copilot`/`@vscode/copilot-api` left the lockfile, `src/vs/platform/agentHost/node/copilot/` was deleted, and `build/lib/copilot.ts` + `build/agentHost/` were retired; the find-gate now runs with an empty allowlist · Owner: rework program (see `.agents/README.md`)

## Intent and why

The user is reworking this VS Code clone into their own product. GitHub Copilot — the extension, its endpoints, its runtime, and its shim — must not ship or build in their product. Decisions already made by the user:

- **Staged removal**, keeping the build green and a runnable app after every stage.
- **Scope of "Copilot"**: GitHub Copilot itself (extension, endpoints, agent host, shim, runtime packaging). The **provider-neutral Chat/Agents UI stays** — so the original "stage C" (deleting `contrib/chat` and the chat UI) is explicitly out of scope. The program is now two stages: **A (product strip)** then **B (Copilot-coupled source)**.

## Goals

- `pnpm install`, `pnpm run compile`, `pnpm run build-fast`, `./scripts/code.sh`, and a product packaging task all succeed with zero Copilot extension/shim/endpoint code shipped.
- No Copilot extension, shim, or service endpoints in the built product or `product.json`. **Rev-3 amendment:** the `@microsoft/copilot-sdk` package and its bundled Copilot runtime binaries ship until Stage B — implementation recon proved the agent-host Copilot provider is entangled with kept agent-host infrastructure (see adapter section), so their removal moved to B.
- Chat/Agents UI still opens and functions as far as it can without any Copilot provider (graceful degradation, no crashes).
- Each stage lands as a small set of clearly-described commits so future upstream rebases stay manageable.

## Non-goals

- Removing `contrib/chat`, `platform/chat`, `platform/mcp`, the Agents Window shell (`src/vs/sessions`), `contrib/sessions`, `chatWindow`, `browserView`, `onboarding`, or any provider-neutral chat/agent UI.
- Removing `extensions/github-authentication` or `platform/github` (shared with the GitHub Pull Requests extension).
- Rebranding `product.json` (separate future work).
- Keeping Copilot's proposed-API surface working for third-party extensions.

## Constraints

- Repo is a clean `microsoft/vscode` main clone; our diffs must stay rebase-friendly (touch upstream files minimally, prefer deletion of whole directories).
- Validation per `.github/copilot-instructions.md`: `pnpm run typecheck-client`, `pnpm run build-fast --client-only`, `./scripts/test.sh --grep …`, `pnpm run oxlint <files>`, `pnpm run valid-layers-check` when structure changes. Never npm/yarn for installs.
- Packaging tasks (`build/gulpfile.vscode.ts`) hard-fail on Copilot runtime version guards — they must be edited, not just skipped.

## Approaches considered

1. **Staged source removal (chosen, with user):** delete Copilot at product surface first (A), then Copilot-coupled source (B); verify build+run after each stage. Trades: slower to full removal; every step shippable and rebase-friendly.
2. **Build-exclusion only:** keep sources, exclude from bundling. Rejected — user wants removal, and dormant Copilot source keeps pulling in endpoints and deps.
3. **One-shot full deletion:** delete everything Copilot-mentioning at once (~6,500 files). Rejected — unreviewable, breaks the provider-neutral UI the user wants to keep, and would take days before anything runs again.

## Stage A — Product strip (this design's buildable scope)

Delete the Copilot product surface; leave all `src/vs` code and the agent-host build machinery untouched.

**Delete outright**

- `extensions/copilot/` (2,199 ts files, 109 MB, incl. `chat-lib` workspace package)
- `copilot_shim/` (Rust shim)
- `build/azure-pipelines/copilot/`, `resources/win32/bin/copilot.sh`, `build/win32/copilot.iss` (verify exact paths exist before deleting)

**Edit — workspace & scripts**

- `pnpm-workspace.yaml`: drop `extensions/copilot`, `extensions/copilot/chat-lib`, and the `@github/copilot*` / `@microsoft/copilot-sdk*` onlyBuiltDependencies pins
- `package.json`: `compile`/`watch`/`watch-transpile` drop `compile-copilot`/`watch-copilot` lanes; remove `compile-copilot`, `watch-copilot` scripts and `copilotRuntimeVersion` field
- `pnpm-lock.yaml`: regenerate via `pnpm install`

**Edit — build system**

- `build/gulpfile.vscode.ts`: remove the Copilot runtime version guard (lines ~47-49), `copilotVersions` stamp (~208-210), copilot-shim launcher packaging (~432-444), and the `compileCopilotExtensionBuildTask` entry in product task series (~619). **Rev-3 amendment:** the Copilot runtime prebuilds merge / ASAR-unpack special case / win32 native-patch globs for SDK-bundled binaries (~256-273, ~524-527) **stay until B** — the SDK still ships in A
- `build/gulpfile.extensions.ts`: remove `compileCopilotExtensionBuildTask` / `packageCopilotExtensionStream` usage (~282-287)
- `build/lib/copilot.ts`: **trim, do not delete (rev-3)** — remove only the shim launcher renderer (`renderCopilotShimLauncher`) and copilot-extension packaging helpers; the SDK/runtime helpers (`ensureCopilotPlatformPackage`, exclude filters, runtime prebuilds, `getCopilotRuntimeVersion`) stay until B because the SDK still ships. `getRipgrepExcludeFilter` stays where it is (no relocation needed once the file survives)
- `build/next/index.ts`, `build/next/build-fast.ts`: remove the build-fast Copilot lane; **keep the `vs/platform/agentHost/node/copilot/extensionHost/*` bootstrap entries until B** — `copilotAgent.ts:3081` spawns that bootstrap by path string and the provider code stays until B

**Edit — remote server (REH) (user decision: in Stage A scope)**

- `remote/package.json`: remove only the `copilotRuntimeVersion` field (~line 66); **keep `@microsoft/copilot-sdk` and `@vscode/copilot-api` until B** (rev-3, same rationale as root)
- `build/gulpfile.reh.ts`: remove the copilot-extension packaging (`compileCopilotExtensionBuildTask` import + series entry); keep the SDK/runtime helper imports and prebuild merges until B
- REH packaging joins the verification gate (step 8 below)
- `.github/workflows`: drop Copilot steps/pipelines that reference the deleted paths (audit; CI-only, non-blocking for local verification)

**Edit — product.json**

- Remove the entire `defaultChatAgent` block (27 Copilot endpoints/commands)
- Remove `GitHub.copilot-chat` from `trustedExtensionAuthAccess.github` / `.github-enterprise` and from `builtInExtensionsEnabledWithAutoUpdates`
- **`defaultChatAgent` undefined-safety (resolved by builder check):** make the field optional in `src/vs/base/common/product.ts` (today it is typed required at ~line 306, so runtime `undefined` would pass typecheck silently), then let `typecheck-client` surface **every** read site — including ones outside chat, e.g. `platform/extensionManagement/abstractExtensionManagementService.ts`, `extensionGalleryService.ts`, `workbench/services/accounts/defaultAccount.ts` — and guard each. The wide-but-mechanical sweep is sanctioned despite the rebase-friendliness constraint: silent runtime crashes are worse than a diff of small guards. Features gated on `defaultChatAgent` (Copilot default-account provider, entitlement/quota UI, gallery Copilot-migration entries) **disappear silently — that is the intended Stage A behavior**, no replacement UX in A.

**Copilot adapter inside the agent host (rev-3: deferred to Stage B — implementation recon overturned the pull-forward):** the agent host registers the `CopilotAgent` provider unconditionally at startup (`agentHostMain.ts:249`). The original pull-forward assumed `agentHost/node/copilot/` (148 files) was a deletable adapter; an import-graph BFS from every production file outside the directory proved otherwise — **142/148 files are transitively required by kept code**: the agent host's core services (`agentHostServices.ts` registers `CopilotAccountService`, `ByokLmProxyService`, `LocalModelSetupService`), `protocolServerHandler.ts`, `agentHostToolTelemetryId.ts`, `agentHostUtilityModelService.ts`, `agentHostContributions.ts`, `agentHostAutomationCustomizations.ts`, even `claude/claudeAgent.ts` (`copilotGitProject`), and `server-main.ts` (cert CLI). Provider and infrastructure import each other bidirectionally, and 4 kept-reachable files import `@microsoft/copilot-sdk` as runtime values (incl. `localModelBridge/shim/copilotRequestHandler.ts`), so the SDK cannot be demoted to a devDependency without killing the local-model feature — a Stage B product decision. Therefore Stage A (user-approved 2026-12-23):

- **Unregisters** the `CopilotAgent` provider in `agentHostMain.ts` (import + registration) — the provider never activates, so Copilot is functionally absent from the app even though the code remains
- Deletes only the 1 truly orphaned file: `copilotSandboxCertificateCli.ts` (+ its `server-main.ts` `agent-host-ca` branch + test). The `prompts/{allPrompts,anthropicPrompt,openaiPrompt}.ts` barrel stays — `copilotSessionLauncher.ts:69` imports it for side effects (an import-graph BFS that missed side-effect imports initially flagged it deletable; caught at implementation)
- **Keeps `@microsoft/copilot-sdk` as a runtime dependency** (and in `remote/package.json`) — its platform/runtime binaries ship in A as **documented residue until Stage B**, same policy as `@vscode/copilot-api` (kept claude/codex agents use `CAPIClient` via `node/shared/copilotApiService.ts`)
- Removes `copilotRuntimeVersion` (root + `remote/package.json`) and the `copilotVersions` runtime stamp (`src/vs/platform/product/common/product.ts:61-66`) + About-dialog Copilot version lines (`src/vs/platform/dialogs/electron-browser/dialog.ts` + its test) — safe because every remaining reader (`agentHostTelemetryService`, `managedSettings`, `copilotAgent`) uses optional chaining
- The agent host itself **stays**; the whole `node/copilot/` tree (minus the 1 deleted file) is deleted or restructured in Stage B, where the claude/codex/infrastructure split gets its own design

- **Keep until Stage B** (agent-host machinery that is not cleanly separable from Copilot): `src/vs/platform/agentHost/node/copilot/` (minus the 1 deleted file) with its `build/next` bootstrap entries, `@microsoft/copilot-sdk` + bundled runtime binaries, `@vscode/copilot-api`, the SDK/runtime helpers in `build/lib/copilot.ts`, the rest of `src/vs/platform/agentHost`, `src/vs/sessions`, `build/{agent-sdk,agentHost,codex,dictation-runtime}`, `scripts/code-agent-host.*`, `test/integration/agentHost` (minus its Copilot specs, pruned in A), `agent-host:*` package scripts, `product.json` agent keys (`agentsTelemetryAppName`, `voiceWsUrl`, `sessionsWindowAllowedExtensions`).

**Test-source policy (resolved by builder check Q5):** tests that exercise deleted functionality are pruned in the same commit as the deletion — `build/next/test/build-fast.test.ts` Copilot lane, `build/lib/test/extensions.test.ts` Copilot packaging asserts, `test/smoke/src/areas/chat/*` Copilot-driven flows, Copilot specs in `test/integration/agentHost`. "Green" means: everything that still exists passes; deleted features take their tests with them.

**Empty-state expectation (resolved by builder check Q4):** with the Copilot provider unregistered the Chat view/Agents Window may show a bare empty or self-hidden state (`chatSetup` already self-hides when `defaultChatAgent` is absent); non-Copilot agent-host providers (claude/codex) may still be offered — that is intended. Stage A owes **no new UI**; the smoke gate asserts "opens, no crash, no Copilot provider offered".

**Stage A verification (all must pass, in order)**

1. `pnpm install`
2. `pnpm run typecheck-client`
3. `pnpm run compile` (extensions + client)
4. Build-script tests for the edited `build/*.ts` (compile-build / `build` folder `pnpm run typecheck` + its tests) — A edits build code, so this gate is mandatory
5. `pnpm run build-fast` then `./scripts/code.sh` — smoke: app boots, Chat view opens to empty/hidden state without error, no Copilot extension present, no Copilot network calls in logs
6. `./scripts/test.sh --grep chat` plus every suite touched by the undefined-safety sweep
7. `pnpm run oxlint` on every edited upstream file
8. One packaging run: `pnpm run gulp vscode-darwin-arm64-min` succeeds and `find ../VSCode-darwin-arm64 -ipath '*copilot*' ! -ipath '*copilot-api*' ! -ipath '*copilot-sdk*' ! -ipath '*agentHost/node/copilot*' ! -ipath '*@github/copilot*'` returns nothing (rev-3: SDK + its bundled runtime + the agent-host copilot tree are documented residue until B), the packaged `product.json` has no `defaultChatAgent`/`copilotVersions`, and no `extensions/copilot` or copilot-shim binaries appear in the bundle; plus the REH bundle: `pnpm run gulp vscode-reh-darwin-arm64-min` (task name to confirm in `build/gulpfile.reh.ts`) with the same greps

## Open decisions (user)

- ~~REH scope~~ — **resolved: REH is in Stage A scope** (user chose this on 2026-12-23). Desktop and server bundles must both be free of the Copilot extension/shim/endpoints at the end of A; SDK + agent-host copilot tree are documented residue until B (rev-3).
- ~~Agent-host adapter in A~~ — **resolved: deferred to Stage B** (user chose this on 2026-12-23 after import-graph recon proved `node/copilot/` is entangled infrastructure, not a deletable adapter). A unregisters the provider; B does the surgery.

## Stage B — Copilot-coupled source (directional; gets its own design after A lands)

Remove the source that exists to serve Copilot, while keeping provider-neutral UI:

- **Agent-host Copilot surface (moved from A, rev-3):** delete/restructure `src/vs/platform/agentHost/node/copilot/` — requires deciding the fate of the entangled infrastructure (`CopilotAccountService`, `ByokLmProxyService`, `localModelBridge` incl. its SDK-importing shim, `copilotBuiltinSkills`, `copilotGitProject`, `copilotPluginConverters`, tool-telemetry mappings, `copilotModelSources`, sandbox cert) and rewiring the ~9 kept-root importers; then drop `@microsoft/copilot-sdk` (+ bundled runtime/tgrep), `@vscode/copilot-api`, `src/typings/copilot-api.d.ts`, the SDK/runtime helpers in `build/lib/copilot.ts` (delete the file), the `build/next` bootstrap entries, and the SDK/runtime packaging in both gulpfiles
- `src/vs/platform/agentHost` (2,866 files) + `agentPlugins`, `artifactIntegrations`, `customizationMarketplace`, `localTranscription`, and Copilot-only bits of `endpoint`/`defaultAccount` (audit)
- Sessions providers that hard-bind Copilot/agent-host: `src/vs/sessions/contrib/providers/{agentHost,copilotChatSessions}` (and decide `remoteAgentHost` after inspecting its dependency on `platform/agentHost`)
- Contribs: `remoteCodingAgents`, `aiToolUsage`, `agentsVoice` (depends on Copilot voice service), plus Copilot-specific strings/commands in `onboarding`, `terminal-suggest`, `git` (generate-commit-message hooks), `merge-conflict` (resolve-merge-conflicts hook) — audit each
- Build/test: `build/{agent-sdk,agentHost,codex,dictation-runtime}`, `test/integration/agentHost`, `scripts/code-agent-host.*`, `agent-host:*` scripts, `product.json` agent keys
- The known coupling to solve: `sessions` contrib imports `contrib/chat` (fine, chat stays) and the agent-host providers (deleted); `remoteTunnel`/`notebook` import `contrib/chat` (unaffected)
- **Verification checklist addition (Stage A lesson, whole-branch review 2026-12-24):** a typecheck-driven sweep only catches surfaces statically gated on `product.defaultChatAgent`; Copilot surfaces *not* gated on it stay runtime-reachable. B's gate must grep kept user-visible strings/commands/settings for Copilot (command palette titles, quick-input prompts, `chat.*` settings, policy catalog entries) and trace each to a runtime path, not just to a compile error. Stage A's own instance (the macOS "Install 'code' and optionally 'copilot' commands in PATH" action + `chat.copilotCliCommand.enabled` + `CopilotCliCommand` policy) was caught in review and fixed post-gate.

## Left to the builder

- Exact edit sites beyond the line anchors above (they drift; re-verify at implementation time)
- Order of edits within Stage A (suggested: delete dirs → workspace/scripts → build → product.json → undefined-safety audit)
- How to record removed-vs-upstream diffs for rebase aid (suggestion: one commit per bullet group above, message prefixed `copilot-removal(A):`)
