/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isStringArray } from '../../../../base/common/types.js';
import { ILogService } from '../../../log/common/log.js';
import { AgentSandboxEnabledValue, normalizeSandboxFileSystemPath } from '../../../sandbox/common/settings.js';
import { ISessionSandboxPolicy } from '../../common/meta/agentSandboxPolicyMeta.js';
import { AgentHostSandboxKey, ISandboxConfigValue } from '../../common/sandboxConfigSchema.js';
import { OperatingSystem } from '../../../../base/common/platform.js';

/**
 * Test fixtures for the Agent Host's normalized sandbox configuration.
 *
 * `buildSandboxConfigForSdk` was the Copilot runtime's opaque `sandboxConfig`
 * translation; the runtime is gone, but the suite keeps it as a fixed
 * assertion lens over {@link getSessionSandboxConfig} resolution: it shows
 * exactly which normalized values reach a runtime-shaped consumer, including
 * which optional keys are omitted.
 *
 * `projectManagedSandboxPolicy` was the projection of a runtime-resolved
 * managed-settings snapshot into the host's session sandbox floor; it stays
 * here so the configuration suite can feed realistic floors without a runtime.
 */

// #region Runtime-shaped sandbox config

interface SandboxConfig {
	/** Whether sandboxing is enabled for the session. */
	enabled: boolean;

	/** Whether MCP servers run inside the sandbox. */
	sandboxMcpServers?: boolean;

	/** Whether LSP servers run inside the sandbox. */
	sandboxLspServers?: boolean;

	/** Whether all sandbox restrictions can be bypassed. */
	allowBypass?: boolean;

	/** Automatically grant read/write access to the current working directory. */
	addCurrentWorkingDirectory?: boolean;

	/** Automatically grant access to common developer tools and caches. */
	allowDevToolAccess?: boolean;

	/** Credential injection available while sandboxing is enabled. */
	auth?: SandboxAuthConfig;

	/** User-defined filesystem, network, and macOS policies. */
	userPolicy?: SandboxUserPolicy;
}

interface SandboxAuthConfig {
	/** Inject credentials for authenticated Git operations. */
	git?: boolean;

	/** Export GH_TOKEN for GitHub CLI operations. */
	gh?: boolean;
}

interface SandboxUserPolicy {
	filesystem?: SandboxFilesystemPolicy;
	network?: SandboxNetworkPolicy;
}

interface SandboxFilesystemPolicy {
	readwritePaths?: string[];
	readonlyPaths?: string[];
	deniedPaths?: string[];
}

interface SandboxNetworkPolicy {
	allowOutbound?: boolean;
	allowLocalNetwork?: boolean;
	allowedHosts?: string[];
	blockedHosts?: string[];
}

// #endregion

function toOperatingSystem(platform: NodeJS.Platform): OperatingSystem {
	return platform === 'win32' ? OperatingSystem.Windows : platform === 'darwin' ? OperatingSystem.Macintosh : OperatingSystem.Linux;
}

/** Translate the normalized host-side sandbox configuration into the runtime-shaped config. */
export function buildSandboxConfigForSdk(
	platform: NodeJS.Platform,
	sandbox: ISandboxConfigValue | undefined,
): SandboxConfig | undefined {
	const enabledRaw = sandbox?.[AgentHostSandboxKey.Enabled];
	if (enabledRaw !== AgentSandboxEnabledValue.On) {
		return undefined;
	}

	const os = toOperatingSystem(platform);
	const { denied, readonly, readwrite } = resolveUserPaths(sandbox, os);

	const allowNetwork = sandbox?.[AgentHostSandboxKey.AllowNetwork];
	const allowLocalNetwork = sandbox?.[AgentHostSandboxKey.AllowLocalNetwork];
	const allowedHosts = sandbox?.[AgentHostSandboxKey.AllowedNetworkDomains];
	const blockedHosts = sandbox?.[AgentHostSandboxKey.DeniedNetworkDomains];
	const allowBypass = sandbox?.[AgentHostSandboxKey.AllowUnsandboxedCommands];
	const sandboxMcpServers = sandbox?.[AgentHostSandboxKey.SandboxMcpServers];
	const sandboxLspServers = sandbox?.[AgentHostSandboxKey.SandboxLspServers];
	const allowDevToolAccess = sandbox?.[AgentHostSandboxKey.AllowDevToolAccess];
	const sandboxConfig: SandboxConfig = {
		enabled: true,
		addCurrentWorkingDirectory: sandbox?.[AgentHostSandboxKey.AddCurrentWorkingDirectory] ?? true,
		...(sandboxMcpServers !== undefined ? { sandboxMcpServers } : {}),
		...(sandboxLspServers !== undefined ? { sandboxLspServers } : {}),
		...(allowDevToolAccess !== undefined ? { allowDevToolAccess } : {}),
		...(allowBypass !== undefined ? { allowBypass } : {}),
		auth: {
			git: sandbox?.[AgentHostSandboxKey.AuthenticateGit] ?? true,
			gh: sandbox?.[AgentHostSandboxKey.AuthenticateGh] ?? true,
		},
		userPolicy: {
			...(denied.size || readonly.size || readwrite.size ? {
				filesystem: {
					...(denied.size ? { deniedPaths: [...denied] } : {}),
					...(readonly.size ? { readonlyPaths: [...readonly] } : {}),
					...(readwrite.size ? { readwritePaths: [...readwrite] } : {}),
				},
			} : {}),
			...(typeof allowNetwork === 'boolean' || allowLocalNetwork !== undefined || allowedHosts?.length || blockedHosts?.length ? {
				network: {
					...(typeof allowNetwork === 'boolean' ? { allowOutbound: allowNetwork } : {}),
					...(allowLocalNetwork !== undefined ? { allowLocalNetwork } : {}),
					...(allowedHosts?.length || blockedHosts?.length ? {
						allowedHosts: [...(allowedHosts ?? [])],
						blockedHosts: [...(blockedHosts ?? [])],
					} : {}),
				},
			} : {}),
		},
	};
	return sandboxConfig;
}

function resolveUserPaths(
	sandbox: ISandboxConfigValue | undefined,
	os: OperatingSystem,
): { denied: Set<string>; readonly: Set<string>; readwrite: Set<string> } {
	const fs = sandbox?.[AgentHostSandboxKey.UserConfiguredPaths];
	const denied = new Set((fs?.deniedPaths ?? []).map(path => normalizeSandboxFileSystemPath(path, os)));
	const readonly = new Set<string>();
	const readwrite = new Set<string>();
	for (const path of fs?.readonlyPaths ?? []) {
		const p = normalizeSandboxFileSystemPath(path, os);
		if (!denied.has(p)) {
			readonly.add(p);
		}
	}
	for (const path of fs?.readwritePaths ?? []) {
		const p = normalizeSandboxFileSystemPath(path, os);
		if (!denied.has(p) && !readonly.has(p)) {
			readwrite.add(p);
		}
	}
	return { denied, readonly, readwrite };
}

// #region Managed-settings floor projection

/** A runtime-resolved managed-settings snapshot, as the projection used to receive one. */
export interface ITestManagedSettingsSnapshot {
	readonly source?: string;
	readonly failClosed?: boolean;
	readonly sandboxEnabledByUndeterminedPolicy?: boolean;
	readonly settings?: {
		readonly sandbox?: {
			readonly enabled?: unknown;
			readonly allowBypass?: unknown;
			readonly allowDevToolAccess?: unknown;
			readonly addCurrentWorkingDirectory?: unknown;
			readonly sandboxMcpServers?: unknown;
			readonly sandboxLspServers?: unknown;
			readonly auth?: { readonly git?: unknown; readonly gh?: unknown };
			readonly userPolicy?: {
				readonly network?: Record<string, unknown>;
				readonly filesystem?: Record<string, unknown>;
			};
		};
	};
	readonly [key: string]: unknown;
}

/** Project a resolved managed-settings snapshot into the session sandbox floor. */
export function projectManagedSandboxPolicy(data: ITestManagedSettingsSnapshot, sessionId: string, logService: ILogService): ISessionSandboxPolicy {
	const sandbox = data.settings?.sandbox;
	const auth = sandbox?.auth;
	const network = sandbox?.userPolicy?.network;
	const filesystem = sandbox?.userPolicy?.filesystem;
	const failClosed = data.failClosed === true || data.sandboxEnabledByUndeterminedPolicy === true;
	const sandboxFailClosed = data.sandboxEnabledByUndeterminedPolicy ?? (data.failClosed === true && sandbox?.enabled !== true);
	if (failClosed) {
		logService.warn(`[Test:${sessionId}] Sandbox policy fail-closed: source=${data.source}, failClosed=${data.failClosed === true}, sandboxEnabledByUndeterminedPolicy=${data.sandboxEnabledByUndeterminedPolicy === true}; forcing enabled=true, allowBypass=false`);
	}
	for (const key of ['allowedHosts', 'blockedHosts'] as const) {
		if (network?.[key] !== undefined && !isStringArray(network[key])) {
			throw new Error(`Invalid resolved sandbox network policy: ${key} must be a string array`);
		}
	}
	for (const key of ['readwritePaths', 'readonlyPaths', 'deniedPaths'] as const) {
		if (filesystem?.[key] !== undefined && !isStringArray(filesystem[key])) {
			throw new Error(`Invalid resolved sandbox filesystem policy: ${key} must be a string array`);
		}
	}
	return {
		enabled: failClosed || sandbox?.enabled === true,
		allowBypass: failClosed ? false : typeof sandbox?.allowBypass === 'boolean' ? sandbox.allowBypass : undefined,
		...(typeof network?.allowOutbound === 'boolean' ? { allowOutbound: network.allowOutbound } : {}),
		...(typeof network?.allowLocalNetwork === 'boolean' ? { allowLocalNetwork: network.allowLocalNetwork } : {}),
		...(isStringArray(network?.allowedHosts) ? { allowedHosts: [...network.allowedHosts] } : {}),
		...(isStringArray(network?.blockedHosts) ? { blockedHosts: [...network.blockedHosts] } : {}),
		...(isStringArray(filesystem?.readwritePaths) ? { readwritePaths: [...filesystem.readwritePaths] } : {}),
		...(isStringArray(filesystem?.readonlyPaths) ? { readonlyPaths: [...filesystem.readonlyPaths] } : {}),
		...(isStringArray(filesystem?.deniedPaths) ? { deniedPaths: [...filesystem.deniedPaths] } : {}),
		...(typeof sandbox?.allowDevToolAccess === 'boolean' ? { allowDevToolAccess: sandbox.allowDevToolAccess } : {}),
		...(typeof sandbox?.addCurrentWorkingDirectory === 'boolean' ? { addCurrentWorkingDirectory: sandbox.addCurrentWorkingDirectory } : {}),
		...(typeof sandbox?.sandboxMcpServers === 'boolean' ? { sandboxMcpServers: sandbox.sandboxMcpServers } : {}),
		...(typeof sandbox?.sandboxLspServers === 'boolean' ? { sandboxLspServers: sandbox.sandboxLspServers } : {}),
		...(typeof auth?.git === 'boolean' ? { authenticateGit: auth.git } : {}),
		...(typeof auth?.gh === 'boolean' ? { authenticateGh: auth.gh } : {}),
		...(sandboxFailClosed ? { failClosed: true } : {}),
	};
}

// #endregion
