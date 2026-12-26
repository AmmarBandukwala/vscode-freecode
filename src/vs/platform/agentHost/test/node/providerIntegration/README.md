# Agent Host provider integration tests

These tests exercise a bundled provider process against a synthetic local model service. Most start a real Agent Host server; focused provider-boundary tests can drive the SDK directly when AHP is not part of the contract. They are useful when provider lifecycle, filesystem behavior, or SDK wire compatibility matters but realistic model behavior does not.

These are distinct from `../e2e/`, whose prioritized cross-provider suites replay model traffic captured from real upstream interactions and assert AHP snapshots and real tool behavior. Provider integration tests do not contribute to the E2E coverage report.

Every real provider process must use a temporary home through `createIsolatedProviderEnvironment` or the required `homeDir` option of `startRealServer`. This keeps provider configuration, logs, and sessions out of the developer's real home directory. The suites below drive the bundled Codex App Server (located through `CODEX_SDK_ROOT` in `../e2e/providers/codexTestConfiguration.ts`) against a synthetic local model service; they skip when the binary is not present.

`codexCustomizations.integrationTest.ts` checks that client-pushed customizations reach Codex end to end: plugin agents, instructions, skills, and MCP servers appear in the session, and skill additions and removals after the first turn stay isolated from other sessions. Workspace-discovered agents are exposed and selectable without client customization sync, workspace `SessionStart` hooks obey Workspace Trust (checked trusted and untrusted), and a standalone host registers Codex only after runtime enablement.

`codexPermissions.integrationTest.ts` drives each Codex permission preset through real shell commands: an approved escalation can read and write outside the workspace (with and without skill read grants) without changing later sandboxed commands, a rejected escalation does not execute, and each sandbox mode keeps ordinary commands inside their filesystem boundaries.

`codexSandbox.integrationTest.ts` pins the sandbox's filesystem boundaries around skill and plugin resources: Auto-Review reads discovered skill resources without granting private reads or customization writes, cached Codex plugin skills and their references stay readable, permission changes reload the sandbox without losing discovered read access, every workspace root remains accessible from a nested cwd without downgrading a workspace skill, and enabled client plugin resources are not granted to a disabled session.

`codexTurnDiff.integrationTest.ts` covers cumulative turn diffs over native `apply_patch` edits: the cumulative diff survives later turns and a host restart, moves over an existing destination and moves that recreate an earlier source track every physical path, reverting every edit leaves an empty turn changeset, truncation removes persisted turn and session diffs while retaining local commands (before and after a native turn, with and without a reload), steering splits cumulative edits into independent host checkpoints, and cancellation exposes the edited checkpoint before native completion is consumed.

Run one suite with:

```bash
./scripts/test-integration.sh --run src/vs/platform/agentHost/test/node/providerIntegration/codexCustomizations.integrationTest.ts
```

Local and DevOps runs default to `AGENT_HOST_TEST_PROFILE=full`. GitHub PR integration jobs inherit the [E2E execution profile](../e2e/README.md#ci-execution-profiles): ordinary relevant implementation changes use `pr`, while test/artifact, dependency, or infrastructure changes force `full` in that same PR. No provider-integration case is currently classified full-only; existing platform and provider gates are unchanged.
