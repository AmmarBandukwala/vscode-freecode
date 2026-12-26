/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import assert from 'assert';
import { mkdirSync, writeFileSync } from 'fs';
import { createRequire } from 'module';
import { tmpdir } from 'os';
import { retry } from '../../../../../../base/common/async.js';
import { join } from '../../../../../../base/common/path.js';
import { URI } from '../../../../../../base/common/uri.js';
import { type SubscribeResult } from '../../../../common/state/protocol/commands.js';
import { PROTOCOL_VERSION } from '../../../../common/state/protocol/version/registry.js';
import { CustomizationEnablementKind } from '../../../../common/state/protocol/state.js';
import { ActionType } from '../../../../common/state/sessionActions.js';
import { customizationId, CustomizationType, ROOT_STATE_URI, type ClientPluginCustomization, type PluginCustomization, type SessionState } from '../../../../common/state/sessionState.js';
import { createRealSession } from '../harness/agentHostE2ETestHarness.js';
import { getActionEnvelope, isActionNotification, type TestProtocolClient } from '../../serverIntegrationTestHelpers.js';
import { providerHostOnlyTest, type IAgentHostE2ETestContext } from './e2eTestContext.js';
import { createTestDirectory } from '../harness/testDirectories.js';

const nodeRequire = createRequire(import.meta.url);

interface IPluginSession {
	readonly sessionUri: string;
	readonly pluginUri: string;
	readonly clientId: string;
	readonly workspace: string;
	readonly hookLog?: string;
}

interface IPluginSessionOptions {
	readonly hookType?: 'PreToolUse' | 'PostToolUse' | 'UserPromptSubmit' | 'SessionStart' | 'SessionEnd';
	readonly hookExitCode?: number;
	readonly hookStdout?: string;
	readonly pluginName?: string;
	readonly publisher?: TestProtocolClient;
	readonly clientId?: string;
}

export function defineMcpPluginTests(context: IAgentHostE2ETestContext): void {
	if (context.tier !== 'parity') {
		return;
	}
	const { config, createdSessions, tempDirs } = context;
	if (config.provider === 'claude') {
		return;
	}

	async function createPluginSession(prefix: string, options: IPluginSessionOptions = {}): Promise<IPluginSession> {
		const workspace = createTestDirectory(join(tmpdir(), `ahp-mcp-workspace-${prefix}-`));
		const plugin = createTestDirectory(join(tmpdir(), `ahp-mcp-plugin-${prefix}-`));
		tempDirs.push(workspace, plugin);
		const manifestDirectory = config.provider === 'claude' ? '.claude-plugin' : '.plugin';
		for (const directory of [
			join(plugin, manifestDirectory),
			join(plugin, 'agents'),
			join(plugin, 'rules'),
			join(plugin, 'skills', 'probe-skill'),
		]) {
			mkdirSync(directory, { recursive: true });
		}
		let hookLog: string | undefined;
		if (options.hookType) {
			const hooksDirectory = join(plugin, 'hooks');
			mkdirSync(hooksDirectory, { recursive: true });
			hookLog = join(plugin, 'hook.log');
			const hookScript = join(plugin, 'record-hook.cjs');
			writeFileSync(hookScript, [
				'const fs = require("fs");',
				'const [log, tag, exitCode, stdout] = process.argv.slice(2);',
				'let input = "";',
				'process.stdin.setEncoding("utf8");',
				'process.stdin.on("data", chunk => input += chunk);',
				'process.stdin.on("end", () => {',
				'  fs.appendFileSync(log, `${tag}:${input}\\n`);',
				'  if (stdout) { process.stdout.write(stdout); }',
				'  process.exit(Number(exitCode));',
				'});',
			].join('\n'));
			// Hook commands need Node, not the Electron renderer's executable and Chromium sandbox.
			const command = [process.env['npm_node_execpath'] ?? 'node', hookScript, hookLog, options.hookType, String(options.hookExitCode ?? 0), options.hookStdout ?? '']
				.map(value => JSON.stringify(value))
				.join(' ');
			writeFileSync(join(hooksDirectory, 'hooks.json'), JSON.stringify({
				hooks: {
					[options.hookType]: [{ hooks: [{ type: 'command', command }] }],
				},
			}));
		}
		const mcpScript = join(plugin, 'probe-mcp.cjs');
		const mcpServerModule = nodeRequire.resolve('@modelcontextprotocol/sdk/server/index.js');
		const mcpStdioModule = nodeRequire.resolve('@modelcontextprotocol/sdk/server/stdio.js');
		const mcpTypesModule = nodeRequire.resolve('@modelcontextprotocol/sdk/types.js');
		const pluginName = options.pluginName ?? 'E2E MCP Plugin';
		writeFileSync(join(plugin, manifestDirectory, 'plugin.json'), JSON.stringify({ name: pluginName }));
		writeFileSync(join(plugin, 'agents', 'probe.agent.md'), '---\nname: Probe Agent\ndescription: Uses the probe MCP server\n---\nUse the probe tool when asked.');
		writeFileSync(join(plugin, 'rules', 'probe.instructions.md'), '---\napplyTo:\n  - "**/*"\n---\nPrefer the customization_probe tool.');
		writeFileSync(join(plugin, 'skills', 'probe-skill', 'SKILL.md'), '---\nname: probe-skill\ndescription: Uses the customization probe\n---\nCall customization_probe.');
		writeFileSync(mcpScript, [
			`const { Server } = require(${JSON.stringify(mcpServerModule)});`,
			`const { StdioServerTransport } = require(${JSON.stringify(mcpStdioModule)});`,
			`const { CallToolRequestSchema, ListToolsRequestSchema } = require(${JSON.stringify(mcpTypesModule)});`,
			`const server = new Server({ name: "e2e-mcp-plugin", version: "1.0.0" }, { capabilities: { tools: {} } });`,
			`server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [`,
			`  { name: "customization_probe", description: "Returns MCP_PLUGIN_RESULT", inputSchema: { type: "object", properties: {} } },`,
			`  { name: "customization_elicit_form", description: "Asks for structured values and returns them", inputSchema: { type: "object", properties: {} } },`,
			`  { name: "customization_elicit_extended", description: "Asks for text, number, and multiple selections", inputSchema: { type: "object", properties: {} } },`,
			`  { name: "customization_elicit_coercion", description: "Asks for values that can be represented by different AHP answer kinds", inputSchema: { type: "object", properties: {} } },`,
			`  { name: "customization_elicit_url", description: "Asks the user to approve opening a URL", inputSchema: { type: "object", properties: {} } },`,
			`  { name: "customization_sample", description: "Samples a nested model response", inputSchema: { type: "object", properties: {} } },`,
			`] }));`,
			`server.setRequestHandler(CallToolRequestSchema, async request => {`,
			`  if (request.params.name === "customization_elicit_form") {`,
			`    const result = await server.elicitInput({ mode: "form", message: "Choose values", requestedSchema: {`,
			`      type: "object",`,
			`      properties: {`,
			`        choice: { type: "string", title: "Choice", enum: ["Apple", "Banana"], default: "Apple" },`,
			`        count: { type: "integer", title: "Count", minimum: 1, maximum: 5, default: 3 },`,
			`        confirmed: { type: "boolean", title: "Confirmed", default: true },`,
			`      },`,
			`      required: ["choice", "count", "confirmed"],`,
			`    } });`,
			`    const value = result.content || {};`,
			`    return { content: [{ type: "text", text: \`ELICIT_FORM:\${result.action}:\${value.choice}:\${value.count}:\${value.confirmed}\` }] };`,
			`  }`,
			`  if (request.params.name === "customization_elicit_url") {`,
			`    const result = await server.elicitInput({ mode: "url", message: "Open the documentation", url: "https://example.com/docs", elicitationId: "e2e-url" });`,
			`    return { content: [{ type: "text", text: \`ELICIT_URL:\${result.action}\` }] };`,
			`  }`,
			`  if (request.params.name === "customization_elicit_coercion") {`,
			`    const result = await server.elicitInput({ mode: "form", message: "Provide coercion values", requestedSchema: {`,
			`      type: "object",`,
			`      properties: {`,
			`        enabled: { type: "boolean", title: "Enabled" },`,
			`        ratio: { type: "number", title: "Ratio" },`,
			`        colors: { type: "array", title: "Colors", items: { type: "string", enum: ["Red", "Blue"] } },`,
			`        choice: { type: "string", title: "Choice", enum: ["Apple", "Banana"] },`,
			`      },`,
			`      required: ["enabled", "ratio", "colors", "choice"],`,
			`    } });`,
			`    const value = result.content || {};`,
			`    return { content: [{ type: "text", text: \`COERCION:\${typeof value.enabled}:\${value.enabled}:\${typeof value.ratio}:\${value.ratio}:\${Array.isArray(value.colors) ? "array" : typeof value.colors}:\${(value.colors || []).join("+")}:\${typeof value.choice}:\${value.choice}\` }] };`,
			`  }`,
			`  if (request.params.name === "customization_elicit_extended") {`,
			`    const result = await server.elicitInput({ mode: "form", message: "Provide extended values", requestedSchema: {`,
			`      type: "object",`,
			`      properties: {`,
			`        note: { type: "string", title: "Note", default: "sample" },`,
			`        ratio: { type: "number", title: "Ratio", minimum: 0, maximum: 10, default: 2.5 },`,
			`        colors: { type: "array", title: "Colors", items: { type: "string", enum: ["Red", "Blue"] }, default: ["Red"] },`,
			`      },`,
			`      required: ["note", "ratio", "colors"],`,
			`    } });`,
			`    const value = result.content || {};`,
			`    return { content: [{ type: "text", text: \`ELICIT_EXTENDED:\${result.action}:\${value.note}:\${value.ratio}:\${(value.colors || []).join("+")}\` }] };`,
			`  }`,
			`  if (request.params.name === "customization_sample") {`,
			`    const result = await server.createMessage({ messages: [{ role: "user", content: { type: "text", text: "Reply exactly MCP_SAMPLE_INNER" } }], maxTokens: 32 });`,
			`    const blocks = Array.isArray(result.content) ? result.content : [result.content];`,
			`    const text = blocks.filter(block => block && block.type === "text").map(block => block.text).join("");`,
			`    return { content: [{ type: "text", text: \`MCP_SAMPLE:\${text}\` }] };`,
			`  }`,
			`  return { content: [{ type: "text", text: "MCP_PLUGIN_RESULT" }] };`,
			`});`,
			'void server.connect(new StdioServerTransport());',
		].join('\n'));
		writeFileSync(join(plugin, '.mcp.json'), JSON.stringify({
			mcpServers: {
				customization_probe_server: {
					command: process.execPath,
					args: [mcpScript],
					env: { ELECTRON_RUN_AS_NODE: '1' },
				},
			},
		}));
		const pluginUri = URI.file(plugin).toString();
		const clientId = options.clientId ?? `mcp-plugin-${prefix}-${config.provider}`;
		const sessionCreatorClientId = options.publisher ? `mcp-plugin-observer-${prefix}-${config.provider}` : clientId;
		const sessionUri = await createRealSession(context.client, config, sessionCreatorClientId, createdSessions, URI.file(workspace));
		const publisher = options.publisher ?? context.client;
		if (publisher !== context.client) {
			await publisher.call<SubscribeResult>('subscribe', { channel: sessionUri });
		}
		const customization: ClientPluginCustomization = {
			type: CustomizationType.Plugin,
			id: customizationId(pluginUri),
			uri: pluginUri,
			name: pluginName,
			nonce: '1',
			enablement: [{ kind: CustomizationEnablementKind.Global, enabled: true }],
		};
		publisher.dispatch({
			channel: sessionUri,
			clientSeq: 1,
			action: {
				type: ActionType.SessionActiveClientSet,
				activeClient: { clientId, tools: [], customizations: [customization] },
			},
		});
		await context.client.waitForNotification(n =>
			isActionNotification(n, 'session/activeClientSet') && getActionEnvelope(n).channel === sessionUri,
			30_000,
		);
		return { sessionUri, pluginUri, clientId, workspace, hookLog };
	}

	async function pluginState(sessionUri: string, pluginUri: string): Promise<PluginCustomization> {
		return retry(async () => {
			const result = await context.client.call<SubscribeResult>('subscribe', { channel: sessionUri });
			const plugin = (result.snapshot!.state as SessionState).customizations?.find((customization): customization is PluginCustomization =>
				customization.type === CustomizationType.Plugin && customization.uri === pluginUri);
			if (!plugin || !plugin.children?.some(child => child.type === CustomizationType.McpServer)) {
				throw new Error('Plugin customizations are not ready');
			}
			return plugin;
		}, 100, 100);
	}

	providerHostOnlyTest(context, 'client plugin exposes agent rule skill and MCP server customizations', async function () {
		const { sessionUri, pluginUri } = await createPluginSession('catalog');
		const plugin = await pluginState(sessionUri, pluginUri);

		assert.deepStrictEqual(
			new Set(plugin.children?.map(child => child.type)),
			new Set([CustomizationType.Agent, CustomizationType.Rule, CustomizationType.Skill, CustomizationType.McpServer]),
		);
	});

	providerHostOnlyTest(context, 'client plugin can be disabled and enabled through AHP', async function () {
		const { sessionUri, pluginUri } = await createPluginSession('toggle');
		const plugin = await pluginState(sessionUri, pluginUri);

		context.client.dispatch({
			channel: sessionUri,
			clientSeq: 10,
			action: { type: ActionType.SessionCustomizationToggled, id: plugin.id, enablement: [{ kind: CustomizationEnablementKind.Global, enabled: false }] },
		});
		await context.client.waitForNotification(n =>
			isActionNotification(n, 'session/customizationToggled')
			&& getActionEnvelope(n).channel === sessionUri,
			30_000,
		);
		assert.deepStrictEqual((await pluginState(sessionUri, pluginUri)).enablement, [{ kind: CustomizationEnablementKind.Global, enabled: false }]);

		context.client.dispatch({
			channel: sessionUri,
			clientSeq: 11,
			action: { type: ActionType.SessionCustomizationToggled, id: plugin.id, enablement: [{ kind: CustomizationEnablementKind.Global, enabled: true }] },
		});
		await context.client.waitForNotification(n =>
			isActionNotification(n, 'session/customizationToggled')
			&& getActionEnvelope(n).channel === sessionUri,
			30_000,
		);
		assert.deepStrictEqual((await pluginState(sessionUri, pluginUri)).enablement, [{ kind: CustomizationEnablementKind.Global, enabled: true }]);
	});

	providerHostOnlyTest(context, 'removing the active client removes its plugin customization', async function () {
		const { sessionUri, pluginUri, clientId } = await createPluginSession('remove');
		const plugin = await pluginState(sessionUri, pluginUri);
		context.client.clearReceived();

		context.client.dispatch({
			channel: sessionUri,
			clientSeq: 10,
			action: { type: ActionType.SessionActiveClientRemoved, clientId },
		});
		await context.client.waitForNotification(n =>
			isActionNotification(n, 'session/activeClientRemoved')
			&& getActionEnvelope(n).channel === sessionUri,
			30_000,
		);
		await retry(async () => {
			const result = await context.client.call<SubscribeResult>('subscribe', { channel: sessionUri });
			const customizations = (result.snapshot!.state as SessionState).customizations ?? [];
			if (customizations.some(customization => customization.id === plugin.id)) {
				throw new Error('Plugin customization has not been removed');
			}
		}, 100, 100);
	});

	providerHostOnlyTest(context, 'unsubscribing an active client removes its provider customization', async function () {
		const clientId = `mcp-plugin-unsubscribe-${config.provider}`;
		const publisher = await context.connectClient();
		try {
			await publisher.call('initialize', {
				channel: ROOT_STATE_URI,
				protocolVersions: [PROTOCOL_VERSION],
				clientId,
			});
			const { sessionUri, pluginUri } = await createPluginSession('unsubscribe', { publisher, clientId });
			const plugin = await pluginState(sessionUri, pluginUri);
			context.client.clearReceived();

			publisher.notify('unsubscribe', { channel: sessionUri });
			await publisher.call('ping', { channel: ROOT_STATE_URI });
			await context.client.waitForNotification(n => {
				if (!isActionNotification(n, ActionType.SessionActiveClientRemoved)) {
					return false;
				}
				const envelope = getActionEnvelope(n);
				return envelope.channel === sessionUri
					&& (envelope.action as { readonly clientId: string }).clientId === clientId;
			}, 30_000);
			await retry(async () => {
				const result = await context.client.call<SubscribeResult>('subscribe', { channel: sessionUri });
				const state = result.snapshot!.state as SessionState;
				if (state.activeClients.some(client => client.clientId === clientId)) {
					throw new Error('Active client has not been removed');
				}
				if (state.customizations?.some(customization => customization.id === plugin.id)) {
					throw new Error('Plugin customization has not been removed');
				}
			}, 100, 100);
		} finally {
			publisher.close();
		}
	});

}
