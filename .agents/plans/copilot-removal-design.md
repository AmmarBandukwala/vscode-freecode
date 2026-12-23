# Design: Remove GitHub Copilot from the Solution

Date: 2026-12-23 · Status: awaiting approval (rev 2, post builder-check) · Owner: rework program (see `.agents/README.md`)

## Intent and why

The user is reworking this VS Code clone into their own product. GitHub Copilot — the extension, its endpoints, its runtime, and its shim — must not ship or build in their product. Decisions already made by the user:

- **Staged removal**, keeping the build green and a runnable app after every stage.
- **Scope of "Copilot"**: GitHub Copilot itself (extension, endpoints, agent host, shim, runtime packaging). The **provider-neutral Chat/Agents UI stays** — so the original "stage C" (deleting `contrib/chat` and the chat UI) is explicitly out of scope. The program is now two stages: **A (product strip)** then **B (Copilot-coupled source)**.

## Goals

- `pnpm install`, `pnpm run compile`, `pnpm run build-fast`, `./scripts/code.sh`, and a product packaging task all succeed with zero Copilot code shipped.
- No Copilot extension, runtime binaries (incl. `@microsoft/copilot-sdk` platform packages), shim, or service endpoints in the built product or `product.json`.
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

- `build/gulpfile.vscode.ts`: remove the Copilot runtime version guard (lines ~47-49), `copilotVersions` stamp (~208-210), Copilot runtime prebuilds merge (~256-273), copilot-shim launcher packaging (~432-444), the `compileCopilotExtensionBuildTask` entry in product task series (~619), and the `./lib/copilot.ts` import surface it still needs
- `build/gulpfile.extensions.ts`: remove `compileCopilotExtensionBuildTask` / `packageCopilotExtensionStream` usage (~282-287)
- `build/lib/copilot.ts`: **delete in A** — all importers are cleaned in A (desktop, extensions, and `build/gulpfile.reh.ts:34`, whose five Copilot helpers — `ensureCopilotPlatformPackage`, exclude filters, runtime prebuilds — are removed with their call sites)
- `build/next/index.ts`, `build/next/build-fast.ts`: remove Copilot lanes/excludes and the `vs/platform/agentHost/node/copilot/extensionHost/*` bootstrap entries (audit exact usage during implementation)

**Edit — remote server (REH) (user decision: in Stage A scope)**

- `remote/package.json`: remove `@microsoft/copilot-sdk`, `@vscode/copilot-api`, and the `copilotRuntimeVersion` field (~line 66)
- `build/gulpfile.reh.ts`: remove all Copilot helper imports/usages so server bundles carry no Copilot runtime for the server-side agent host
- REH packaging joins the verification gate (step 8 below)
- `.github/workflows`: drop Copilot steps/pipelines that reference the deleted paths (audit; CI-only, non-blocking for local verification)

**Edit — product.json**

- Remove the entire `defaultChatAgent` block (27 Copilot endpoints/commands)
- Remove `GitHub.copilot-chat` from `trustedExtensionAuthAccess.github` / `.github-enterprise` and from `builtInExtensionsEnabledWithAutoUpdates`
- **`defaultChatAgent` undefined-safety (resolved by builder check):** make the field optional in `src/vs/base/common/product.ts` (today it is typed required at ~line 306, so runtime `undefined` would pass typecheck silently), then let `typecheck-client` surface **every** read site — including ones outside chat, e.g. `platform/extensionManagement/abstractExtensionManagementService.ts`, `extensionGalleryService.ts`, `workbench/services/accounts/defaultAccount.ts` — and guard each. The wide-but-mechanical sweep is sanctioned despite the rebase-friendliness constraint: silent runtime crashes are worse than a diff of small guards. Features gated on `defaultChatAgent` (Copilot default-account provider, entitlement/quota UI, gallery Copilot-migration entries) **disappear silently — that is the intended Stage A behavior**, no replacement UX in A.

**Copilot adapter inside the agent host (pulled forward from B — builder-check Q1, refined by implementation recon):** the agent host registers the `CopilotAgent` provider unconditionally at startup (`agentHostMain.ts:249`) and `agentHost/node/copilot/` (148 files) imports `@microsoft/copilot-sdk` as runtime values, which keeps the SDK (and its platform runtime binaries, merged into the product via optionalDependencies + an ASAR-unpack special case) in the shipped app. Therefore Stage A:

- Deletes `src/vs/platform/agentHost/node/copilot/` and its registration in `agentHostMain.ts` (and the `build/next/index.ts:115-116` bootstrap entries)
- **Moves `@microsoft/copilot-sdk` from dependencies to devDependencies** — recon shows every remaining consumer outside `node/copilot/` is `import type` only (`agentHostOTelService` ×2, `agentHostGitHubTelemetryRouter`), so types stay available for compilation while packaging (which merges production deps only) ships no SDK runtime or platform binaries
- **Keeps `@vscode/copilot-api` as a runtime dependency** — the kept claude/codex agents use `CAPIClient` at runtime via `node/shared/copilotApiService.ts` (used by `agentService`, `missionControl`, claude/codex agents & shared services). It is pure JS (no binaries); it is a **documented residual until Stage B**, where the claude/codex/agent-host decision happens
- Removes `copilotRuntimeVersion` (root + `remote/package.json`) and the `copilotVersions` runtime stamp (`src/vs/platform/product/common/product.ts:61-66`) + About-dialog Copilot version lines (`src/vs/platform/dialogs/electron-browser/dialog.ts` + its test)
- The agent host itself **stays** (provider-neutral runtime); only its Copilot adapter goes

**Keep until Stage B** (agent-host machinery that is not Copilot-specific): the rest of `src/vs/platform/agentHost`, `src/vs/sessions`, `build/{agent-sdk,agentHost,codex,dictation-runtime}`, `scripts/code-agent-host.*`, `test/integration/agentHost` (minus its Copilot specs, pruned in A), `agent-host:*` package scripts, `product.json` agent keys (`agentsTelemetryAppName`, `voiceWsUrl`, `sessionsWindowAllowedExtensions`).

**Test-source policy (resolved by builder check Q5):** tests that exercise deleted functionality are pruned in the same commit as the deletion — `build/next/test/build-fast.test.ts` Copilot lane, `build/lib/test/extensions.test.ts` Copilot packaging asserts, `test/smoke/src/areas/chat/*` Copilot-driven flows, Copilot specs in `test/integration/agentHost`. "Green" means: everything that still exists passes; deleted features take their tests with them.

**Empty-state expectation (resolved by builder check Q4):** with zero providers the Chat view/Agents Window may show a bare empty or self-hidden state (`chatSetup` already self-hides when `defaultChatAgent` is absent). Stage A owes **no new UI**; the smoke gate asserts "opens, no crash, no provider offered".

**Stage A verification (all must pass, in order)**

1. `pnpm install`
2. `pnpm run typecheck-client`
3. `pnpm run compile` (extensions + client)
4. Build-script tests for the edited `build/*.ts` (compile-build / `build` folder `pnpm run typecheck` + its tests) — A edits build code, so this gate is mandatory
5. `pnpm run build-fast` then `./scripts/code.sh` — smoke: app boots, Chat view opens to empty/hidden state without error, no Copilot extension present, no Copilot network calls in logs
6. `./scripts/test.sh --grep chat` plus every suite touched by the undefined-safety sweep
7. `pnpm run oxlint` on every edited upstream file
8. One packaging run: `pnpm run gulp vscode-darwin-arm64-min` succeeds and `find ../VSCode-darwin-arm64 -ipath '*copilot*' ! -ipath '*copilot-api*'` returns nothing, the packaged `product.json` has no `defaultChatAgent`/`copilotVersions`, and no `@microsoft/copilot-sdk` appears in the packaged `node_modules` (this is the gate that forced the SDK/adapter pull-forward); plus the REH bundle: `pnpm run gulp vscode-reh-darwin-arm64-min` (task name to confirm in `build/gulpfile.reh.ts`) with the same greps

## Open decisions (user)

- ~~REH scope~~ — **resolved: REH is in Stage A scope** (user chose this on 2026-12-23). Desktop and server bundles must both be Copilot-free at the end of A.

## Stage B — Copilot-coupled source (directional; gets its own design after A lands)

Remove the source that exists to serve Copilot, while keeping provider-neutral UI:

- `src/vs/platform/agentHost` (2,866 files) + `agentPlugins`, `artifactIntegrations`, `customizationMarketplace`, `localTranscription`, and Copilot-only bits of `endpoint`/`defaultAccount` (audit)
- Sessions providers that hard-bind Copilot/agent-host: `src/vs/sessions/contrib/providers/{agentHost,copilotChatSessions}` (and decide `remoteAgentHost` after inspecting its dependency on `platform/agentHost`)
- Contribs: `remoteCodingAgents`, `aiToolUsage`, `agentsVoice` (depends on Copilot voice service), plus Copilot-specific strings/commands in `onboarding`, `terminal-suggest`, `git` (generate-commit-message hooks), `merge-conflict` (resolve-merge-conflicts hook) — audit each
- Build/test: `build/{agent-sdk,agentHost,codex,dictation-runtime}`, `test/integration/agentHost`, `scripts/code-agent-host.*`, `agent-host:*` scripts, `product.json` agent keys
- The known coupling to solve: `sessions` contrib imports `contrib/chat` (fine, chat stays) and the agent-host providers (deleted); `remoteTunnel`/`notebook` import `contrib/chat` (unaffected)

## Left to the builder

- Exact edit sites beyond the line anchors above (they drift; re-verify at implementation time)
- Order of edits within Stage A (suggested: delete dirs → workspace/scripts → build → product.json → undefined-safety audit)
- How to record removed-vs-upstream diffs for rebase aid (suggestion: one commit per bullet group above, message prefixed `copilot-removal(A):`)
