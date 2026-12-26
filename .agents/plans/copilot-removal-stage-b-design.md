# Design: Stage B — Decouple the Agent Host, Local-Only Models

Date: 2026-12-24 · Status: **landed 2026-12-26** on `copilot-removal-stage-b` (final gate: compile-client + build-fast green, empty-allowlist `*copilot*` find-gate empty in both bundles, boot smoke completes a Codex turn on a BYOK model with zero non-loopback egress) · Owner: rework program (see `.agents/README.md`)
Predecessor: `.agents/plans/copilot-removal-design.md` (Stage A, landed on `copilot-removal-stage-a`)

## Intent and why

Stage A removed the Copilot product surface but left the agent host running claude and codex agents — whose model traffic still rides the Copilot cloud API (CAPI) through VS Code-hosted loopback proxies. Stage B turns the product into what the user is building: **a local-first agent product** — claude/codex agent sessions keep working, but every model call is served on the machine, either by the built-in local-model bridge (GGUF downloads + llama.cpp) or by BYOK models the user installs as extensions (Ollama, LM Studio, etc.) through the workbench Language Model API. No Copilot account, token, or endpoint remains anywhere.

## Key architecture findings (recon 2026-12-24, post-A tree)

These shape everything below; they were verified on the `copilot-removal-stage-a` branch:

1. **claude and codex do not talk to their own clouds by default.** Both route model traffic through loopback proxies whose upstream is Copilot CAPI:
   - `agentHost/node/claude/claudeProxyService.ts` — default `proxy` transport: Claude SDK subprocess → loopback → CAPI `/v1/messages`, GitHub Copilot token. A `native` transport (user's own `ANTHROPIC_API_KEY`) exists; **the user decided it drops** (cloud path).
   - `agentHost/node/codex/codexProxyService.ts` — forwards the OpenAI-responses wire to CAPI via `ICopilotApiService.responses` (`@vscode/copilot-api`) with a rotating Copilot token. `codexLaunchConfig.ts` already injects `model_providers.*.base_url="<proxy>/v1"`.
2. **The local-model bridge is complete but Copilot-locked.** `agentHost/node/copilot/localModelBridge/` (22 files) implements the full local stack: model catalog (Azure ML + public registries), GGUF downloader, GPU-memory probe + admission/fit classes, llama.cpp runtime resolution + server supervisor, route table/router env, turn ledger. It is reached **only** through the SDK's `CopilotRequestHandler` (`shim/copilotRequestHandler.ts`, a runtime-value import of `@microsoft/copilot-sdk`) for the (unregistered) Copilot provider.
3. **A second local-capable path exists:** the BYOK LM proxy (`node/copilot/byokLmProxyService.ts` + kept `node/byokLmBridgeRegistry.ts` + `common/agentHostByokLm.ts`) proxies inference to the renderer LM API — whatever models the user's extensions provide. Today its consumers are the Copilot provider (catalog + inference) only.
4. **Deletion-first would break the app:** claude/codex depend on CAPI today, so the local path must be built and switched over *before* the Copilot tree is deleted. Sequencing is forced.
5. **Entanglement numbers (post-A):** `node/copilot/` = 147 ts files; ~10 kept-root production importers (`agentHostServices`, `protocolServerHandler`, `agentHostToolTelemetryId`, `agentHostUtilityModelService`, `agentHostContributions`, `agentHostAutomationCustomizations`, `claude/claudeAgent` (via `copilotGitProject`), `agentHostBootstrap`/`agentHostServerMain`, `server-main` cert CLI path, `agentHostGitHubTelemetryRouter`). Workbench local-model UI already lives in provider-neutral space: `contrib/chat/browser/agentSessions/agentHost/localModel*.{ts}` (9 files) + `agentHostByokLmHandler.ts` + `agentHostLocalModelSupport.ts`.
6. **Sessions providers:** exactly three — `agentHost` (stays), `copilotChatSessions` (Copilot cloud sessions — delete), `remoteAgentHost` (cloud-sandbox agent host — delete; user's product is local-only).

## User decisions (recorded, not to be reopened by the builder)

- claude/codex agent sessions **must keep working** after Stage B.
- Model sources after B: **built-in local bridge + BYOK via the renderer LM API** — nothing else. The claude `native` (own-key) transport drops.
- "Runs locally" = **inference never leaves the machine**; model-weight downloads from the bridge's registries are acceptable (download ≠ inference).
- `remoteAgentHost` (cloud sandbox) and `copilotChatSessions` providers are deleted.
- Approach 1 (extract → rewire → remove) chosen over rewire-in-place and one-shot.
- **Derived (from "only local models / runs locally", flagged for veto):** Codex's **native OpenAI / ChatGPT-subscription provider path drops too** — it is cloud inference that the `*copilot*` find-gate would never catch (`model_providers.*.requires_openai_auth`, ChatGPT-conversation switching in `codexProviderConfiguration.ts`, `codexAccountState`/`codexAccountTelemetry`, saved-thread/ChatGPT import surfaces). Same category as the dropped claude `native` transport.

## Builder-check resolutions (2026-12-24, verified on the post-A tree)

The builder check raised five planning questions; each is resolved here so the planner does not have to guess:

1. **Codex native path** — drops; see derived decision above. B3 workstream: strip the provider-switching subsystem (`codexProviderConfiguration.ts`, `codexAccountState.ts`, `codexAccountTelemetry.ts`, `codexProfileImage.ts`, `codexSavedThreadReader.ts` ChatGPT parts, provider-switch branches in `codexAgent.ts`/`codexLaunchConfig.ts`) and any sign-in UX it feeds. The zero-egress boot-smoke asserts against this too.
2. **Non-chat model consumers (utility model / auto-titles / PR handler)** — no new feature needed: `agentHostUtilityModelService.ts` already routes three ways (`kind: 'byok'`, `kind: 'modelSource'` (forward to the session's main agent model via the bridge), `kind: 'copilot'` (githubToken)). B3 deletes the `copilot` route branch (`_captureCopilotRoute` + fallbacks, ~62 Copilot references) leaving BYOK/modelSource; consumers (`agentHostSessionTitleController`, `agentHostPullRequestOperationHandler`) keep working. B2 makes BYOK/modelSource the default rather than a fallback.
3. **Selection round-trip contract** — the **proxy owns model-id → serving-target resolution**. The picker writes one provider-neutral selection id into the session config; each harness adapter projects it to a harness-valid model id (codex: `model=` + `model_provider=vscode-proxy`; claude: an id its SDK accepts); the loopback proxy resolves the incoming request's model id via the bridge route table — B2 re-keys the route table from Copilot `capiId` to the unified selection id. Harnesses keep their own catalog *projections*; they never learn what actually serves.
4. **BYOK reachability in the sessions window** — confirmed reachable: `product.json` has **no** `sessionsWindowAllowedExtensions` key and the check in `extensionManifestPropertiesService.canExecuteOnSessionsWindow` treats it as an *additive* allowlist (`has(...) → true`); the real gate is the extension's own `capabilities.agentsWindow.supported` manifest declaration (plus an LLM contribution-point notion already built in). B3 optionally seeds the product key with known LM providers; the BYOK-stub boot-smoke extension declares `agentsWindow.supported`.
5. **B1 purity** — holds, better than the first draft claimed: the serving primitives (`routeTable.ts`, `servingAccess.ts`/`Impl`, `turnLedger.ts`, `requestRouter.ts`, `serverSupervisor.ts`, `store.ts`, `downloader.ts`, `gpuMemoryProbe.ts`, `llamaCppRuntime.ts`, …) are **already standalone files** in `localModelBridge/shim/`; only `copilotRequestHandler.ts` has a runtime SDK import and it stays whole in `node/copilot/` until B3. B1 moves files verbatim (no extraction surgery); B2's adapters import the standalone primitives directly; B3 replaces the **three type-only** SDK imports (`localModelProvider.ts`, `shimLocalModelProvider.ts`, `requestRouter.ts`) with local type definitions when the package goes.

## Goals

- Agent-window (sessions) claude/codex sessions work end-to-end with models served by the local bridge or BYOK LM API; no login, no token, no network call for inference.
- `@microsoft/copilot-sdk`, `@vscode/copilot-api`, `src/typings/copilot-api.d.ts`, `build/lib/copilot.ts`, the copilotd metadata generation, and `node/copilot/` are gone; packaged bundles contain **zero** paths matching `*copilot*` except the Stage-B-exit allowlist (below).
- Every sub-stage (B1, B2, B3) ends with the full Stage A verification gate green (see Verification).

## Non-goals

- Removing the provider-neutral Chat/Agents UI, `contrib/chat`, `src/vs/sessions` shell, `agentPlugins`, `customizationMarketplace`, `artifactIntegrations`, `localTranscription` (voice/dictation is audited in B3 only where it hard-depends on Copilot services).
- Removing `extensions/github-authentication` or `src/vs/platform/github` (shared with the GitHub PR extension; the agent host simply stops requiring a GitHub sign-in).
- Rebranding, or renaming the enterprise policy names `CopilotOtel*`/`CopilotSessionSync` (owned by kept `agentHostStarter.config.contribution.ts`; renaming breaks the managed-settings contract — out of scope).
- Improving the local-model feature beyond what's needed to serve claude/codex (no new serving capabilities).

## Anti-goals

- Shipping any Copilot endpoint, token flow, or SDK binary in the final product.
- A stage boundary where the app doesn't build or claude/codex sessions can't start.
- Rewriting the bridge's serving internals (it works; it is being re-parented, not rebuilt).

## Constraints

- Green-per-stage + rebase-friendly whole-directory deletions wherever possible (Stage A conventions: commits prefixed `copilot-removal(B):`, plan in `.agents/plans/`, pnpm only, tabs, `.agents/map/` updated at the end).
- Validation per Stage A's gate, **plus the runtime-reachability pass** (Stage A review lesson): grep kept user-visible strings/commands/settings/policies for Copilot and trace each to a runtime path — compile-clean is not enough.
- `pnpm run export-policy-data` needs GitHub auth → policy catalog edits stay manual + test-verified (`agentHostPolicySupport.test.ts` asserts catalog↔support equality).

## Approach (chosen: 1)

1. **Extract → rewire → remove (three green sub-stages)** — chosen. Isolates the one genuine unknown (protocol adapters) in B2 and makes B3 bulk deletion. Trades: three reviewable stages instead of one.
2. *Rewire in place, carve out later* — rejected: core model infrastructure would keep a `copilot/` path and the final deletion becomes surgical carving around kept code (the exact Stage-A entanglement).
3. *One-shot* — rejected: unreviewable, violates green-per-stage.

## B1 — Extract (pure move, zero behavior change)

Move out of `node/copilot/` into provider-neutral modules; claude/codex still ride CAPI; every gate green with no functional diff:

- `node/copilot/localModelBridge/` → `node/localModels/` (bridge, shim minus the SDK-coupled `copilotRequestHandler.ts` — see below), plus its tests `test/node/localModelBridge/` → `test/node/localModels/`.
- `node/copilot/byokLmProxyService.ts` → `node/byokLm/` (joins the kept `byokLmBridgeRegistry.ts` / `common/agentHostByokLm.ts`).
- `copilotRequestHandler.ts` (the SDK `CopilotRequestHandler` subclass) stays behind in `node/copilot/` **whole** — it is the Copilot provider's plumbing and the only runtime-SDK importer in the bridge. No extraction surgery: the reusable serving primitives it uses (`routeTable`, `servingAccess`, `turnLedger`, `requestRouter`, `serverSupervisor`, …) are already standalone files that move with the bridge, and B2's adapters import them directly. The handler's three type-only SDK imports elsewhere in the bridge keep resolving (SDK still installed); B3 replaces them with local types.
- Re-parent the kept infrastructure the importers need: `copilotGitProject`, `copilotBuiltinSkills`/`copilotPluginConverters` (if imported by claude/automation code), `copilotModelSources` (catalog glue), tool-telemetry id mapping, sandbox cert CLI helper — each moves to the module its consumers belong to (`node/git/`, `node/shared/`, etc.) or is inlined; importers' paths update. This is the move-graph the Stage A recon enumerated (142/148 files required by kept code — most are bridge/infra that moves with it).
- `agentHostServices.ts` registrations updated; `build/next` bootstrap entries and `build/lib/copilot.ts` untouched (B3).
- Gate: full Stage A gate (compile, build-fast, unit suite vs. baseline, oxlint, desktop+REH bundles + find-gate with the **Stage A allowlist unchanged** — nothing is deleted yet, only moved).

## B2 — Local path (the feature work; spike first)

**Spike first** (throwaway, on-branch but revertible): prove an upstream adapter for each proxy:
- codex: OpenAI-responses wire → bridge serving (llama.cpp exposes OpenAI-compatible HTTP; the adapter maps `responses` → `chat/completions` streaming + tool calls, reusing the bridge's route table/serving lease code from B1).
- claude: Anthropic `/v1/messages` SSE → bridge serving (translation layer; llama.cpp has no native Anthropic wire — expect the real work here).
- Both must also support the **BYOK upstream**: forward to the renderer LM API via `byokLmBridgeRegistry` connections (the LM API already speaks these models' protocols extension-side).

Then build for real:

- `claudeProxyService` / `codexProxyService` gain upstream selection: `local` (bridge) | `byok` (LM API), replacing the CAPI upstream as the default and only path once B3 lands. Token plumbing (`setToken`, Copilot token rotation) becomes optional/unused.
- Model catalog for the agent-session picker: union of bridge catalog (`ILocalModelStatusV1.families`) + BYOK snapshot (`IByokLmBridgeRegistry.onDidChangeModels`); replaces `copilotAccountModelCatalog`/CAPI catalog as the source feeding `agentHostLanguageModelProvider` and the sessions pickers. Model-id mapping (`getByokLmAgentModelId`, `getLocalModelSelectionId`) unified into one provider-neutral selection id.
- Selection round-trip per the contract in builder-check resolution 3: picker writes the unified selection id into the session config; harness adapters project it to harness-valid ids; the proxies resolve request model ids through the bridge route table, re-keyed from `capiId` to the unified selection id.
- Utility model (auto-titles, PR handler): flip `agentHostUtilityModelService` so BYOK/`modelSource` routes are the default rather than the Copilot-route fallback (route deletion itself is B3).
- Workbench: the existing `localModel*` setup flow/notifications already drive bridge install/serve UX — extend to appear for claude/codex sessions (they were copilot-session-gated); remove sign-in-gated paths (`agentHostSignedOutModelsNotification`).
- Gate: full Stage A gate + a **boot-smoke extension**: start the app, open an agent session with a small local model (or a stubbed BYOK provider), verify a turn completes with zero network egress for inference (loopback only). If a GGUF model download in CI is impractical locally, verify with a BYOK stub extension serving a canned model.

## B3 — Remove (bulk deletions)

With nothing on the kept side using them:

- `src/vs/platform/agentHost/node/copilot/` (remainder incl. `copilotAgent.ts`, `copilotAccountService.ts`, `copilotRequestHandler`, CAPI plumbing) + their tests + `common/meta/copilotd/` generation + `agent-host:generate-copilot-meta`/`check-copilot-meta` scripts.
- `@microsoft/copilot-sdk` + `@microsoft/copilot-sdk-*` platform binaries (root + `remote/package.json`), `@vscode/copilot-api`, `src/typings/copilot-api.d.ts`; replace the three type-only SDK imports in the moved bridge (`localModelProvider.ts`, `shimLocalModelProvider.ts`, `requestRouter.ts`) with local type definitions in the same commit; `agentHostGitHubEndpointService`/`agentModelAutoTiersMeta` CAPI usages rewired or deleted.
- **Codex native provider subsystem** (derived decision): provider-switching + ChatGPT-subscription path — `codexProviderConfiguration.ts`, `codexAccountState.ts`, `codexAccountTelemetry.ts`, `codexProfileImage.ts`, ChatGPT parts of `codexSavedThreadReader.ts`, provider-switch branches in `codexAgent.ts`/`codexLaunchConfig.ts` (`requires_openai_auth`), and the sign-in UX it feeds.
- Delete the `kind: 'copilot'` utility-model route (`_captureCopilotRoute` + fallbacks in `agentHostUtilityModelService.ts`); BYOK/`modelSource` remain.
- Sessions providers `copilotChatSessions/` + `remoteAgentHost/` (+ `workbench/contrib/sessions/providers/remoteAgentHost` cloud-sandbox parts + `common/cloudSandboxAgentHost.ts` + `remoteAgentHostService` if orphaned).
- `build/lib/copilot.ts`, SDK/runtime staging in both gulpfiles, `build/next` bootstrap entries, `copilotRuntimeVersion`-era guards, `apply-sdk-canary-override.ts` + its test, `agent-host:*` SDK canary bits.
- Contrib audits: `agentsVoice` (Copilot voice service dependency — keep if it degrades gracefully without, else strip the Copilot path), `aiToolUsage`, `remoteCodingAgents`, `terminal-suggest`/`git`/`merge-conflict`/`onboarding` Copilot strings (Stage A design list).
- Policy catalog: entries whose registrations disappear (audit; `CopilotOtel*`/`CopilotSessionSync` stay — owned by kept code).
- `product.json`: `agentsTelemetryAppName`, `voiceWsUrl` audited, Copilot-only keys dropped; `sessionsWindowAllowedExtensions` (absent today; additive allowlist, not a gate) optionally seeded with known LM-provider extensions so BYOK works out of the box in the sessions window.
- **Final find-gate allowlist shrinks to empty**: `find <bundle> -ipath '*copilot*'` → empty (the Stage A allowlist entries `copilot-api|copilot-sdk|node/copilot|@github/copilot` all die here; `@github/copilot` npm-tree entries disappear with the SDK).
- `.agents/map/` pages updated ("Stage B removed" notes); design docs' residue lists retired.
- Gate: full Stage A gate + runtime-reachability pass + boot smoke (agent session with local model, no egress) + both bundles with the **empty-allowlist** find-gate.

## What remains after B (documented, intentional)

`extensions/github-authentication`, `src/vs/platform/github`, `CopilotOtel*`/`CopilotSessionSync` policy names (kept-code-owned), marketplace-ID doc references, provider-neutral UI strings mentioning Copilot only where they name external services the user may still install. Rebranding is separate future work.

## Left to the builder

- Exact module names/paths for `node/localModels`/`node/byokLm` and the infra re-parenting map (B1 move-graph is mechanical; re-verify importers at implementation time).
- The responses→chat-completions and Anthropic-wire translation details, including streaming/tool-call parity tests to write in the spike.
- Whether the BYOK upstream reuses `byokLmProxyService`'s request mapping as-is or gets a thin adapter.
- B3 audit outcomes for voice/aiToolUsage/remoteCodingAgents (keep-with-degradation vs strip).
- Commit splitting within each sub-stage (prefix `copilot-removal(B):`).
