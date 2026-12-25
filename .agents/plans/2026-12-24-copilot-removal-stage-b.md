# Copilot Removal Stage B Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make claude/codex agent sessions run entirely on local models (built-in GGUF/llama.cpp bridge + BYOK via the renderer LM API), then delete every remaining Copilot source: the agent-host Copilot provider tree, `@microsoft/copilot-sdk`, `@vscode/copilot-api`, cloud sessions providers, and the codex native cloud path.

**Architecture:** Three green sub-stages on one branch: **B1** moves the local-model bridge, BYOK proxy, and kept shared infra out of `src/vs/platform/agentHost/node/copilot/` into provider-neutral modules (pure moves, zero behavior change — claude/codex still ride CAPI). **B2** gives the claude/codex loopback proxies local + BYOK upstreams and unifies the model catalog/selection id (CAPI still present but unused by default). **B3** deletes the now-dead Copilot tree, SDK, cloud providers, and build machinery, ending with an empty-allowlist `*copilot*` find-gate.

**Tech Stack:** TypeScript (VS Code `src/vs`), Electron, node test suites via `./scripts/test.sh` (mocha), gulp packaging tasks, pnpm workspaces.

**Spec:** `.agents/plans/copilot-removal-stage-b-design.md` (rev 2 — read its "Key architecture findings", "User decisions", and "Builder-check resolutions" sections before any task; they are binding).

## Global Constraints

- Branch `copilot-removal-stage-b` created off `copilot-removal-stage-a` HEAD; never commit to `main`; never push.
- Every commit message prefixed `copilot-removal(B): `.
- pnpm only (`pnpm@12.26.0` via corepack under nvm Node — `source ~/.nvm/nvm.sh && nvm use` in every shell). Tabs indentation.
- Green-per-stage: after every task, `pnpm run compile-client` exits 0; after every sub-stage, the full Stage A gate (below) is green.
- Full unit suite: kill stray `.build/electron` processes first, run `./scripts/test.sh` in background **without a timeout** (~21 min). Baseline failure set (run 6 on `5551d63`): 84903 passing / 622 pending / 135 failing — all 135 are 5000ms rAF-throttle timeouts in branch-untouched suites (MultiEditorTabsControl ×109, Spotlight ×11, Notification telemetry ×6, misc) + `ChatListWidget` "falls back to a full refresh"; any *new* failure name is regressions to fix.
- Bundles: `pnpm run gulp vscode-darwin-arm64-min` → `../VSCode-darwin-arm64`, `pnpm run gulp vscode-reh-darwin-arm64-min` → `../VSCode-reh-darwin-arm64`. Find-gate (B1/B2, Stage A allowlist): `find <bundle> -ipath '*copilot*' ! -ipath '*copilot-api*' ! -ipath '*copilot-sdk*' ! -ipath '*agentHost/node/copilot*' ! -ipath '*@github/copilot*'` → empty. B3 final: same find **without** exclusions → empty.
- `build/lib/policies/policyData.jsonc` is hand-edited (export-policy-data needs GitHub device auth); `agentHostPolicySupport.test.ts` asserts catalog↔`agentHostPolicySupport.ts` equality — edit both in lockstep.
- oxlint over changed `.ts` files: `pnpm run oxlint <files>`.

## Review Focus

Failure classes no task's tests fully exercise until the named task pins them:

1. **Inference egress through cloud paths not named "copilot"** (codex native `requires_openai_auth`, voice WS URL, telemetry endpoints): a user running a local session expects zero non-loopback network during a turn. Pinned by Task 10 Step 7 (boot-smoke egress assertion) and Task 16 Step 5 (reachability grep).
2. **Selection-id mismatch** — picker id ≠ proxy route-table key ≠ harness-accepted model id → session fails to start or silently serves the wrong model. Pinned by Task 9 Step 5 (round-trip test).
3. **Streaming/tool-call parity in wire translation** — truncated SSE or dropped `tool_use`/function-call blocks → hung or silently-wrong turns. Pinned by Task 6 Step 4 and Task 7 Step 4 (canned-SSE translation tests).
4. **BYOK provider extension not activating in the sessions window** → model picker empty in the product's primary surface. Pinned by Task 10 Step 7 (stub extension declaring `capabilities.agentsWindow.supported`).
5. **Policy catalog drift** — deleting a policy registration from only one of the two coupled files breaks the enterprise managed-settings contract. Pinned by the equality test run in Tasks 12 and 16.

---

### Task 1: Extract bridge to `node/localModels/`

**Files:**
- Create: `src/vs/platform/agentHost/node/localModels/` (from `node/copilot/localModelBridge/`, minus `shim/copilotRequestHandler.ts`)
- Create: `src/vs/platform/agentHost/node/localModels/selectionId.ts` (moved `getLocalModelSelectionId`)
- Modify: `node/copilot/copilotSessionLauncher.ts`, `node/copilot/copilotAgent.ts` (import the moved helper), `node/agentHostServices.ts`, `node/localModelSetupChannel.ts`
- Move: `test/node/localModelBridge/` → `test/node/localModels/` (except `copilotRequestHandler.test.ts`, which stays at `test/node/localModelBridge/` and repoints to the handler's new home)
- Relocate: `node/copilot/localModelBridge/shim/copilotRequestHandler.ts` → `node/copilot/copilotRequestHandler.ts`

**Interfaces:**
- Produces: `node/localModels/` module — `localModelProvider.ts` (`ILocalModelProvider`, `ILocalModelStatusV1`), `localModelSetupService.ts`, `shim/{routeTable,servingAccess,servingAccessImpl,turnLedger,requestRouter,serverSupervisor,store,downloader,gpuMemoryProbe,llamaCppRuntime,llamaPreset,modelCatalog,processLock,processRunner,gguf,servingProfile,constants}.ts`, `selectionId.ts` exporting `getLocalModelSelectionId(...) -> string` (same signature as in copilotSessionLauncher).
- Consumes: nothing from other B-tasks.

- [x] **Step 1:** Create branch: `git checkout -b copilot-removal-stage-b`.
- [x] **Step 2:** Move `getLocalModelSelectionId` (and only it) from `copilotSessionLauncher.ts` into new `localModelBridge/selectionId.ts`; update `copilotSessionLauncher.ts` and `copilotAgent.ts` imports. Run `pnpm run compile-client` → 0.
- [x] **Step 3:** `git mv src/vs/platform/agentHost/node/copilot/localModelBridge src/vs/platform/agentHost/node/localModels`, then `git mv src/vs/platform/agentHost/node/localModels/shim/copilotRequestHandler.ts src/vs/platform/agentHost/node/copilot/copilotRequestHandler.ts`. Fix relative-depth imports in moved files (one level shallower: `../../../../../../` → `../../../../../` for `base/`, `nls`; `../../../../../` → `../../../../` for `platform/*` siblings) — drive with `pnpm run compile-client` errors.
- [x] **Step 4:** Update external importers: `agentHostServices.ts` (`localModelBridge/localModelSetupService.js` → `localModels/localModelSetupService.js`), `localModelSetupChannel.ts` (same pattern), `git mv test/node/localModelBridge test/node/localModels`, move `copilotRequestHandler.test.ts` back out to `test/node/localModelBridge/`, update all test imports (`copilotAgent.test.ts`, `copilotAgentSession.test.ts`, `copilotSessionLauncher.test.ts`).
- [x] **Step 5:** `pnpm run compile-client` → 0; `./scripts/test.sh --grep "localModel|LocalModel|downloader|serverSupervisor|routeTable|turnLedger|requestRouter|servingAccess"` → all pass; `pnpm run oxlint` on changed files → clean.
- [x] **Step 6:** Commit `copilot-removal(B): extract local-model bridge to provider-neutral node/localModels`.

### Task 2: Extract BYOK proxy to `node/byokLm/`

**Files:**
- Move: `node/copilot/{byokLmProxyService,byokResponsesTranslation,toolSearchDeferral}.ts` → `node/byokLm/`
- Modify: `node/agentHostServices.ts`, `node/copilot/copilotAgent.ts` (+ any `node/copilot/*` importer of the three), test imports in `test/node/{byokLmProxyService,byokResponsesTranslation,toolSearchDeferral,copilotAgent,copilotSessionLauncher,copilotSessionLauncherTestHelpers}.test.ts`

**Interfaces:**
- Produces: `node/byokLm/byokLmProxyService.ts` (`IByokLmProxyService`, unchanged DI id), `byokResponsesTranslation.ts`, `toolSearchDeferral.ts`. Joins kept `node/byokLmBridgeRegistry.ts` + `common/agentHostByokLm.ts` (do not move those).
- Consumes: Task 1's `node/localModels/` only via existing shared types.

- [x] **Step 1:** `git mv` the three files into `node/byokLm/` (same depth — no relative-path rewrites inside them beyond `./copilot/` → `../copilot/` where they imported provider files).
- [x] **Step 2:** Update all importers (production + test). `pnpm run compile-client` → 0.
- [x] **Step 3:** `./scripts/test.sh --grep "byokLm|ByokLm|byokResponses|toolSearchDeferral|ToolSearchDeferral"` → all pass; oxlint changed files.
- [x] **Step 4:** Commit `copilot-removal(B): extract BYOK LM proxy and tool-search deferral to node/byokLm`.

### Task 3: Re-parent kept infra to `node/shared/`

**Files:**
- Move+rename: `node/copilot/copilotGitProject.ts` → `node/shared/gitProject.ts`; `copilotPluginConverters.ts` → `node/shared/pluginConverters.ts`; `pendingEditContentStore.ts` → `node/shared/pendingEditContentStore.ts`; `copilotBuiltinSkills.ts` → `node/shared/builtinSkills.ts`
- Modify importers: `node/claude/claudeAgent.ts`, `node/agentHostAutomationCustomizations.ts`, `node/agentHostBootstrap.ts`, `node/agentHostContributions.ts`, `node/protocolServerHandler.ts`, `node/copilot/*` internal importers; tests `test/node/{copilotGitProject,copilotPluginConverters,copilotBuiltinSkills,protocolServerHandler,copilotAgent,copilotAgentSession,copilotSessionLauncher,copilotSdkNativeAgents.integrationTest}.test.ts` (rename the first three to `gitProject`/`pluginConverters`/`builtinSkills`.test.ts)

**Interfaces:**
- Produces: `node/shared/gitProject.ts` (`resolveGitProject`, `projectFromRepository`, `projectFromCopilotContext`, `ICopilotSessionContext` — symbol names unchanged in B1), `node/shared/pluginConverters.ts` (`toSdk*` functions; keeps its type-only `@microsoft/copilot-sdk` imports until Task 13), `node/shared/pendingEditContentStore.ts` (`registerPendingEditContentProvider`), `node/shared/builtinSkills.ts` (`buildCopilotBuiltinSkillsContainer`, `copilotHostSkillNames`, `createCopilotSkillProvider`, `getCopilotBuiltinSkillSource`).
- Consumes: none.

- [x] **Step 1:** `git mv` the four files with renames; update every importer (production + test). `pnpm run compile-client` → 0.
- [x] **Step 2:** `./scripts/test.sh --grep "gitProject|GitProject|pluginConverters|PluginConverters|builtinSkills|BuiltinSkills|protocolServerHandler|pendingEdit"` → all pass; oxlint.
- [x] **Step 3:** Commit `copilot-removal(B): re-parent kept copilot-dir infrastructure into node/shared`.

### Task 4: B1 gate (full Stage A gate, zero behavior change)

- [x] **Step 1:** `pnpm run compile-client` → 0; `pnpm run build-fast` → 0.
- [x] **Step 2:** Full unit suite (background, no timeout) → failure set identical to baseline (135 known).
- [x] **Step 3:** Rebuild both bundles; find-gate with Stage A allowlist → empty (nothing deleted yet, so the gate is unchanged from Stage A's final run); `product.json` unchanged.
- [x] **Step 4:** Commit `copilot-removal(B): record B1 gate evidence` (append results to this plan's checkboxes + `.superpowers/sdd/` ledger).

**B1 gate evidence (2026-12-24):** compile-client 0 errors; build-fast 0; full unit run 84903 passing / 622 pending / 135 failing — failure set identical to Stage A baseline (109 MultiEditorTabsControl + 7 SpotlightPresentation + 6 Notification telemetry UI + 4 SpotlightOverlay + 3 FolderLocationStatusBarContribution + 1 each SCM input layout / Part Grid / NotificationsToasts / Modal Editor Group / ChatListWidget "falls back to a full refresh" + htmlAttributeEncodeValue after-all hook; all branch-untouched rAF-throttle suites); desktop bundle `vscode-darwin-arm64-min` 0 (1.57 min), REH `vscode-reh-darwin-arm64-min` 0 (20 s); Stage A-allowlist find-gate empty on both bundles; packaged `product.json` has no `defaultChatAgent`/`copilotVersions`; source `product.json` byte-identical to Stage A HEAD `9509a2a`.

### Task 5: Spike — proxy→bridge adapter shape (throwaway)

**Files:** spike only; final deliverable is a "Spike findings" section appended to this plan.

**Interfaces:**
- Consumes: Task 1 `node/localModels/shim/{requestRouter,servingAccess,routeTable}.ts` — note `requestRouter.ts` already emulates a CAPI-flavored OpenAI HTTP surface (`DEFAULT_CAPI_BASE_URLS`, `normalizeCapiBaseUrl`, `isLocalCapiModelId`) and `servingAccess.ts` exposes `IServingLease`/`IServingSlot`/`ILocalModelLoopbackEndpoint`.

- [x] **Step 1:** Determine whether the bridge's existing loopback CAPI emulation can serve codex's `codexProxyService` directly (codex speaks OpenAI responses; bridge serves chat/completions — measure the gap: `responses`→`chat/completions` request mapping + SSE event re-synthesis incl. function calls). Prototype in `codexProxyService.ts` behind a temporary flag; verify with a fake llama.cpp stub server replaying canned SSE (no real model download).
- [x] **Step 2:** Same measurement for claude: Anthropic `/v1/messages` request → chat/completions, and chat/completions SSE → Anthropic event sequence (`message_start`, `content_block_start/delta/stop`, `message_stop`, `tool_use` blocks).
- [x] **Step 3:** Append "Spike findings" to this plan: chosen adapter shape per proxy (direct loopback reuse vs translation module), module path (e.g. `node/localModels/upstreams/`), and the exact seam each proxy adopts. Revert spike code (`git checkout -- .` / revert commit). No functional commit.

### Task 6: codexProxyService local upstream

**Files:**
- Create: `node/localModels/upstreams/localResponsesUpstream.ts` (path per Spike findings)
- Modify: `node/codex/codexProxyService.ts` (upstream selection: `local` | `byok` | `capi`, default `local` when a bridge model is selected), `node/agentHostServices.ts` (registrations)
- Test: `test/node/localResponsesUpstream.test.ts`, extend `test/node/codexProxyService.test.ts` (create if absent)

**Interfaces:**
- Produces: `ILocalResponsesUpstream.respondToResponses(body, signal) -> { status, headers, body: ReadableStream }` — maps OpenAI-responses request → bridge route-table lookup → serving lease → llama.cpp `/v1/chat/completions` → responses-shaped SSE.
- Consumes: Task 1 route table/serving access; codex proxy's existing token/nonce plumbing unchanged.

- [ ] **Step 1:** Write failing tests: (a) responses request with model = a route-table entry produces a completed SSE stream with `response.output` items; (b) function-call round trip survives translation; (c) unknown model id → 4xx, no serving lease acquired.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement per Spike findings; wire into `codexProxyService` behind upstream selection (CAPI branch untouched until B3).
- [ ] **Step 4:** Run → PASS; `pnpm run compile-client` → 0; oxlint.
- [ ] **Step 5:** Commit `copilot-removal(B): serve codex proxy traffic from the local model bridge`.

### Task 7: claudeProxyService local upstream

**Files:**
- Create: `node/localModels/upstreams/localMessagesUpstream.ts`
- Modify: `node/claude/claudeProxyService.ts` (upstream selection mirroring Task 6; `ClaudeTransport` gains `{ kind: 'local' }` or the proxy's existing `proxy` transport re-points), `node/agentHostServices.ts`
- Test: `test/node/localMessagesUpstream.test.ts`, extend claude proxy tests

**Interfaces:**
- Produces: `ILocalMessagesUpstream.respondToMessages(body, signal) -> Response` — Anthropic `/v1/messages` → chat/completions on the bridge; synthesizes the Anthropic SSE event sequence (Review Focus 3).
- Consumes: Task 1 serving stack; Task 6's shared translation helpers if the spike factored any.

- [ ] **Step 1:** Write failing tests with canned chat/completions SSE fixtures: (a) text turn → valid Anthropic event sequence ending `message_stop`; (b) tool_use block emitted for a function call; (c) mid-stream error → Anthropic `error` event, no hang.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement; wire into `claudeProxyService`. The `native` transport stays compiling until Task 15's sibling (claude native drops in Task 16 audit — do NOT delete yet).
- [ ] **Step 4:** Run → PASS; compile 0; oxlint.
- [ ] **Step 5:** Commit `copilot-removal(B): serve claude proxy traffic from the local model bridge`.

### Task 8: BYOK upstream for both proxies

**Files:**
- Create: `node/byokLm/upstreams/byokUpstreams.ts`
- Modify: `node/codex/codexProxyService.ts`, `node/claude/claudeProxyService.ts` (upstream `byok` branch), `node/agentHostServices.ts`
- Test: `test/node/byokUpstreams.test.ts` (fake `IByokLmBridgeRegistry`)

**Interfaces:**
- Produces: BYOK branches forwarding responses/messages wire to the renderer LM API through `IByokLmBridgeRegistry` connections (reuse `byokResponsesTranslation.ts` where it already maps responses↔LM-API shapes).
- Consumes: Task 2 `node/byokLm/`; kept `common/agentHostByokLm.ts` ids (`getByokLmAgentModelId`, `getByokLmSelectionModelId`).

- [ ] **Step 1:** Failing tests: responses + messages requests routed to a fake bridge model produce translated upstream calls and translated streamed replies; model absent from BYOK snapshot → 4xx.
- [ ] **Step 2:** FAIL → implement → PASS; compile 0; oxlint.
- [ ] **Step 3:** Commit `copilot-removal(B): route proxy traffic to BYOK models via the LM API bridge`.

### Task 9: Unified model catalog + selection-id round trip

**Files:**
- Modify: `node/localModels/shim/routeTable.ts` (re-key serving identity from Copilot `capiId` to the unified selection id), `node/copilot/copilotModelSources.ts` (kept temporarily; catalog assembly moves out), create `node/localModels/modelCatalog.ts` (union of `ILocalModelStatusV1.families` + BYOK snapshot), `node/claude/claudeAgent.ts` + `node/codex/codexAgent.ts`/`codexLaunchConfig.ts` (harness projections), sessions picker contributions under `src/vs/sessions/` and `contrib/chat/browser/agentSessions/agentHost/agentHostLanguageModelProvider.ts`
- Test: `test/node/modelCatalog.test.ts`, `test/node/selectionRoundTrip.test.ts`

**Interfaces:**
- Produces: `node/localModels/modelCatalog.ts`: `getAvailableModelCatalog(): IObservable<IModelCatalogEntry[]>` where `IModelCatalogEntry = { selectionId: string; label: string; source: 'local' | 'byok'; limits }`. Harness projection: each agent maps `selectionId` → harness-valid model id (codex: `model=` + `model_providers.vscode-proxy.base_url`; claude: SDK-accepted id); proxies resolve request model id → entry via route table (Review Focus 2).
- Consumes: Tasks 1, 2, 6, 7, 8.

- [ ] **Step 1:** Failing round-trip test: pick entry → session config carries `selectionId` → harness launch config model id → proxy route-table lookup hits the same entry (both sources).
- [ ] **Step 2:** FAIL → implement catalog + re-key + projections → PASS; compile 0; oxlint.
- [ ] **Step 3:** Commit `copilot-removal(B): unified local+BYOK model catalog and selection-id round trip`.

### Task 10: Utility default flip, UI ungating, B2 gate

**Files:**
- Modify: `node/agentHostUtilityModelService.ts` (BYOK/`modelSource` become the default routes; Copilot route demoted to dead-but-compiling), `contrib/chat/browser/agentSessions/agentHost/localModel.contribution.ts` + `localModelSetupFlow.ts` + `localModelReadyNotification.ts` + `localModelErrorActions.ts` (appear for claude/codex sessions, not just copilot-gated), delete `agentHostSignedOutModelsNotification.ts` + registration
- Test: extend `test/node/agentHostUtilityModelService.test.ts` (or nearest existing suite)

- [x] **Step 1:** Failing test: with no Copilot account and a BYOK model present, utility chat completion routes `byok`/`modelSource`, never `copilot`. (RED confirmed: both new utility tests failed with the Copilot-route rejection.)
- [x] **Step 2:** FAIL → implement flip + ungating → PASS; deleted `agentHostSignedOutModelsNotification.ts` + registration; compile 0. Utility scope stays BYOK/`modelSource`; schema default `'copilot'`→`'mainAgent'` + code fallback `?? 'mainAgent'`; `_resolveByokDefaultRoute()` returns the first renderer-served BYOK model; Copilot route kept as dead-but-compiling last resort (dies in Task 11). Workbench mirror `chat.byokUtilityModelDefault` default flipped to `MainAgent`. UI ungating via shared gate `LOCAL_MODEL_SESSION_TYPES` + `isLocalModelSessionType()` in `localModelSetupFlow.ts`; ready-offer Auto/Fusion branches stay copilot-only via `supportsAuto`; LOAD command resolves row by `metadata.vendor === sessionType`.
- [x] **Step 3:** B2 full gate (re-run after the Step-4 fixes below): compile-client 0; build-fast 0; full unit suite vs baseline (see B2 gate evidence below); oxlint 0; desktop + REH bundles 0 with Stage A-allowlist find-gate empty on both; packaged `product.json` has no `defaultChatAgent`/`copilotVersions`.
- [x] **Step 4:** Boot smoke PASS (2026-12-25, `run.cjs`): packaged app + BYOK stub extension (`capabilities.agentsWindow.supported`) in user-data dir; Codex session type; composer model `byok-stub/canned-local`; `createSession` + first turn completed with the stub's canned text `BOOT_SMOKE_LOCAL_OK` visible; `stubServedRequest=true` (stub events activate→registered→listModels→response→responseDone); AHP transport log shows `chat/turnStarted`; OS-level non-loopback connection snapshots empty for the app tree and other processes (the 4 external-hostname log hits are `protectedResources`/authenticate metadata lines in the AHP transport log, not egress). Evidence: `.superpowers/sdd/2026-12-24-copilot-removal-stage-b/boot-smoke/evidence.json`.
- [x] **Step 5:** Commit `copilot-removal(B): default to local/BYOK models in utility and UI; B2 gate evidence`.

**Task 10 boot-smoke findings (hidden Copilot-era dependencies, all fixed TDD):**
1. `chatIsEnabled` (`ChatContextKeys.enabled`) was set only by the Copilot extension's default agent implementation → `AgentHostContribution._handleRootStateChange` now claims the gate in the sessions window once an agent is surfaced.
2. `IAgentHostManagedSettingsService.resolve()` rejected with `Managed policy source is unavailable` because only the Copilot harness ever called `setSource`, permanently blocking claude/codex `createSession`. Ruling: no registered source = unmanaged host → permissive default policy; a registered source that rejects still fails closed (pinned test preserved).
3. `chatServiceImpl.sendRequest` rejected with `No default agent available` — the default chat agent was only ever registered by the Copilot extension. For server-managed agent-host sessions the activated session-type agent named by `agentIdSilent` (registered by `AgentHostSessionHandler`) now stands in as default; plain sessions still reject. 4 `requeue after rejected resend` tests updated to remove *all* agents to keep forcing rejection.
4. BYOK Responses translation rejected codex's `namespace` tool entries (`Unsupported tools[4] type 'namespace'`); `toBridgeTool` now drops them, matching the local chat-completions translation, which already skips non-function tools.

**B2 gate evidence (2026-12-25):** full unit run 84961 passing / 622 pending / 136 failing vs Stage A baseline 84903/622/135 (+58 passing = tests added in Stage B). Failure composition identical to baseline (109 MultiEditorTabsControl + 7 SpotlightPresentation + 6 Notification telemetry UI + 4 SpotlightOverlay + 4 FolderLocationStatusBarContribution + 1 each SCM input layout / Part Grid / NotificationsToasts + htmlAttributeEncodeValue after-all hook), except: baseline's Modal Editor Group and ChatListWidget "falls back to a full refresh" passed this run, and the single delta is the stall test below. Known flake ruling: `Request Service - Electron redirects › aborts the Chromium request when cancelled while reading the body` flaked 3/5 at B1 `802b487` and passes with `--timeout 20000`; ruled a pre-existing timing flake, not a Stage B regression. Run log: `.superpowers/sdd/2026-12-24-copilot-removal-stage-b/b2-unit-run2.log`.

### Task 11: Sever remaining CAPI consumers in kept code

**Files:**
- Modify: `node/claude/claudeAgent.ts`, `node/claude/claudeAgentSession.ts`, `node/agentService.ts`, `node/agentHostUtilityModelService.ts` — remove every `ICopilotApiService` usage (audit each: rewire to local/BYOK upstream, or delete the feature if Copilot-only); delete the `kind: 'copilot'` utility route (`_captureCopilotRoute` + fallbacks)
- Test: update affected suites

- [ ] **Step 1:** `git grep -n "ICopilotApiService\|copilotApiService" -- src | grep -v node/copilot` — enumerate every kept usage; decide rewire-vs-delete per site and record the list in the commit message. Exception: the CAPI branches inside `claudeProxyService.ts`/`codexProxyService.ts` stay compiling here (they die in Task 12 when the service file goes).
- [ ] **Step 2:** Implement; utility service loses the copilot route branch (route kinds now `byok` | `modelSource` only).
- [ ] **Step 3:** `./scripts/test.sh --grep "utilityModel|UtilityModel|claudeAgent|ClaudeAgent|agentService"` → pass; compile 0; commit `copilot-removal(B): remove all ICopilotApiService usage from kept code`.

### Task 12: Delete the Copilot provider tree

**Files:**
- Delete: `src/vs/platform/agentHost/node/copilot/` (all remainder incl. `copilotAgent.ts`, `copilotAccountService.ts`, `copilotRequestHandler.ts`, `extensionHost/`, `prompts/`, `customizations/`), `node/shared/copilotApiService.ts` (now orphaned — verify with grep first), `common/meta/copilotd/`, ~70 `test/node/copilot*` files + `test/node/localModelBridge/` (handler test) + `test/node/agentHostPromptRegistry.test.ts` + `test/node/e2e/providers/copilot*` if present
- Modify: `node/agentHostServerMain.ts` (drop `CopilotAgent` registration), `node/agentHostServices.ts` (drop copilot/copilotApi/copilotd registrations), `package.json` (`agent-host:generate-copilot-meta`/`check-copilot-meta` scripts), `src/vs/platform/agentHost/node/agentHostToolTelemetryId.ts` (drop the 5 copilot tool imports + entries), `node/agentHostGitHubEndpointService`/`agentModelAutoTiersMeta` CAPI usages (rewire or delete), `node/claude/claudeProxyService.ts` + `node/codex/codexProxyService.ts` (delete the now-dead `capi` upstream branch and `ICopilotApiService` injection — local/byok remain)

- [ ] **Step 1:** `git rm -r` the deletions; strip registrations/imports listed above.
- [ ] **Step 2:** `pnpm run compile-client` → 0 (fix fallout; deleted-feature tests go with their subjects).
- [ ] **Step 3:** Policy check: if any deleted file registered a policy, remove matching entries from `policyData.jsonc` + `agentHostPolicySupport.ts` in lockstep; `./scripts/test.sh --grep "agentHostPolicySupport|AgentHostPolicyReadiness"` → pass.
- [ ] **Step 4:** Commit `copilot-removal(B): delete the agent-host Copilot provider tree`.

### Task 13: Remove SDK + copilot-api packages and build machinery

**Files:**
- Modify: `package.json`, `remote/package.json` (drop `@microsoft/copilot-sdk`, platform binary deps, `@vscode/copilot-api`), delete `src/typings/copilot-api.d.ts`
- Replace type-only SDK imports: `node/localModels/localModelProvider.ts`, `node/localModels/shim/shimLocalModelProvider.ts`, `node/localModels/shim/requestRouter.ts`, `node/shared/pluginConverters.ts`, `node/shared/builtinSkills.ts` (define local types in `node/localModels/sdkTypes.ts` / per-module)
- Delete: `build/lib/copilot.ts` + its test, `scripts/apply-sdk-canary-override.ts` + test; Modify: `build/gulpfile.vscode.ts` + `build/gulpfile.reh.ts` (SDK/runtime staging), `build/next/index.ts` (lines ~115–116 extensionHost entries + any SDK/runtime bootstrap), `build/.moduleignore` (`@github/copilot*` strip entries), other build ignore files' copilot entries (grep)

- [ ] **Step 1:** Replace the type-only imports first; `pnpm run compile-client` → 0 with SDK still installed (proves the types are truly local).
- [ ] **Step 2:** Remove packages + typings + build machinery; `pnpm install` (lockfile update); `pnpm run compile-client` → 0; `pnpm -C build test` → green (known env fails: `resources.test.ts` symlink, `mobileWebPublication`).
- [ ] **Step 3:** Commit `copilot-removal(B): remove copilot SDK and copilot-api packages and build machinery`.

### Task 14: Delete cloud sessions providers

**Files:**
- Delete: `src/vs/sessions/contrib/providers/copilotChatSessions/`, `src/vs/sessions/contrib/providers/remoteAgentHost/`, `src/vs/workbench/contrib/sessions/providers/remoteAgentHost/`, `src/vs/platform/agentHost/common/cloudSandboxAgentHost.ts`, `remoteAgentHostService` files if orphaned (grep), related tests
- Modify: sessions contribution registries, `agentHostSignedOut*`/sign-in affordances referencing cloud hosts

- [ ] **Step 1:** `git rm -r` + registry cleanup; compile 0.
- [ ] **Step 2:** `./scripts/test.sh --grep "sessions|Sessions"` → pass vs baseline; commit `copilot-removal(B): delete copilotChatSessions and cloud-sandbox sessions providers`.

### Task 15: Remove the codex native cloud provider path

**Files:**
- Delete: `node/codex/codexProviderConfiguration.ts`, `codexAccountState.ts`, `codexAccountTelemetry.ts`, `codexProfileImage.ts` (if account-bound), ChatGPT parts of `codexSavedThreadReader.ts`
- Modify: `codexAgent.ts`, `codexLaunchConfig.ts` (drop `requires_openai_auth` provider switching, ChatGPT conversation handling, provider-switch telemetry), sign-in UX surfaces they fed
- Test: update `test/node/codex*` suites

- [ ] **Step 1:** Map the subsystem: `git grep -n "requires_openai_auth\|ChatGPT\|providerSwitch" -- src/vs/platform/agentHost/node/codex src/vs/sessions src/vs/workbench`; delete/strip per map.
- [ ] **Step 2:** `./scripts/test.sh --grep "codex|Codex"` → pass; compile 0; commit `copilot-removal(B): drop the codex native OpenAI/ChatGPT provider path`.

### Task 16: Audits — contribs, policies, product, runtime reachability

**Files:**
- Modify per findings: `contrib/agentsVoice` (Copilot voice service dep — keep with graceful degradation or strip the Copilot path), `contrib/aiToolUsage`, `contrib/remoteCodingAgents`, `terminal-suggest`/`git`/`merge-conflict`/`onboarding` Copilot strings, `product.json` (`agentsTelemetryAppName`, `voiceWsUrl`, optional `sessionsWindowAllowedExtensions` seeding with known LM providers), policy catalog if registrations changed

- [ ] **Step 1:** Run the runtime-reachability pass (Stage A lesson): `git grep -in "copilot" -- src/vs/workbench src/vs/sessions src/vs/platform/configuration build/lib/policies | grep -vi test` — for each hit, trace to a runtime path; delete or neutralize user-visible ones (command titles, settings, notifications, policy entries). Record the disposition list in the commit message.
- [ ] **Step 2:** Voice/aiToolUsage/remoteCodingAgents audits per findings.
- [ ] **Step 3:** Policy equality: `./scripts/test.sh --grep "agentHostPolicySupport|AgentHostPolicyReadiness"` → pass (Review Focus 5).
- [ ] **Step 4:** `pnpm run compile-client` → 0; commit `copilot-removal(B): audit and strip residual Copilot surfaces`.

### Task 17: Final gate + documentation

- [ ] **Step 1:** Full Stage A gate: compile-client, build-fast, full unit suite vs baseline, oxlint.
- [ ] **Step 2:** Rebuild both bundles; **empty-allowlist** find-gate: `find ../VSCode-darwin-arm64 ../VSCode-reh-darwin-arm64 -ipath '*copilot*'` → empty; `product.json` has no copilot keys.
- [ ] **Step 3:** Boot smoke (repeat Task 10 Step 4 on the final bundles): agent session completes a turn on local/BYOK with zero egress; no uncaught errors in logs.
- [ ] **Step 4:** Update `.agents/map/` pages (agent host pages: "Stage B removed" notes; retire Stage B residue lists in both design docs — mark the Stage A design's residue section as resolved).
- [ ] **Step 5:** Commit `copilot-removal(B): final gate evidence, map updates, residue retirement`.

---

## Spike findings

Measured 2026-12-24 (Task 5) by prototyping both upstream branches behind an env flag inside the real `CodexProxyService` / `ClaudeProxyService` and driving them end-to-end with a fake llama.cpp stub server replaying canned chat/completions SSE (text deltas + a split function-call). Both spike tests passed (event-sequence equality + forwarded-body assertions) before the spike code was reverted per plan.

**Decision: translation module, not direct loopback reuse.** The bridge shim (`node/localModels/shim/requestRouter.ts`) serves only `POST /v1/chat/completions` (+ CAPI-flavored `/auto`); codex speaks `POST /v1/responses` and claude speaks `POST /v1/messages`, both with their own SSE event vocabularies. Pointing the CLIs' `base_url` at the bridge is rejected: it would bypass proxy auth (`Bearer <nonce>[.<sessionId>]`), in-flight abort handling, and history rewriting. Each proxy gains a thin local branch that resolves the serving target through the route table (single lookup helper per pre-flight ruling) and pipes the bridge's chat/completions SSE through a pure translation module.

**Module path:** `node/localModels/upstreams/chatCompletionsTranslation.ts` (pure functions, no DI): `responsesToChatCompletions(body)` + `streamChatCompletionsToResponses(upstream, write)` and `anthropicToChatCompletions(body)` + `streamChatCompletionsToAnthropic(upstream, write)`. Uses `SSEParser` from `vs/base/common/sseParser.js` (not `loopbackProxyServer`).

**Codex seam (`codexProxyService.ts` `_handleResponses`):** branch immediately before the `_copilotApiService.responses(...)` dispatch (after reviewer-model remap + dump), keyed on the route-table lookup for the request's model id. Verified request mapping: `instructions`→system message; `input[]`: `message` (input_text/output_text parts joined), `function_call`→assistant `tool_calls`, `function_call_output`→`role: tool` keyed by `call_id`, `reasoning` items dropped; `tools[]` function fields flattened in Responses vs nested under `function` in chat/completions; `max_output_tokens`→`max_tokens`; `reasoning.effort`→`reasoning_effort`. Verified SSE re-synthesis order: `response.created` → `response.in_progress` → `output_item.added`+`content_part.added` → `output_text.delta`* → text close (`output_text.done`, `content_part.done`, `output_item.done`) → per tool call `output_item.added` + `function_call_arguments.delta`* + `function_call_arguments.done` + `output_item.done` → `response.completed`. Split argument fragments reassemble byte-exact. Auth is plain `Bearer <nonce>` — the local branch must not require a session id.

**Claude seam (`claudeProxyService.ts`):** two places. (1) `_handleMessages` must skip the `tryParseClaudeModelId` 404 for local selection ids (measured: unknown ids 404 before dispatch); (2) both `_streamMessages` and `_sendNonStreamingMessage` need the local branch (or force `stream: true` upstream and accumulate). Verified request mapping: `system` string→system message — **production gap: the SDK sends `system` as a content-block array; the final adapter must handle both forms**; `messages[].content[]`: `text`, assistant `tool_use`→`tool_calls` (`input` JSON-stringified), user `tool_result`→`role: tool` keyed by `tool_use_id`; `tools[].input_schema`→`function.parameters`; `max_tokens`→`max_tokens`. Verified SSE sequence: `message_start` → per text block `content_block_start`/`content_block_delta(text_delta)`/`content_block_stop` → `tool_use` block with `input_json_delta` fragments → `message_delta` (`stop_reason: tool_use|end_turn`) → `message_stop`.

**Accepted gaps (both):** encrypted `reasoning`/`thinking` items dropped (llama.cpp has no encrypted reasoning); `previous_response_id` ignored (codex resends full history, stateless is safe); usage/cost accounting reports zero (local inference is free — credit reporting stays 0); `input_file`/document parts and non-`function` tool types dropped; `cache_control` ignored.

**Test harness note (for Tasks 6/7):** both proxies construct cheaply in tests — `new CodexProxyService(() => 0, new NullLogService(), fakeApi)` / `new ClaudeProxyService(new NullLogService(), fakeApi)` with a fake `ICopilotApiService` whose cloud methods throw; a `http.createServer` stub on port 0 replaying canned SSE suffices.
