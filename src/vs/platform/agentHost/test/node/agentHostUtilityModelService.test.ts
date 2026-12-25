/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { timeout } from '../../../../base/common/async.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { constObservable } from '../../../../base/common/observable.js';
import { mock, upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import type { ITelemetryData, ITelemetryService } from '../../../telemetry/common/telemetry.js';
import { NullTelemetryService, NullTelemetryServiceShape } from '../../../telemetry/common/telemetryUtils.js';
import { AgentModelSourceUnavailableError, COPILOT_CLI_AGENT_PROVIDER_ID, type IAgent, type IAgentChats, type IAgentModelInfo, type IAgentCompletionRequest, type IAgentCompletionResult } from '../../common/agent.js';
import type { IByokLmBridgeConnection, IByokLmChatRequest, IByokLmChatResult, IByokLmModelInfo } from '../../common/agentHostByokLm.js';
import { AgentHostByokModelsEnabledConfigKey, AgentHostByokUtilityModelDefaultConfigKey, AgentHostUtilitySmallModelConfigKey } from '../../common/agentHostSchema.js';
import { createAgentModelByokMeta } from '../../common/agentModelByokMeta.js';
import { buildDefaultChatUri, MessageKind, SessionStatus, TurnState } from '../../common/state/sessionState.js';
import { IAgentHostSessionStateStore } from '../../common/agentHostSessionStateStore.js';
import type { IAgentConfigurationService } from '../../node/agentConfigurationService.js';
import { AgentHostAuthenticationService } from '../../node/agentHostAuthenticationService.js';
import type { IAgentHostProviderService } from '../../node/agentHostProviderService.js';
import { AgentHostStateManager } from '../../node/agentHostStateManager.js';
import { AgentHostUtilityModelService, AgentHostUtilityModelUnavailableError } from '../../node/agentHostUtilityModelService.js';
import type { IByokLmBridgeRegistry } from '../../node/byokLmBridgeRegistry.js';
import type { IAgentHostGitHubTelemetryContext, TelemetryMeasurements, TelemetryProps } from '../../node/agentHostRestrictedTelemetry.js';
import { createTestChatOwnershipService } from './chatOwnershipTestUtils.js';

const SESSION = 'agent:/session';

const BYOK_MODELS: readonly IByokLmModelInfo[] = [
	{ vendor: 'ollama', id: 'llama3', modelIdentifier: 'ollama/llama3' },
	{ vendor: 'azure', id: 'gpt-5', modelIdentifier: 'azure/work/gpt-5' },
];

const AGENT_MODELS: readonly IAgentModelInfo[] = [
	{ provider: 'copilot', id: 'claude-sonnet-4.5', name: 'Claude Sonnet 4.5', supportsVision: false },
	{ provider: 'copilot', id: 'azure/work/gpt-5', name: 'GPT-5', supportsVision: false, _meta: createAgentModelByokMeta('azure/work/gpt-5') },
	{ provider: 'copilot', id: 'modelsource~abc/gpt-x', name: 'GPT X', supportsVision: false, modelSourceId: 'vscode.byok/copilotcli/customendpoint/Example', _meta: createAgentModelByokMeta('customendpoint/Example/gpt-x') },
];
const SOURCE_MODEL = 'modelsource~abc/gpt-x';
/** The model of a source that was removed: the catalog no longer lists it. */
const WITHDRAWN_SOURCE_MODEL = 'modelsource~def/gpt-y';

interface IScenario {
	readonly mainModel?: string;
	readonly utilitySmallModel?: string;
	readonly byokUtilityModelDefault?: string;
	readonly byokModelsEnabled?: boolean;
	/** Whether the host has a renderer BYOK bridge; `false` models a remote agent host. */
	readonly byokUtilityModelsSupported?: boolean;
	/** The model of the turn being served, passed by the caller. */
	readonly turnModel?: string;
	/** The model recorded on the chat's last completed turn. */
	readonly lastTurnModel?: string;
	/**
	 * Whether a renderer serves BYOK models. When `false`, the bridge has no
	 * serving connection and the Copilot agent's catalog drops BYOK models.
	 */
	readonly rendererConnected?: boolean;
	/** The session's agent provider id; defaults to the Copilot CLI provider. */
	readonly agentId?: string;
	readonly telemetryService?: ITelemetryService;
	/** Token usage the BYOK bridge reports. */
	readonly byokUsage?: IByokLmChatResult['usage'];
	/** Whether the agent can call {@link SOURCE_MODEL} at its source's endpoint now; defaults to `true`. */
	readonly sourceServable?: boolean;
	/** Token usage a model source completion reports. */
	readonly sourceUsage?: IAgentCompletionResult['usage'];
}

class RecordingTelemetryService extends NullTelemetryServiceShape {
	readonly events: { stream: 'microsoft' | 'github'; context?: IAgentHostGitHubTelemetryContext; name: string | undefined; data?: ITelemetryData | TelemetryProps; measurements?: TelemetryMeasurements }[] = [];

	override publicLog2(name?: string, data?: ITelemetryData): void {
		this.events.push({ stream: 'microsoft', name, data });
	}

	sendGHTelemetryEventForContext(context: IAgentHostGitHubTelemetryContext, name: string, properties?: TelemetryProps, measurements?: TelemetryMeasurements): void {
		this.events.push({ stream: 'github', context, name, data: properties, measurements });
	}
}

suite('AgentHostUtilityModelService', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	async function run(scenario: IScenario, includeInput = false): Promise<unknown> {
		const rootValues: Record<string, unknown> = {
			[AgentHostUtilitySmallModelConfigKey]: scenario.utilitySmallModel,
			[AgentHostByokUtilityModelDefaultConfigKey]: scenario.byokUtilityModelDefault,
			[AgentHostByokModelsEnabledConfigKey]: scenario.byokModelsEnabled,
		};
		const configurationService = new class extends mock<IAgentConfigurationService>() {
			override getRootValue(_schema: never, key: string) {
				return rootValues[key] as never;
			}
		}();
		const rendererConnected = scenario.rendererConnected ?? true;
		const byokRequests: Pick<IByokLmChatRequest, 'vendor' | 'modelId' | 'input' | 'modelOptions'>[] = [];
		const connection: IByokLmBridgeConnection = {
			chat: async request => {
				byokRequests.push({ vendor: request.vendor, modelId: request.modelId, input: request.input, modelOptions: request.modelOptions });
				return { output: [{ type: 'message', content: [{ type: 'text', text: 'byok ' }, { type: 'text', text: 'text' }] }], usage: scenario.byokUsage };
			},
			onDidChangeModels: Event.None,
			onDidDelta: Event.None,
		};
		const bridgeRegistry = upcastPartial<IByokLmBridgeRegistry>({
			getModels: () => rendererConnected ? BYOK_MODELS : [],
			getServingConnection: () => rendererConnected ? connection : undefined,
			onDidChangeModels: () => Disposable.None,
		});
		const sourceRequests: { model: string; request: IAgentCompletionRequest }[] = [];
		const agent = upcastPartial<IAgent>({
			id: scenario.agentId ?? COPILOT_CLI_AGENT_PROVIDER_ID,
			completeWithModelSource: async (model, request) => {
				if (model !== SOURCE_MODEL || scenario.sourceServable === false) {
					throw new AgentModelSourceUnavailableError('unavailable');
				}
				sourceRequests.push({ model, request });
				return { text: 'source text', usage: scenario.sourceUsage };
			},
			// The agent drops bridged BYOK models while no renderer serves them, and keeps its model sources' models.
			models: constObservable(rendererConnected ? AGENT_MODELS : AGENT_MODELS.filter(m => !m._meta || m.modelSourceId !== undefined)),
			chats: upcastPartial<IAgentChats>({
				getModel: () => scenario.mainModel ? { id: scenario.mainModel } : undefined,
			}),
		});
		const providerService = new class extends mock<IAgentHostProviderService>() {
			override getProviderForSession() { return agent; }
			override getProviderForChat() { return agent; }
			override getProviders() { return [agent]; }
		}();
		const authenticationService = disposables.add(new AgentHostAuthenticationService(new NullLogService()));
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		stateManager.createSession({
			resource: SESSION,
			provider: 'copilot',
			title: 'Session',
			status: SessionStatus.Idle,
			createdAt: new Date(1).toISOString(),
			modifiedAt: new Date(1).toISOString(),
			defaultChat: buildDefaultChatUri(SESSION),
		});
		if (scenario.lastTurnModel) {
			stateManager.seedDefaultChatTurns(SESSION, [{
				id: 'turn-1',
				message: { text: 'request', origin: { kind: MessageKind.User }, model: { id: scenario.lastTurnModel } },
				responseParts: [],
				usage: undefined,
				state: TurnState.Complete,
			}]);
		}
		const service = new AgentHostUtilityModelService(scenario.byokUtilityModelsSupported ?? true, configurationService, bridgeRegistry, providerService, stateManager, authenticationService, new NullLogService(), createTestChatOwnershipService(stateManager), new class extends mock<IAgentHostSessionStateStore>() { override peek() { return undefined; } }(), scenario.telemetryService ?? NullTelemetryService);

		let result: string;
		try {
			result = await service.chatCompletion({ session: SESSION, model: scenario.turnModel ? { id: scenario.turnModel } : undefined }, { messages: [{ role: 'system', content: 'rules' }, { role: 'user', content: 'request' }], maxTokens: 32, telemetry: { source: 'title' } });
		} catch (err) {
			result = err instanceof AgentHostUtilityModelUnavailableError ? `unavailable: ${err.reason}` : `error: ${err}`;
		}
		// Reports settle with the completion.
		await timeout(0);
		return includeInput
			? { result, byokRequests, sourceRequests }
			// Direct calls to a model source's model are listed as `source|<model>`.
			: { result, byokRequests: [...byokRequests.map(r => `${r.vendor}|${r.modelId}`), ...sourceRequests.map(r => `source|${r.model}`)] };
	}

	test('resolves the override, BYOK main agent default, and model source routes', async () => {
		const scenarios: Record<string, IScenario> = {
			plainMainModel: { mainModel: 'claude-sonnet-4.5' },
			noSelectedModel: {},
			byokOverride: { mainModel: 'claude-sonnet-4.5', utilitySmallModel: 'ollama/llama3' },
			byokOverrideInGroup: { utilitySmallModel: 'azure/gpt-5' },
			unknownOverrideFallsBack: { utilitySmallModel: 'ollama/missing' },
			copilotVendorOverrideFallsBack: { utilitySmallModel: 'copilot/gpt-4.1' },
			malformedOverrideFallsBack: { utilitySmallModel: 'llama3' },
			overrideWithByokDisabled: { utilitySmallModel: 'ollama/llama3', byokModelsEnabled: false },
			byokMainDefaultsToMainAgent: { mainModel: 'azure/work/gpt-5' },
			byokMainMainAgent: { mainModel: 'azure/work/gpt-5', byokUtilityModelDefault: 'mainAgent' },
			byokMainNone: { mainModel: 'azure/work/gpt-5', byokUtilityModelDefault: 'none' },
			byokMainNoneWithOverride: { mainModel: 'azure/work/gpt-5', byokUtilityModelDefault: 'none', utilitySmallModel: 'ollama/llama3' },
			byokMainMainAgentWithByokDisabled: { mainModel: 'azure/work/gpt-5', byokUtilityModelDefault: 'mainAgent', byokModelsEnabled: false },
			noneDefaultWithoutByokMainModel: { mainModel: 'claude-sonnet-4.5', byokUtilityModelDefault: 'none' },
			remoteIgnoresOverride: { utilitySmallModel: 'ollama/llama3', byokUtilityModelsSupported: false },
			remoteIgnoresByokDefault: { mainModel: 'azure/work/gpt-5', byokUtilityModelDefault: 'none', byokUtilityModelsSupported: false },
			turnModelPrecedesChatSelection: { mainModel: 'claude-sonnet-4.5', turnModel: 'azure/work/gpt-5', byokUtilityModelDefault: 'none' },
			nonResidentChatUsesLastTurnModel: { lastTurnModel: 'azure/work/gpt-5', byokUtilityModelDefault: 'none' },
			chatSelectionPrecedesLastTurnModel: { mainModel: 'claude-sonnet-4.5', lastTurnModel: 'azure/work/gpt-5', byokUtilityModelDefault: 'none' },
			disconnectedPlainMainModel: { mainModel: 'claude-sonnet-4.5', rendererConnected: false },
			disconnectedByokMainDefault: { mainModel: 'azure/work/gpt-5', rendererConnected: false },
			disconnectedByokMainMainAgent: { mainModel: 'azure/work/gpt-5', byokUtilityModelDefault: 'mainAgent', rendererConnected: false },
			disconnectedByokMainNone: { mainModel: 'azure/work/gpt-5', byokUtilityModelDefault: 'none', rendererConnected: false },
			disconnectedRestoredByokTurn: { lastTurnModel: 'azure/work/gpt-5', rendererConnected: false },
			disconnectedByokOverride: { mainModel: 'claude-sonnet-4.5', utilitySmallModel: 'ollama/llama3', rendererConnected: false },
			disconnectedCopilotVendorOverrideFallsBack: { utilitySmallModel: 'copilot/gpt-4.1', rendererConnected: false },
			disconnectedOverrideWithByokDisabled: { utilitySmallModel: 'ollama/llama3', byokModelsEnabled: false, rendererConnected: false },
			disconnectedOtherProviderSlashId: { mainModel: 'org/model', agentId: 'codex', rendererConnected: false },
			// A registered model source's model is the user's own, and the agent calls it directly.
			sourceMainDefaultsToMainAgent: { mainModel: SOURCE_MODEL },
			sourceMainNone: { mainModel: SOURCE_MODEL, byokUtilityModelDefault: 'none' },
			sourceMainMainAgent: { mainModel: SOURCE_MODEL, byokUtilityModelDefault: 'mainAgent' },
			remoteSourceMainMainAgent: { mainModel: SOURCE_MODEL, byokUtilityModelDefault: 'mainAgent', byokUtilityModelsSupported: false },
			disconnectedSourceMainMainAgent: { mainModel: SOURCE_MODEL, byokUtilityModelDefault: 'mainAgent', rendererConnected: false },
			// While the source can't serve its model, the bridge serves the window's copy of it.
			unservableSourceMainMainAgent: { mainModel: SOURCE_MODEL, byokUtilityModelDefault: 'mainAgent', sourceServable: false },
			disconnectedUnservableSourceMainMainAgent: { mainModel: SOURCE_MODEL, byokUtilityModelDefault: 'mainAgent', sourceServable: false, rendererConnected: false },
			remoteUnservableSourceMainMainAgent: { mainModel: SOURCE_MODEL, byokUtilityModelDefault: 'mainAgent', sourceServable: false, byokUtilityModelsSupported: false },
			// A chat saved on the bridged copy, which the bridge stopped listing, uses the source's model.
			bridgedCopyOfSourceMainMainAgent: { mainModel: 'customendpoint/Example/gpt-x', byokUtilityModelDefault: 'mainAgent' },
			bridgedCopyOfSourceMainDefault: { mainModel: 'customendpoint/Example/gpt-x' },
			// The bridge doesn't list a model a source serves, so an override naming it resolves to the source's model.
			sourceOverride: { mainModel: 'claude-sonnet-4.5', utilitySmallModel: 'customendpoint/gpt-x' },
			disconnectedSourceOverride: { utilitySmallModel: 'customendpoint/gpt-x', rendererConnected: false },
			unservableSourceOverride: { utilitySmallModel: 'customendpoint/gpt-x', sourceServable: false },
			sourceOverrideWithByokDisabled: { utilitySmallModel: 'customendpoint/gpt-x', byokModelsEnabled: false },
			remoteIgnoresSourceOverride: { utilitySmallModel: 'customendpoint/gpt-x', byokUtilityModelsSupported: false },
			sourceMainNoneWithOverride: { mainModel: SOURCE_MODEL, byokUtilityModelDefault: 'none', utilitySmallModel: 'ollama/llama3' },
			remoteSourceMainNone: { mainModel: SOURCE_MODEL, byokUtilityModelDefault: 'none', byokUtilityModelsSupported: false },
			// The agent calls a source's model without a renderer.
			disconnectedSourceMainDefault: { mainModel: SOURCE_MODEL, rendererConnected: false },
			withdrawnSourceMainNone: { mainModel: WITHDRAWN_SOURCE_MODEL, byokUtilityModelDefault: 'none' },
			remoteWithdrawnSourceMainNone: { mainModel: WITHDRAWN_SOURCE_MODEL, byokUtilityModelDefault: 'none', byokUtilityModelsSupported: false },
			remoteWithdrawnSourceMainMainAgent: { mainModel: WITHDRAWN_SOURCE_MODEL, byokUtilityModelDefault: 'mainAgent', byokUtilityModelsSupported: false },
			remoteWithdrawnSourceMainDefault: { mainModel: WITHDRAWN_SOURCE_MODEL, byokUtilityModelsSupported: false },
		};
		const results: Record<string, unknown> = {};
		for (const [name, scenario] of Object.entries(scenarios)) {
			results[name] = await run(scenario);
		}

		const direct = { result: 'source text', byokRequests: [`source|${SOURCE_MODEL}`] };
		const bridgedCopy = { result: 'byok text', byokRequests: ['customendpoint|Example/gpt-x'] };
		const byokUnavailable = { result: 'unavailable: byokModelUnavailable', byokRequests: [] };
		const notConfigured = { result: 'unavailable: notConfigured', byokRequests: [] };
		// The `mainAgent` default routes utility work to the first served BYOK model.
		const byokDefault = { result: 'byok text', byokRequests: ['ollama|llama3'] };
		const byokMain = { result: 'byok text', byokRequests: ['azure|work/gpt-5'] };
		assert.deepStrictEqual(results, {
			plainMainModel: byokDefault,
			noSelectedModel: byokDefault,
			byokOverride: { result: 'byok text', byokRequests: ['ollama|llama3'] },
			byokOverrideInGroup: { result: 'byok text', byokRequests: ['azure|work/gpt-5'] },
			unknownOverrideFallsBack: byokDefault,
			copilotVendorOverrideFallsBack: byokDefault,
			malformedOverrideFallsBack: byokDefault,
			overrideWithByokDisabled: notConfigured,
			byokMainDefaultsToMainAgent: byokMain,
			byokMainMainAgent: byokMain,
			byokMainNone: notConfigured,
			byokMainNoneWithOverride: { result: 'byok text', byokRequests: ['ollama|llama3'] },
			byokMainMainAgentWithByokDisabled: byokUnavailable,
			noneDefaultWithoutByokMainModel: notConfigured,
			remoteIgnoresOverride: notConfigured,
			remoteIgnoresByokDefault: notConfigured,
			turnModelPrecedesChatSelection: notConfigured,
			nonResidentChatUsesLastTurnModel: notConfigured,
			chatSelectionPrecedesLastTurnModel: notConfigured,
			disconnectedPlainMainModel: notConfigured,
			disconnectedByokMainDefault: byokUnavailable,
			disconnectedByokMainMainAgent: byokUnavailable,
			disconnectedByokMainNone: notConfigured,
			disconnectedRestoredByokTurn: byokUnavailable,
			disconnectedByokOverride: byokUnavailable,
			disconnectedCopilotVendorOverrideFallsBack: notConfigured,
			disconnectedOverrideWithByokDisabled: notConfigured,
			disconnectedOtherProviderSlashId: notConfigured,
			sourceMainDefaultsToMainAgent: direct,
			sourceMainNone: notConfigured,
			sourceMainMainAgent: direct,
			remoteSourceMainMainAgent: direct,
			disconnectedSourceMainMainAgent: direct,
			unservableSourceMainMainAgent: bridgedCopy,
			disconnectedUnservableSourceMainMainAgent: byokUnavailable,
			remoteUnservableSourceMainMainAgent: byokUnavailable,
			bridgedCopyOfSourceMainMainAgent: direct,
			bridgedCopyOfSourceMainDefault: direct,
			sourceOverride: direct,
			disconnectedSourceOverride: direct,
			unservableSourceOverride: bridgedCopy,
			sourceOverrideWithByokDisabled: notConfigured,
			remoteIgnoresSourceOverride: notConfigured,
			sourceMainNoneWithOverride: { result: 'byok text', byokRequests: ['ollama|llama3'] },
			remoteSourceMainNone: notConfigured,
			disconnectedSourceMainDefault: direct,
			withdrawnSourceMainNone: notConfigured,
			remoteWithdrawnSourceMainNone: notConfigured,
			remoteWithdrawnSourceMainMainAgent: byokUnavailable,
			remoteWithdrawnSourceMainDefault: byokUnavailable,
		});
	});

	test('forwards the utility messages and inference options to the BYOK bridge', async () => {
		const result = await run({ utilitySmallModel: 'ollama/llama3' }, true);
		assert.deepStrictEqual(result, {
			result: 'byok text',
			byokRequests: [{
				vendor: 'ollama',
				modelId: 'llama3',
				input: [
					{ type: 'message', role: 'system', content: [{ type: 'text', text: 'rules' }] },
					{ type: 'message', role: 'user', content: [{ type: 'text', text: 'request' }] },
				],
				modelOptions: { temperature: 0.1, top_p: 1, max_tokens: 32 },
			}],
			sourceRequests: [],
		});
	});

	test('forwards the utility messages and output cap to a model source completion', async () => {
		const result = await run({ mainModel: SOURCE_MODEL, byokUtilityModelDefault: 'mainAgent' }, true);
		assert.deepStrictEqual(result, {
			result: 'source text',
			byokRequests: [],
			sourceRequests: [{ model: SOURCE_MODEL, request: { system: 'rules', prompt: 'request', maxOutputTokens: 32 } }],
		});
	});

	test('attributes utility calls to the session and reports them on the Microsoft stream only', async () => {
		const clock = sinon.useFakeTimers({ now: 1_000_000, toFake: ['Date'] });
		try {
			const telemetryService = new RecordingTelemetryService();
			await run({ utilitySmallModel: 'ollama/llama3', telemetryService, byokUsage: { inputTokens: 20, outputTokens: 5, reasoningTokens: 2 } });
			await run({ utilitySmallModel: 'ollama/llama3', rendererConnected: false, telemetryService });
			await run({ mainModel: SOURCE_MODEL, byokUtilityModelDefault: 'mainAgent', sourceUsage: { inputTokens: 20, outputTokens: 5, reasoningTokens: 2 }, telemetryService });
			await run({ mainModel: SOURCE_MODEL, byokUtilityModelDefault: 'mainAgent', sourceServable: false, byokUtilityModelsSupported: false, telemetryService });
			await run({ byokUtilityModelDefault: 'none', telemetryService });

			const properties = { source: 'title', initiatorType: 'agent', requestKind: 'conversation-background' };
			const byokSuccess = { ...properties, outcome: 'success' };
			const byokMeasurements = { isBYOK: 1, promptTokenCount: 20, completionTokens: 5, tokenCount: 25, reasoningTokens: 2, timeToComplete: 0 };
			const byokReport = { stream: 'microsoft', name: 'agentHost.utilityModelCall', data: { ...byokSuccess, ...byokMeasurements, agentSessionId: 'session', model: 'byokModel' } };
			assert.deepStrictEqual({ events: telemetryService.events }, {
				// A disconnected BYOK bridge, a source that can't serve its model, and an
				// unconfigured utility model reach no model and report nothing. Utility
				// calls never reach a GitHub telemetry stream.
				events: [byokReport, byokReport],
			});
		} finally {
			clock.restore();
		}
	});
});
