# src/vs/sessions — Agents/Sessions App (newer upstream layer)

> The "Agents Window": a full second application living inside the VS Code source tree, sitting as a top-level layer **above** `vs/workbench` (base → platform → editor → workbench → **sessions**). It is a chat-first, provider-neutral shell for running agent sessions (Copilot Chat, local Agent Host, remote Agent Host) with its own workbench topology, parts, layout controllers, and per-target bundle entries. It is spec-driven: 12 authoritative architecture documents live next to the code and each carries a "specification change gate" policy.

This is recent, rapidly evolving **upstream** code (microsoft/vscode main), not a fork addition — check upstream history before assuming any surface is stable. It sits alongside workbench with one-way dependencies: `vs/sessions` may import from `vs/workbench` and lower layers; `vs/workbench` must never import from `vs/sessions` (enforced by the `local/code-import-patterns` ESLint rule).

## Existing docs index

Read these before touching code; this page only indexes them.

| Doc | Covers |
|-----|--------|
| [`src/vs/sessions/README.md`](../../src/vs/sessions/README.md) | Master index of the subsystem and its spec docs; documentation-ownership policy (specs vs tests vs `.github/skills/sessions/SKILL.md` vs `.github/learnings/sessions.md`); structural boundaries. |
| [`src/vs/sessions/LAYERS.md`](../../src/vs/sessions/LAYERS.md) | Enforced import layering: `sessions/~` core → `services/*` → `contrib/*` → `contrib/providers/*` → entry points; the hard rule that non-provider contribs must not import providers; the shared sessions code that lives in `vs/workbench`. |
| [`src/vs/sessions/SESSIONS.md`](../../src/vs/sessions/SESSIONS.md) | Core domain: `ISessionsService` → `ISessionsManagementService` → `ISessionsProvidersService` → `ISessionsProvider` stack, provider contract, model orchestration and lifecycles. |
| [`src/vs/sessions/SESSIONS_LIST.md`](../../src/vs/sessions/SESSIONS_LIST.md) | The sidebar Sessions list: grouped/filterable tree, pins, custom groups, section order, automation-run listing, placement precedence across the two sidebar layouts. |
| [`src/vs/sessions/SESSION_COMPARISONS.md`](../../src/vs/sessions/SESSION_COMPARISONS.md) | Multi-harness "compare models" runs: attempts in isolated worktrees, optional Judge/Synthesizer participants, persistence and group lifecycle. |
| [`src/vs/sessions/LAYOUT.md`](../../src/vs/sessions/LAYOUT.md) | Workbench topology: `DesktopWorkbench` vs `MobileWorkbench`, part ownership, title bar, editor presentation, experimental `sessions.experimental.layoutScope`. |
| [`src/vs/sessions/LAYOUT_CONTROLLER.md`](../../src/vs/sessions/LAYOUT_CONTROLLER.md) | Session/chat-aware layout capture & restoration state machine (`BaseLayoutController`, `DesktopLayoutController`, `MobileLayoutController`). |
| [`src/vs/sessions/DESKTOP.md`](../../src/vs/sessions/DESKTOP.md) | Desktop third-pane scenario/state matrix: tab bar + editor content + docked detail panel, visibility states, single-editor-group restriction. |
| [`src/vs/sessions/MOBILE.md`](../../src/vs/sessions/MOBILE.md) | Phone layout: presentation-adapter contract (`IChatViewFactory`, `INewSessionPresentation`, `ISessionsListPresentation`, …), isolated web composition via the mobile entry. |
| [`src/vs/sessions/AUTOMATIONS.md`](../../src/vs/sessions/AUTOMATIONS.md) | Automations: scheduled/manual agent runs via Agent Host (AHP) or GitHub cloud; ownership table from `IAutomationStore` down to the execution authorities. |
| [`src/vs/sessions/AI_CUSTOMIZATIONS.md`](../../src/vs/sessions/AI_CUSTOMIZATIONS.md) | Discovery/management of agents, skills, instructions, prompts, hooks, MCP servers, plugins; shared code in `vs/workbench/contrib/chat`, Sessions adapters in `contrib/aiCustomizationTreeView` + `contrib/chat`. |
| [`src/vs/sessions/copilot-customizations-spec.md`](../../src/vs/sessions/copilot-customizations-spec.md) | External-runtime snapshot: the 10 Copilot agent customization categories (instructions, skills, etc.) with file patterns and merge rules — reference for the customizations UI. |
| [`src/vs/sessions/SYSTEM_WIDE_KEYBINDING.md`](../../src/vs/sessions/SYSTEM_WIDE_KEYBINDING.md) | Agents Window ownership of system-wide keybindings (Open Agents Window, Agents Launcher, Attach Screenshot) and the default-profile boundary. |

Provider specs live one layer down in workbench: `src/vs/workbench/contrib/sessions/providers/copilotChatSessions/COPILOT_CHAT_SESSIONS_PROVIDER.md`, `.../agentHost/AGENT_HOST_SESSIONS_PROVIDER.md`, `.../remoteAgentHost/REMOTE_AGENT_HOST_SESSIONS_PROVIDER.md`. Development principles and spec routing: `.github/skills/sessions/SKILL.md`; feedback inbox: `.github/learnings/sessions.md`.

## At a glance

| Folder | Contents |
|--------|----------|
| `src/vs/sessions/browser/` | Core shell: own workbench (`workbench.ts` shared mechanics, `desktopWorkbench.ts`, `mobileWorkbench.ts`, `web.factory.ts`, `workbenchFactory.ts`), own parts (`parts/`: sidebar, titlebar, panel, auxiliary bar, editor parts, custom view grid, menus), `widget/openInVSCodeWidget.ts`, `actions/`, `media/`, plus window-level services (sign-in dialog, setup, chat dashboard, layout policy, docked/floating aux-bar controllers, menus). |
| `src/vs/sessions/common/` | Small core contracts: `agentsWindowContextKeys.ts`, `chatLayout.ts`, `sizes.ts`, `welcome.ts`, `remoteWorkspaceHandoff.ts`. |
| `src/vs/sessions/services/` | Sessions-shared services, mostly **registration shims** whose implementations live in `vs/workbench` (per LAYERS.md): `sessions/` (`sessionsServices.registration.ts`, `sessionsCoreServices.registration.ts`, window usage), `customView/`, `mcp/`, `chatBackground/` (media), `activity/`, `title/` (browser + electron-browser), `workspaceFolderLabel/`, `extensionRecommendations/`, `canvas/` (test helper only). |
| `src/vs/sessions/contrib/` | 41 feature contributions incl. `providers/` — see inventory below. |
| `src/vs/sessions/electron-browser/` | Desktop bootstrap: `sessions.main.ts` (own `main()` like workbench's desktop entry), `sessions.ts` (restricted-rule bootstrap), `sessions.html` / `sessions-dev.html`, desktop contribution + titlebar part + actions. |
| `src/vs/sessions/skills/` | 18 built-in product skills shipped with the app, each a `SKILL.md` (see below). |
| `src/vs/sessions/test/` | `browser/`, `common/`, `electron-browser/`, `node/` unit tests + fixtures; `e2e/` (own Node harness: `test.cjs`, `scenarios/`, mock extension `extensions/sessions-e2e-mock`); web test factories (`web.test.ts`, `web.test.factory.ts`, `web.test.terminal.ts`, `sessions.web.test.internal.ts`, `agents.web.mobile.test.internal.ts`). |
| Entry files at `src/vs/sessions/*.main.ts` | Composition roots — see next section. |

## Composition & targets

Two families of bundles exist. The **full** family composes everything; the **mobile/core** family is an explicit allow-list.

| Entry | Target | Notes |
|-------|--------|-------|
| `src/vs/sessions/sessions.core.main.ts` | Mobile core (platform-neutral) | "Mobile's service allow-list": editor/workbench core + shared services; base for the mobile bundle. |
| `src/vs/sessions/sessions.core.web.main.ts` | Mobile core (web bindings) | Imports `sessions.core.main.js`; browser equivalents of electron services. |
| `src/vs/sessions/sessions.common.main.ts` | Desktop + web (shared) | The big composition: workbench contributions, sessions parts/services registrations, most non-provider contribs. |
| `src/vs/sessions/sessions.desktop.main.ts` | Desktop (Electron) | Imports `sessions.common.main.js` + `electron-browser/sessions.main.js`; exports `main`; bundled by `build/gulpfile.vscode.ts` (`vs/sessions/sessions.desktop.main.js`, `sessions.html`). |
| `src/vs/sessions/sessions.web.main.ts` | Web | Imports `sessions.common.main.js` + `browser/web.main.js`; web service bindings + remote-agent-host tunnel/WSL/websocket contributions. |
| `src/vs/sessions/sessions.web.main.internal.ts` | Web embedder API | Mirrors `workbench.web.main.internal.ts`; exports `create()` wired to `createSessionsWorkbench`; this is the entry `build/next/index.ts` serves. |
| `src/vs/sessions/agents.web.mobile.main.ts` | Mobile web | Allow-list entry; imports only `sessions.core.main.js` + `sessions.core.web.main.js` (explicitly must **not** import `sessions.common.main.js`/`sessions.web.main.js`); phone contributions get phone presentations. |
| `src/vs/sessions/agents.web.mobile.main.internal.ts` | Mobile web embedder | `create()` wired to `createMobileSessionsWorkbench`; opt-in isolated package per `build/next/MOBILE.md`. |

Desktop window bootstrap: `src/vs/sessions/electron-browser/sessions.main.ts` + `sessions.ts` (its own, more restrictive import rule per LAYERS.md) load `sessions.desktop.main.js` into `sessions.html`. Local dev serving: `scripts/code-sessions-web.js` (`--mobile`, `--mock`). Build wiring: `build/next/index.ts` (desktop+web entry points), `build/next/mobile.ts`, boundary check `build/next/checkMobileBoundary.ts`, dependency test `build/lib/test/sessionsPresentationDependencies.test.ts`.

Import chains (follow these when tracing why something loads):

```text
Desktop:  sessions.html → electron-browser/sessions.ts → sessions.desktop.main.ts
              → sessions.common.main.ts → (workbench contribs + sessions parts/services/contribs)
Web:      sessions.web.main.internal.ts → sessions.web.main.ts → sessions.common.main.ts
              → browser/web.main.js (SessionsBrowserMain + workbench factory)
Mobile:   agents.web.mobile.main.internal.ts → agents.web.mobile.main.ts
              → sessions.core.web.main.ts → sessions.core.main.ts   (allow-list; never touches common/web main)
```

## contrib inventory

| Dir | Purpose |
|-----|---------|
| `contrib/accountMenu/` | Account menu/sign-in UI in the Agents title bar. |
| `contrib/agentFeedback/` | Agent feedback capture service + contribution (incl. null fallback). |
| `contrib/agentsLauncher/` | Electron-only Agents Launcher quick window (system-wide keybinding target). |
| `contrib/aiCustomizationTreeView/` | AI customizations tree view in the sidebar (adapts shared workbench management editor). |
| `contrib/applyCommitsToParentRepo/` | Apply commits from a worktree session back to its parent repo. |
| `contrib/aquarium/` | Easter egg: fish aquarium over the VS Code logo, feeding streaks. |
| `contrib/automations/` | Automations catalogue/cards UI (definitions, run history, dialogs). |
| `contrib/browserView/` | Browser view tab in the detail/editor pane. |
| `contrib/canvases/` | Canvas sessions: pinned canvases in sidebar, canvas content, desktop contribution. |
| `contrib/changes/` | Changes/diff review UI (branch changes detail panel). |
| `contrib/chat/` | Largest contrib: chat integration — composer/new-session glue, harness & workspace adapters, model picker, background, skills service, voice bridge, desktop variants. |
| `contrib/chatDebug/` | Chat debugging contribution (dev-only surfaces). |
| `contrib/chatWindow/` | Chat-in-its-own-window behavior (close chat closes window, session drop targets). |
| `contrib/codeReview/` | Code review service + contributions over session changes. |
| `contrib/configuration/` | Agents-window configuration contributions (file warns: do not add settings here). |
| `contrib/customViewTest/` | Test-only custom view contribution. |
| `contrib/customizationsPanel/` | Customizations panel UI (browser + common). |
| `contrib/editor/` | Editor part integration incl. browser empty state (browser + electron-browser). |
| `contrib/extensions/` | Extension management surfaces inside the Agents Window. |
| `contrib/fileTreeView/` | Explorer/file tree in the detail pane. |
| `contrib/files/` | Files view container and empty-state handling. |
| `contrib/getStarted/` | Get-started / welcome content. |
| `contrib/github/` | GitHub integration (auth-adjacent, repo features). |
| `contrib/layout/` | Layout controllers (`baseSessionLayoutController.ts`, `desktopLayoutController.ts`, `mobileSessionLayoutController.ts` + their code-adjacent `.md` specs) and `sessions.layout.contribution.ts` / `sessions.mobile.layout.contribution.ts` selection. |
| `contrib/mobile/` | Mobile-only presentations/adapters selected by the mobile entry. |
| `contrib/modernUI/` | Frosted-glass styling tests only (no browser code). |
| `contrib/onboardingTours/` | Guided onboarding tours (new session view v2/v3 tours). |
| `contrib/openAgentsWindow/` | Electron-only Open Agents Window command, keybinding tip, chat-tip provider. |
| `contrib/policyBlocked/` | Policy-blocked state UI (`sessionsPolicyBlocked`). |
| `contrib/providers/` | The three session providers (below). |
| `contrib/remoteSessions/` | Cross-host remote-session tools (message router, inspector, source resolution). |
| `contrib/search/` | Search contribution for the Agents Window. |
| `contrib/sessionComparison/` | Comparison grid/UI for multi-harness runs (spec: `SESSION_COMPARISONS.md`). |
| `contrib/sessionInputBanners/` | Banners in the session input (test fixture only today). |
| `contrib/sessionObserver/` | Session-attention opener: reveals windows when a session needs attention. |
| `contrib/sessionPorts/` | Ports panel between terminal and panel toggle. |
| `contrib/sessions/` | The Sessions sidebar list itself: list/tree, actions, pickers, title-bar widget, telemetry, mobile variant, lifecycle tracking. |
| `contrib/terminal/` | Terminal integration in the Agents Window. |
| `contrib/tunnelHost/` | Electron-only dev-tunnel host menu/contribution (serve this machine as a remote host). |
| `contrib/workspace/` | Workspace folder management contribution. |
| `contrib/worktreeSuggestion/` | Worktree suggestions in the new-session composer. |

Providers (`contrib/providers/`, isolated layer — only providers and entry points may import them):

| Provider | Purpose |
|----------|---------|
| `providers/agentHost/` | Local Copilot Agent Host backend (AHP dispatch, automations store); spec `AGENT_HOST_SESSIONS_PROVIDER.md`. |
| `providers/copilotChatSessions/` | Copilot Chat / cloud provider incl. cloud automation stores; spec `COPILOT_CHAT_SESSIONS_PROVIDER.md`. |
| `providers/remoteAgentHost/` | Remote Agent Host (tunnels, WSL, websocket) provider; spec `REMOTE_AGENT_HOST_SESSIONS_PROVIDER.md`. |

## Skills directory

`src/vs/sessions/skills/<name>/SKILL.md` — 18 built-in, user-overridable product skills shipped with the app (packaged via `build/next/resources.ts`): `act-on-feedback`, `automate`, `code-review`, `commit`, `create-draft-pr`, `create-pr`, `dev-container-handoff`, `fix-ci`, `generate-chat-background`, `generate-run-commands`, `html-preview`, `merge`, `present-work`, `sync`, `sync-upstream`, `update-pr`, `update-skills`, `vscode-ui`. These are executable workflows, not docs (README.md explicitly scopes them out of "architecture specs"). Harness-specific built-ins (e.g. Copilot Agent Host `troubleshoot`) are supplied by providers, not this folder.

## Relationship to the rest of the repo

- **Own workbench-like shell, on top of workbench mechanics.** `browser/workbench.ts` / `desktopWorkbench.ts` / `mobileWorkbench.ts` extend workbench layout mechanics; imports (sampled from `browser/workbench.ts`) reach `vs/workbench/services/*` (title, sessions part service, host layout, layout, editor, lifecycle, host, notifications, aux windows), `vs/workbench/browser/parts/*`, `vs/workbench/contrib/sessions/common/*`, and `vs/editor/editor.all.js`. It reuses `vs/platform/*` and `vs/base/*` like any workbench layer.
- **Shared sessions code lives in `vs/workbench`** (so editor windows can host it too) and never imports back: `src/vs/workbench/services/sessions/` (provider-neutral model, part service, host layout), `src/vs/workbench/browser/parts/sessions/` (part frame, grid widget, empty states), `src/vs/workbench/contrib/sessions/` (management/provider contracts + providers), `src/vs/workbench/contrib/sessionChanges/` (Changes editor). `vs/sessions` registers what those modules define (`sessionsServices.registration.ts`, `sessionsPartContent.registration.ts`, `*.contribution.ts`). These are mapped on the workbench map pages.
- **Cross-references (mapped elsewhere, do not deep-dive here):**
  - `src/vs/platform/agentHost/` — platform-layer Agent Host client/service (own docs: `AGENTS.md`, `LOCAL_ENDPOINT.md`, `OTEL.md`, `PERFORMANCE.md`); the backend `contrib/providers/agentHost` talks to.
  - `build/agentHost/` — build-time tooling for the Agent Host artifact (`copilotd-source.json`, Copilot metadata generation).
  - `build/agent-sdk/` — agent SDK packaging/production/upload scripts.
  - `scripts/code-sessions-web.sh` / `.js` — local dev server for the web/mobile Sessions entries (`--mobile`, `--mock`).
  - `scripts/code-agent-host.sh` / `.js` — launches a local Agent Host.
  - `build/next/` — the newer fast bundler that serves desktop/web/mobile Sessions entries; `build/next/MOBILE.md` owns the isolated mobile package.
  - `src/vs/workbench/contrib/keybindings/electron-browser/systemWideKeybindings.specification.md` — shared system-wide keybinding mechanics.

## Key files to read first / Rework notes

1. `src/vs/sessions/README.md` → `LAYERS.md` — the doc-ownership policy and the import graph are the two hardest constraints; ESLint enforces them and `build/next/checkMobileBoundary.ts` guards the mobile allow-list.
2. `src/vs/sessions/sessions.common.main.ts` — the composition root: what loads is exactly what this file imports; new contribs must be imported by the right `sessions.*.main.ts` or they silently don't exist.
3. `src/vs/sessions/browser/workbenchFactory.ts` + `desktopWorkbench.ts` / `mobileWorkbench.ts` — workbench selection is fixed at startup and published via `ISessionsHostLayoutService.agentWorkbenchLayout` / `DesktopLayoutContext`; features must gate on those, not infer.
4. `src/vs/sessions/services/sessions/browser/sessionsServices.registration.ts` — how shared workbench implementations get registered for Sessions windows.
5. `SESSIONS.md` service stack before touching any provider; `LAYOUT_CONTROLLER.md` + `contrib/layout/` before touching layout.

Rework watch-outs:
- The spec-change gate is real policy: bug fixes go to tests, not docs; specs are CODEOWNED.
- Non-provider contribs must never import `contrib/providers/*`; extract shared symbols to `services/` or `common/` instead.
- Mobile is an allow-list, not a responsive variant: missing phone features mean adding the contribution + a phone presentation to `agents.web.mobile.main.ts`, never importing the desktop bundle.
- Much of `services/` here is registration-only; the implementations are in `vs/workbench` — rework often spans both trees.
- `contrib/modernUI/` and `contrib/sessionInputBanners/` are test-only today; don't assume every contrib dir has runtime code.
