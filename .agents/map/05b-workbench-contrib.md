# src/vs/workbench/contrib — Feature Modules

Every user-facing feature of the workbench lives here as a self-contained "contrib": views, editors, services, commands, settings, and menus registered through contribution-point registries. There are **107 contrib directories**, ranging from tiny single-file contributions (`commands`) to the 1,800-file `chat` module that now dominates the workbench. This page is the index; each contrib is one row.

## How a contrib plugs in

- A contrib is a plain folder (`common/`, `browser/`, `electron-browser/`, `test/`) whose `*.contribution.ts` files have side effects: registering into `Registry` contribution points and scheduling lifecycle classes.
- Canonical example: `src/vs/workbench/contrib/scm/browser/scm.contribution.ts` — registers a view container via `Registry.as<IViewContainersRegistry>(ViewContainerExtensions.ViewContainersRegistry)`, registers views, registers configuration via `Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration)`, and schedules classes with `registerWorkbenchContribution2(..., WorkbenchPhase.AfterRestored)` from `src/vs/workbench/common/contributions.ts`.
- Activation: contribs are pulled in only by import. `src/vs/workbench/workbench.common.main.ts` imports ~139 contrib entry files (cross-platform); `src/vs/workbench/workbench.desktop.main.ts` imports ~43 desktop-only (`electron-browser`) entry files; `src/vs/workbench/workbench.web.main.ts` imports `workbench.common.main.js` too. If a contrib isn't imported by one of these, it doesn't exist at runtime.
- Some contribs aggregate their own imports (e.g. `src/vs/workbench/contrib/terminal/terminal.all.ts`) so the main files stay short.
- Conventions: entry file named `<name>.contribution.ts` (sometimes split, e.g. chat has `chat.shared.contribution.ts` / `chat.contribution.ts` / `chat.view.contribution.ts`); services registered with `registerSingleton(...)`; platform-wide contribution-point registries live in `src/vs/workbench/common/` and `src/vs/platform/`.
- Layering rule: `common/` must not import `browser/`; desktop-only code goes in `electron-browser/` and is imported only from `workbench.desktop.main.ts`.

## Contrib inventory (all 107 directories)

### Chat, Agents & AI
| Dir | Purpose |
|---|---|
| `chat` | Copilot Chat core: participants, tools, prompt syntax, chat editing, agent sessions & agent host |
| `chatWindow` | Service/UI glue for the standalone chat ("agents") window |
| `sessions` | Copilot Sessions / Agents window: session lists, providers, automations, worktrees |
| `sessionChanges` | "Changes" review view for agent-session edits |
| `agentsVoice` | Real-time voice for agents + voice transcripts view |
| `speech` | Speech/voice input (mic) for chat |
| `inlineChat` | In-editor inline chat (Ctrl+I) |
| `mcp` | Model Context Protocol: server registry, servers view, tool calls, discovery |
| `browserView` | Embedded browser view used as an agent tool (Playwright-driven) |
| `canvases` | Canvas artifacts: preview of agent-generated canvas apps |
| `remoteCodingAgents` | Coding agents running on remote/agent hosts |
| `aiToolUsage` | Collects/reports which AI tools and commands are used (telemetry) |
| `editTelemetry` | Records undo/redo edit sessions for Copilot analytics |

### Editor & Code Editing
| Dir | Purpose |
|---|---|
| `codeEditor` | Core editor glue: bracket matching, indentation guides, tokenization, editor contributions |
| `bracketPairColorizer2Telemetry` | Telemetry for bracket-pair colorization |
| `bulkEdit` | Bulk-edit preview (diff-based preview for renames/refactors) |
| `callHierarchy` | Call hierarchy tree and calls editor |
| `codeActions` | Built-in refactoring/code-action contributions |
| `comments` | Comments panel and gutter comment threads (PR reviews) |
| `customEditor` | Webview-based custom editor host infrastructure |
| `dropOrPasteInto` | Drag/paste code actions ("paste as…" variants) |
| `emmet` | Emmet abbreviation expansion |
| `folding` | Folding regions UI and controls |
| `format` | Format document / format on type |
| `imageCarousel` | Image carousel editor (compare images, agent artifacts) |
| `inlayHints` | Inlay hints rendering and settings |
| `inlineCompletions` | Ghost-text inline completions (Copilot completions surface) |
| `markdown` | Shared Markdown rendering (marked + KaTeX) used across the workbench |
| `markers` | Problems panel, marker decorations, marker quick access |
| `mediaPreview` | Audio/video preview editor |
| `mergeEditor` | 3-way merge-conflict editor |
| `multiDiffEditor` | Multi-file diff editor (chat edits review) |
| `namedLayouts` | Save/restore named editor layouts |
| `outline` | Outline view and breadcrumbs data |
| `scrollLocking` | Scroll-lock behavior for editor scrolling |
| `sash` | Sash (divider) sizing options contributions |
| `list` | List/table UX contributions (column resize actions) |
| `snippets` | Snippets service, completion provider, edit snippets |
| `typeHierarchy` | Type hierarchy view |
| `modernUI` | Modern design-system styling (CSS overrides, connected tabs, frosted glass) |

### Search & Quick Access
| Dir | Purpose |
|---|---|
| `search` | Search view (ripgrep-backed) and text search model |
| `searchEditor` | Search editor: results as an editable text document |
| `quickaccess` | Quick-access pickers: file, symbol, command, edits, language, source control |

### Debug, Testing & Notebooks
| Dir | Purpose |
|---|---|
| `debug` | Debug adapter protocol UI: views, console, hover/call-stack widgets, debug service |
| `testing` | Testing explorer, test results view, test coverage |
| `notebook` | Notebook editor: cells, kernels, view model, output renderers |
| `interactive` | Interactive (REPL) window built on notebook |
| `replNotebook` | REPL contribution on top of the notebook stack |

### Terminal
| Dir | Purpose |
|---|---|
| `terminal` | Integrated terminal core: xterm.js integration, pty host, profiles, shell integration |
| `terminalContrib` | 23 terminal add-on features, each its own subfolder (find, links, suggest, stickyScroll, chat, chatAgentTools, typeAhead, zoom, …) |
| `externalTerminal` | "Open in external terminal" commands |

### SCM, Git & History
| Dir | Purpose |
|---|---|
| `scm` | Source Control view over the generic SCM API; input box, resource groups |
| `git` | The built-in Git extension (ships in-product under `contrib/git`) |
| `github` | GitHub integration: auth provider, issues, publish |
| `localHistory` | Local file history provider (Timeline entries) |
| `timeline` | Timeline view (local history + SCM history) |

### Files & Workspace
| Dir | Purpose |
|---|---|
| `files` | Explorer view, file navigation, file actions and interactions |
| `workspace` | Workspace Trust: trust editor, trust service, restricted mode |
| `workspaces` | Folder-location UX: working sets, recent remote folder pruning, title badges |

### Settings, Keybindings & User Data
| Dir | Purpose |
|---|---|
| `preferences` | Settings editor, keybindings editor, settings JSON editing |
| `keybindings` | Keybindings editor contributions + system-wide keybindings (desktop) |
| `keybindingsExport` | Export keybindings to other editors (desktop) |
| `userDataProfile` | Profiles management UI |
| `userDataSync` | Settings Sync service and UI |
| `editSessions` | Transfer settings/state between machines via encoded session URLs |
| `policyExport` | Export managed-policy data (desktop) |
| `url` | Trusted-domains protection for opening external links |

### Extensions, Webviews & Auth
| Dir | Purpose |
|---|---|
| `extensions` | Extensions view, marketplace integration, management, extension editor |
| `authentication` | Accounts service, account picker, auth provider UI |
| `encryption` | Browser-side encryption for extension secrets (web) |
| `webview` | Webview workbench part, messaging, main-thread webview service |
| `webviewPanel` | Extension webview panels in the editor area |
| `webviewView` | Extension webview views in sidebar/panel |

### Tasks & Remote
| Dir | Purpose |
|---|---|
| `tasks` | Task system: tasks.json, task service, run-task quick pick |
| `remote` | Remote development UI: resolvers, connection management, remote dialogs |
| `remoteTunnel` | Remote tunnel service and port-forwarding UI |

### Onboarding, Welcome & Feedback
| Dir | Purpose |
|---|---|
| `onboarding` | First-run onboarding scenarios and "feature tryouts" (see its README) |
| `welcomeGettingStarted` | Getting Started / walkthroughs landing view |
| `welcomeWalkthrough` | Walkthrough runner and editor |
| `welcomeOnboarding` | New empty-workspace welcome experience |
| `welcomeViews` | Legacy welcome tree view |
| `welcomeBanner` | Startup welcome banner notifications |
| `surveys` | NPS and language surveys |
| `issue` | Issue reporter / feedback with diagnostics |
| `screenshotTool` | Screenshot capture for feedback and agent context |

### Shell, Platform & Misc Services
| Dir | Purpose |
|---|---|
| `accessibility` | Screen-reader optimizations, accessibility help, signal sounds |
| `accessibilitySignals` | Declarative sound/announcement signals for editor events |
| `commands` | Shared command IDs/metadata (common-only contrib) |
| `externalUriOpener` | Confirm and open external URIs with configured handlers |
| `languageDetection` | Language detection heuristics for untitled/unknown files |
| `languageStatus` | Language status bar item |
| `localization` | Language pack management (desktop) |
| `logs` | Log output channels and window log handling |
| `meteredConnection` | Detect metered connections, reduce data usage |
| `emergencyAlert` | Critical security alert notifications (desktop) |
| `limitIndicator` | Status-bar indicator for Copilot usage/rate limits |
| `opener` | Default opener/editor resolver contributions |
| `output` | Output panel and channels |
| `performance` | Performance measurement and startup marks |
| `processExplorer` | Process explorer (desktop) |
| `relauncher` | Relaunch to apply language-pack changes (desktop) |
| `share` | Share service (share settings, extensions, snippets via links) |
| `splash` | Startup splash screen (desktop) |
| `tags` | Workspace tagging (languages/kinds) for telemetry |
| `telemetry` | Telemetry services, consent/trust dialog, dev tools |
| `themes` | Built-in color themes registration |
| `update` | Update flow (desktop) and release notes |

## Largest contribs (by `.ts` file count)

1. **`chat` (1811)** — `common/` (~85: prompt syntax, tools/participants APIs, agent-host policy), `browser/` (~125 files + ~30 subdirs: `widget/`, `chatEditing/`, `agentSessions/` incl. `agentHost/`, `chatSessions/`, `tools/`, `attachments/`, `contextContrib/`, `viewsWelcome/`, `voiceInputMode/`), `electron-browser/`, `test/`. Entry points: `chat.shared.contribution.ts`, `chat.contribution.ts`, `chat.view.contribution.ts`.
2. **`sessions` (673)** — `browser/` with ~20 subdirs (`agentsView/`, `chatEditor/`, `chatView/`, `editorWindow/`, `automations/`, `sessionPorts/`, `agentFeedback/`, `openOn/`, `workspaceEditor/`), plus `providers/` (`agentHost/`, `agentsView/` — Stage B deleted the `copilotChatSessions/` and `remoteAgentHost/` providers) and `electron-browser/`.
3. **`notebook` (256)** — `browser/` split into `view/`, `viewParts/`, `viewModel/`, `controller/`, `diff/`, `services/`, `outputEditor/`; `common/` holds the model (`model/`) and core services (`notebookService.ts`, `notebookKernelService.ts`, …).
4. **`terminalContrib` (237)** — one self-contained subfolder per feature (23 of them: `find`, `links`, `suggest`, `stickyScroll`, `chat`, `chatAgentTools`, `typeAhead`, `quickFix`, `sendSequence`, `voice`, …), each with its own contribution file; aggregated via `terminal/terminalContribExports.ts`.
5. **`terminal` (137)** — `browser/` (`xterm/`, `widgets/`), `common/` (`remote/`, `scripts/`), `electron-browser/` (pty host); everything aggregated by `terminal.all.ts`.

(Runner-up: `debug` at 108, `mcp` at 99.)

## Key files to read first

- `src/vs/workbench/common/contributions.ts` — `registerWorkbenchContribution2`, `WorkbenchPhase`: the lifecycle contract every contrib uses.
- `src/vs/workbench/workbench.common.main.ts` — the master import list of cross-platform contribs.
- `src/vs/workbench/workbench.desktop.main.ts` — desktop-only contrib imports.
- `src/vs/workbench/contrib/scm/browser/scm.contribution.ts` — the cleanest end-to-end contrib example (views + config + lifecycle).
- `src/vs/workbench/contrib/chat/browser/chat.contribution.ts` — entry into the largest, most coupled contrib.
- `src/vs/workbench/contrib/chat/browser/chat.view.contribution.ts` — how chat registers its views/actions.
- `src/vs/workbench/contrib/sessions/browser/agentsView/` — the Agents-window session list (pairs with `chat`).
- `src/vs/workbench/contrib/terminal/terminal.all.ts` — aggregation pattern for multi-entry contribs.
- `src/vs/workbench/contrib/notebook/browser/notebook.contribution.ts` — large-contrib registration hub.
- `src/vs/workbench/contrib/preferences/browser/preferences.contribution.ts` — settings/keybindings editor wiring.

## Rework notes

- **Most coupled:** `chat` — directly depended on by `sessions`, `chatWindow`, `sessionChanges`, `inlineChat`, `mcp`, `terminalContrib/chat*`, `editTelemetry`, `multiDiffEditor`, `canvases`, `browserView`, `agentsVoice`, `speech`. Any chat API change ripples across ~10 contribs. `sessions` ↔ `chat` is a near-cycle (sessions imports chat heavily; chat imports session pieces). `notebook` is entangled with `interactive` and `replNotebook`; `terminal` ↔ `terminalContrib` share export barrels.
- **Fork additions: none.** `main` is identical to `origin/main` (microsoft/vscode) with a clean tree — this is a straight upstream checkout, so nothing here is fork-specific.
- **Recent upstream (Copilot-era) additions** to treat as fast-moving when reworking: `chat`, `sessions`, `chatWindow`, `sessionChanges`, `agentsVoice`, `canvases`, `browserView`, `mcp`, `remoteCodingAgents`, `aiToolUsage`, `limitIndicator`, `modernUI`, `onboarding`, `splash`, `namedLayouts`, `emergencyAlert`, `welcomeBanner`, `workspaces`. Older welcome/onboarding contribs (`welcomeViews`, `welcomeGettingStarted`, `welcomeOnboarding`) overlap with the new `onboarding` module — expect consolidation.
