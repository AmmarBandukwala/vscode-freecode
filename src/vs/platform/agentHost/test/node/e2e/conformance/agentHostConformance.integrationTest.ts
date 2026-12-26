/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Agent Host Protocol conformance tests.
 *
 * These are the scenarios whose contract is owned by the **agent host**, not by
 * any particular agent provider: session and chat lifecycle, state operations,
 * peer-catalog semantics, host-executed commands, and completions. They are
 * registered once — not once per provider — because running them three times
 * only re-verifies host code that has no provider-dependent branch.
 *
 * Everything here is host-only: no request ever reaches the model boundary, so
 * the suite needs no credentials, no network, and no recorded fixtures beyond
 * the empty capture.
 *
 * A provider still has to exist so that sessions can be materialized. Claude
 * is the reference provider purely because its SDK is an unconditional dev
 * dependency; no assertion in this suite may depend on that choice. If one
 * does, it belongs in the parity tier instead (see
 * `providers/*AgentHostE2E.integrationTest.ts`).
 *
 * The implementation under test is reached only through `IAgentHostTarget`
 * (see `harness/agentHostTarget.ts`). Any process that speaks the Agent Host
 * Protocol can be substituted there and should pass this suite unchanged.
 */

import { existsSync } from 'fs';
import { join } from '../../../../../../base/common/path.js';
import { defineAgentHostConformanceTests } from '../suites/agentHostE2ESuites.js';
import type { IAgentHostE2EProviderConfig } from '../harness/agentHostE2ETestHarness.js';

/**
 * The reference provider. Only the fields that gate *host* behavior are
 * meaningful here; the capability flags exist so that host code paths guarded
 * by them are exercised.
 */
/**
 * Resolve the repo root when `@anthropic-ai/claude-agent-sdk` is installed as
 * a dev dependency; the conformance suite drives the Claude provider through
 * the same local SDK as the Claude provider suite.
 */
function resolveClaudeSdkRoot(): string | undefined {
	const sdkPackageDir = join(process.cwd(), 'node_modules', '@anthropic-ai', 'claude-agent-sdk');
	return existsSync(sdkPackageDir) ? process.cwd() : undefined;
}

const CLAUDE_SDK_ROOT = resolveClaudeSdkRoot();

const REFERENCE_CONFIG: IAgentHostE2EProviderConfig = {
	suiteTitle: 'Agent Host E2E — Conformance',
	provider: 'claude',
	scheme: 'claude',
	shellToolName: 'Bash',
	fileOperationStrategy: 'fileTools',
	subagentToolNames: ['Task', 'Agent'],
	exitPlanModeToolName: 'ExitPlanMode',
	enabled: !!CLAUDE_SDK_ROOT,
	claudeSdkRoot: CLAUDE_SDK_ROOT,
	supportsWorktreeIsolation: true,
	supportsHostTerminalTool: false,
	supportsSubagents: true,
	planModeStyle: 'session-state',
	supportsMultipleChats: true,
	supportsInitialTitle: true,
	supportsChatFork: true,
	supportsChatForkE2E: true,
};

defineAgentHostConformanceTests(REFERENCE_CONFIG);
