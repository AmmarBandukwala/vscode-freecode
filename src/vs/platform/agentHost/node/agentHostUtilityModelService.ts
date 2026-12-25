/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceCancellationError } from '../../../base/common/async.js';
import { CancellationToken } from '../../../base/common/cancellation.js';
import { Lazy } from '../../../base/common/lazy.js';
import { isDefined } from '../../../base/common/types.js';
import { URI } from '../../../base/common/uri.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { ILogService } from '../../log/common/log.js';
import { ITelemetryService } from '../../telemetry/common/telemetry.js';
import { AgentModelSourceUnavailableError, AgentSession, COPILOT_CLI_AGENT_PROVIDER_ID, type IAgent, type IAgentCompletionRequest, type IAgentModelInfo } from '../common/agent.js';
import { getByokLmAgentModelId, getByokLmSelectionModelId, IByokLmChatRequest, IByokLmChatResult, IByokLmModelInfo, isByokLmAgentModelId, resolveByokLmEnablement } from '../common/agentHostByokLm.js';
import { AgentHostByokModelsEnabledConfigKey, AgentHostByokUtilityModelDefault, AgentHostByokUtilityModelDefaultConfigKey, AgentHostUtilitySmallModelConfigKey, platformRootSchema } from '../common/agentHostSchema.js';
import { readAgentModelByokIdentifier } from '../common/agentModelByokMeta.js';
import { parseByokModelSourceId } from '../common/byokModelSource.js';
import { readUsageInfoMeta } from '../common/meta/agentUsageMeta.js';
import { isModelRouterModelId } from '../common/modelRouter.js';
import { isAhpChatChannel, type ModelSelection, type URI as ProtocolURI } from '../common/state/sessionState.js';
import { IAgentHostSessionStateStore } from '../common/agentHostSessionStateStore.js';
import { createAgentChatContext } from './agentChatContext.js';
import { IAgentConfigurationService } from './agentConfigurationService.js';
import { IAgentHostAuthenticationService } from './agentHostAuthenticationService.js';
import { IAgentHostProviderService } from './agentHostProviderService.js';
import { AgentHostStateManager, IAgentHostStateManager } from './agentHostStateManager.js';
import { IByokLmBridgeRegistry } from './byokLmBridgeRegistry.js';
import { isModelSourceModelId } from './copilot/copilotModelSources.js';
import { getUtilityModelCallFailureOutcome, reportUtilityModelCall, type IAgentHostUtilityModelCallReport, type IAgentHostUtilityModelCallTelemetryContext } from './shared/utilityModelCallTelemetry.js';
import { IAgentHostChatOwnershipService } from './agentHostChatOwnershipService.js';

/** LM API vendor of Copilot models; an override naming it is not a BYOK model. */
const COPILOT_VENDOR = 'copilot';

/** One chat message of a {@link IUtilityModelChatCompletionRequest}. */
export interface IUtilityModelChatMessage {
	readonly role: 'system' | 'user' | 'assistant';
	readonly content: string;
}

/**
 * A utility request: system messages with the rules, then one user message.
 * Callers own the prompt; the service returns the assistant text.
 *
 * `temperature` and `maxTokens` apply only to BYOK models on the renderer
 * bridge: the runtime chooses the temperature of a session's requests, and a
 * model source's endpoint has no output cap.
 *
 * `telemetry` attributes the call in the `agentHost.utilityModelCall` event.
 */
export interface IUtilityModelChatCompletionRequest {
	readonly messages: readonly IUtilityModelChatMessage[];
	readonly temperature?: number;
	readonly maxTokens?: number;
	readonly telemetry: IAgentHostUtilityModelCallTelemetryContext;
}

/**
 * Default `temperature` of utility requests on the BYOK bridge, matching the
 * small, fast utility requests' usual low temperature.
 */
export const UTILITY_DEFAULT_TEMPERATURE = 0.1;

/** Default `top_p` of utility requests on the BYOK bridge. */
export const UTILITY_DEFAULT_TOP_P = 1;

/**
 * A utility request as a completion takes it: one user message after the system messages, or `undefined` for any
 * other shape. A completion can't replay an assistant message, which no utility request sends.
 */
export function toUtilityCompletionRequest(request: IUtilityModelChatCompletionRequest): IAgentCompletionRequest | undefined {
	const prompts = request.messages.filter(message => message.role !== 'system');
	if (prompts.length !== 1 || prompts[0].role !== 'user') {
		return undefined;
	}
	return {
		system: request.messages.filter(message => message.role === 'system').map(message => message.content).join('\n\n'),
		prompt: prompts[0].content,
		...(request.maxTokens !== undefined ? { maxOutputTokens: request.maxTokens } : {}),
	};
}

/** The session, and optionally the chat, whose selected main agent model a utility request serves. */
export interface IAgentHostUtilityModelContext {
	readonly session: ProtocolURI;
	/** Defaults to the session's default chat. */
	readonly chat?: ProtocolURI;
	/**
	 * The model selected for the turn being served, when the caller runs before
	 * the provider has applied it (for example, titling a turn at admission).
	 */
	readonly model?: ModelSelection;
}

export const enum AgentHostUtilityModelUnavailableReason {
	/** No utility model is configured or served. */
	NotConfigured = 'notConfigured',
	/**
	 * A BYOK model is selected (as the main agent model or the utility model
	 * override) but cannot be reached, for example because the renderer that
	 * serves BYOK models is disconnected.
	 */
	ByokModelUnavailable = 'byokModelUnavailable',
}

/** Thrown when no utility model can serve a request; callers map {@link reason} to user-facing text. */
export class AgentHostUtilityModelUnavailableError extends Error {
	constructor(readonly reason: AgentHostUtilityModelUnavailableReason) {
		super(`No utility model is available: ${reason}`);
		this.name = 'AgentHostUtilityModelUnavailableError';
	}
}

export const IAgentHostUtilityModelService = createDecorator<IAgentHostUtilityModelService>('agentHostUtilityModelService');

export interface IAgentHostUtilityModelRequestOptions {
	readonly cancellationToken?: CancellationToken;
}

/**
 * Runs the host's small utility completions (titles, pull request text) on the
 * model the user configured:
 *
 * 1. A resolvable BYOK `utilitySmallModel` override.
 * 2. When the chat's selected main agent model is BYOK or comes from a registered
 *    model source, `byokUtilityModelDefault`: the main agent model, or no model.
 * 3. With the `mainAgent` default (the default), the first BYOK model a renderer
 *    serves, so utility work stays on the user's own models.
 *
 * A BYOK model that a registered model source serves is called directly, in
 * a short-lived runtime session on the source's endpoint (see
 * {@link IAgent.completeWithModelSource}); other BYOK models go through the
 * renderer BYOK bridge, which also serves a source's model while the source
 * can't.
 *
 * Only an agent host with a renderer BYOK bridge (the local utility-process
 * host) honors step 1, and step 2 for bridged models. Remote hosts ignore the
 * utility model root config, even when a client writes it, unless the chat's
 * main agent model comes from a registered model source, where step 2 applies.
 *
 * When no route resolves, the request fails with
 * {@link AgentHostUtilityModelUnavailableReason.NotConfigured}: utility work
 * never reaches a cloud account.
 */
export interface IAgentHostUtilityModelService {
	readonly _serviceBrand: undefined;

	/**
	 * Returns the assistant text for `request`.
	 *
	 * @throws {@link AgentHostUtilityModelUnavailableError} when no utility model is available.
	 */
	chatCompletion(context: IAgentHostUtilityModelContext, request: IUtilityModelChatCompletionRequest, options?: IAgentHostUtilityModelRequestOptions): Promise<string>;
}

/** A BYOK model as the renderer BYOK bridge addresses it. */
interface IBridgeModel {
	readonly vendor: string;
	readonly modelId: string;
}

type UtilityModelRoute =
	| { readonly kind: 'byok' } & IBridgeModel
	| {
		readonly kind: 'modelSource';
		readonly agent: IAgent;
		/** The model's id in the agent's catalog. */
		readonly modelId: string;
		/** The same model on the bridge, which serves it while its source can't. */
		readonly bridgeModel: IBridgeModel | undefined;
	};

/** The agent's model of a registered model source and the window language model it is a copy of. */
interface IModelSourceModel {
	readonly agent: IAgent;
	readonly model: IAgentModelInfo;
	readonly modelSourceId: string;
	/** The model's id on the bridge, `<vendor>/[<group>/]<id>`. */
	readonly identifier: string | undefined;
}

/** The main agent model of a utility request's chat, and its catalog entry when the agent lists it. */
interface IMainAgentModel {
	readonly agent: IAgent;
	readonly selection: ModelSelection;
	readonly model: IAgentModelInfo | undefined;
}

export class AgentHostUtilityModelService implements IAgentHostUtilityModelService {

	declare readonly _serviceBrand: undefined;

	constructor(
		private readonly _byokUtilityModelsSupported: boolean,
		@IAgentConfigurationService private readonly _configurationService: IAgentConfigurationService,
		@IByokLmBridgeRegistry private readonly _byokBridgeRegistry: IByokLmBridgeRegistry,
		@IAgentHostProviderService private readonly _providerService: IAgentHostProviderService,
		@IAgentHostStateManager private readonly _stateManager: AgentHostStateManager,
		@IAgentHostAuthenticationService private readonly _authenticationService: IAgentHostAuthenticationService,
		@ILogService private readonly _logService: ILogService,
		@IAgentHostChatOwnershipService private readonly _chatOwnership: IAgentHostChatOwnershipService,
		@IAgentHostSessionStateStore private readonly _sessionStateStore: IAgentHostSessionStateStore,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
	) { }

	async chatCompletion(context: IAgentHostUtilityModelContext, request: IUtilityModelChatCompletionRequest, options?: IAgentHostUtilityModelRequestOptions): Promise<string> {
		const { cancellationToken = CancellationToken.None } = options ?? {};
		const route = this._resolveRoute(context);
		const attributedRequest: IUtilityModelChatCompletionRequest = { ...request, telemetry: { ...request.telemetry, agentSessionId: AgentSession.id(context.session) } };
		if (route.kind === 'modelSource') {
			return this._modelSourceChatCompletion(context, route, attributedRequest, cancellationToken);
		}
		return this._byokChatCompletion(context, route.vendor, route.modelId, attributedRequest, cancellationToken);
	}

	private _resolveRoute(context: IAgentHostUtilityModelContext): UtilityModelRoute {
		const mainAgent = new Lazy(() => this._resolveMainAgentModel(context));
		const route = (this._byokUtilityModelsSupported ? this._resolveByokRoute(mainAgent) : undefined)
			?? this._resolveModelSourceRoute(mainAgent.value)
			?? this._resolveByokDefaultRoute();
		if (!route) {
			this._logService.debug('[AgentHostUtilityModelService] No BYOK or model source utility model is served.');
			throw new AgentHostUtilityModelUnavailableError(AgentHostUtilityModelUnavailableReason.NotConfigured);
		}
		return route;
	}

	/**
	 * The default utility route for a chat whose main agent model reaches no model of its own: the first BYOK
	 * model a renderer serves, while `byokUtilityModelDefault` is its `mainAgent` default. This keeps utility
	 * work on the user's own models.
	 */
	private _resolveByokDefaultRoute(): UtilityModelRoute | undefined {
		if (!this._byokUtilityModelsSupported || this._byokUtilityModelDefault() !== 'mainAgent') {
			return undefined;
		}
		const byokModels = this._byokModels();
		if (!byokModels?.length || !this._byokBridgeRegistry.getServingConnection()) {
			return undefined;
		}
		const model = byokModels[0];
		return { kind: 'byok', vendor: model.vendor, modelId: getByokLmSelectionModelId(model) };
	}

	/**
	 * Resolves the route of a chat whose main agent model comes from a registered model source, or `undefined` to
	 * fall through to the default BYOK route. Like a BYOK model, the model is the user's own, so
	 * `byokUtilityModelDefault` applies.
	 */
	private _resolveModelSourceRoute(mainAgent: IMainAgentModel | undefined): UtilityModelRoute | undefined {
		if (!mainAgent || !isModelSourceSelection(mainAgent.agent, mainAgent.selection, mainAgent.model)) {
			return undefined;
		}
		switch (this._byokUtilityModelDefault()) {
			case 'none':
				throw new AgentHostUtilityModelUnavailableError(AgentHostUtilityModelUnavailableReason.NotConfigured);
			case 'mainAgent':
				return { kind: 'modelSource', agent: mainAgent.agent, modelId: mainAgent.selection.id, bridgeModel: toBridgeModel(mainAgent.model && readAgentModelByokIdentifier(mainAgent.model)) };
		}
	}

	/** Resolves a BYOK route, or `undefined` to fall through to the default BYOK route. */
	private _resolveByokRoute(mainAgent: Lazy<IMainAgentModel | undefined>): UtilityModelRoute | undefined {
		const byokModels = this._byokModels();
		const rendererConnected = this._byokBridgeRegistry.getServingConnection() !== undefined;
		const override = this._resolveOverride(byokModels, rendererConnected);
		if (override) {
			return override;
		}

		const mainAgentModel = this._resolveByokMainAgentModel(mainAgent.value);
		if (mainAgentModel) {
			const byokDefault = this._byokUtilityModelDefault();
			if (byokDefault === 'none') {
				throw new AgentHostUtilityModelUnavailableError(AgentHostUtilityModelUnavailableReason.NotConfigured);
			}
			// A chat saved on a bridged model keeps its id after a model source starts serving the model.
			const copy = byokDefault === 'mainAgent' ? this._findModelSourceModels(candidate => candidate.agent === mainAgent.value?.agent && candidate.identifier === mainAgentModel)[0] : undefined;
			if (copy) {
				return { kind: 'modelSource', agent: copy.agent, modelId: copy.model.id, bridgeModel: toBridgeModel(mainAgentModel) };
			}
			if (!rendererConnected) {
				this._logService.trace(`[AgentHostUtilityModelService] BYOK main agent model '${mainAgentModel}' is selected but no renderer serves BYOK models.`);
				throw new AgentHostUtilityModelUnavailableError(AgentHostUtilityModelUnavailableReason.ByokModelUnavailable);
			}
			const model = byokModels?.find(m => getByokLmAgentModelId(m) === mainAgentModel);
			if (!model) {
				throw new AgentHostUtilityModelUnavailableError(AgentHostUtilityModelUnavailableReason.ByokModelUnavailable);
			}
			return { kind: 'byok', vendor: model.vendor, modelId: getByokLmSelectionModelId(model) };
		}
		return undefined;
	}

	/** The renderer's BYOK models, or `undefined` when BYOK is disabled for the agent host. */
	private _byokModels(): readonly IByokLmModelInfo[] | undefined {
		const { enabled } = resolveByokLmEnablement(this._configurationService.getRootValue(platformRootSchema, AgentHostByokModelsEnabledConfigKey));
		return enabled ? this._byokBridgeRegistry.getModels() : undefined;
	}

	/**
	 * Resolves a `${vendor}/${id}` override to exactly one BYOK model, which the
	 * renderer serves or a registered model source serves directly. An override
	 * that is unresolvable while the renderer serves BYOK models, or ambiguous,
	 * falls back to the default behavior. Overrides naming the Copilot vendor
	 * fall back too: the host runs no Copilot utility model. A BYOK override
	 * that no model source serves while no renderer serves BYOK models fails
	 * closed.
	 */
	private _resolveOverride(byokModels: readonly IByokLmModelInfo[] | undefined, rendererConnected: boolean): UtilityModelRoute | undefined {
		const raw = this._configurationService.getRootValue(platformRootSchema, AgentHostUtilitySmallModelConfigKey);
		if (!raw) {
			return undefined;
		}
		const slashIndex = raw.indexOf('/');
		if (slashIndex <= 0 || slashIndex >= raw.length - 1) {
			this._logService.warn(`[AgentHostUtilityModelService] Ignoring malformed utility model override '${raw}' (expected '\${vendor}/\${id}').`);
			return undefined;
		}
		const vendor = raw.substring(0, slashIndex);
		const id = raw.substring(slashIndex + 1);
		if (vendor === COPILOT_VENDOR || !byokModels) {
			return undefined;
		}
		// The bridge doesn't list the models that the local agent host's model sources serve.
		const sourceModels = this._findModelSourceModels(candidate => {
			const group = parseByokModelSourceId(candidate.modelSourceId)?.group;
			return group !== undefined && candidate.identifier === `${vendor}/${group}/${id}`;
		});
		if (!rendererConnected && !sourceModels.length) {
			this._logService.trace(`[AgentHostUtilityModelService] Utility model override '${raw}' is a BYOK model but neither a model source nor a renderer serves it.`);
			throw new AgentHostUtilityModelUnavailableError(AgentHostUtilityModelUnavailableReason.ByokModelUnavailable);
		}
		// A source's model and the bridge's copy of it share the window identifier, `<vendor>/[<group>/]<id>`.
		const identifiers = new Set([
			...byokModels.filter(m => m.vendor === vendor && m.id === id).map(getByokLmAgentModelId),
			...sourceModels.map(candidate => candidate.identifier).filter(isDefined),
		]);
		if (identifiers.size !== 1) {
			if (!rendererConnected) {
				throw new AgentHostUtilityModelUnavailableError(AgentHostUtilityModelUnavailableReason.ByokModelUnavailable);
			}
			this._logService.trace(`[AgentHostUtilityModelService] Utility model override '${raw}' matched ${identifiers.size} BYOK models; using the default behavior.`);
			return undefined;
		}
		const [identifier] = identifiers;
		const bridgeModel: IBridgeModel = { vendor, modelId: identifier.slice(vendor.length + 1) };
		const sourceModel = sourceModels[0];
		return sourceModel ? { kind: 'modelSource', agent: sourceModel.agent, modelId: sourceModel.model.id, bridgeModel } : { kind: 'byok', ...bridgeModel };
	}

	/** The models of registered model sources in the agents' catalogs that match `predicate`. */
	private _findModelSourceModels(predicate: (candidate: IModelSourceModel) => boolean): IModelSourceModel[] {
		return this._providerService.getProviders().flatMap(agent => agent.models.get()
			.flatMap((model): IModelSourceModel[] => model.modelSourceId !== undefined ? [{ agent, model, modelSourceId: model.modelSourceId, identifier: readAgentModelByokIdentifier(model) }] : [])
			.filter(predicate));
	}

	/** The agent model id of the chat's selected main agent model when it is a bridged BYOK model. */
	private _resolveByokMainAgentModel(mainAgent: IMainAgentModel | undefined): string | undefined {
		if (!mainAgent) {
			return undefined;
		}
		const { agent, selection, model } = mainAgent;
		// A registered model source's model carries the identifier of its bridged copy, but the agent calls it directly.
		if (isModelSourceSelection(agent, selection, model)) {
			return undefined;
		}
		if (model) {
			return readAgentModelByokIdentifier(model) !== undefined ? model.id : undefined;
		}
		// The Copilot agent drops BYOK models from its catalog while no renderer
		// serves them, but the chat keeps its selection; recognize it by its id.
		return agent.id === COPILOT_CLI_AGENT_PROVIDER_ID && isByokLmAgentModelId(selection.id) ? selection.id : undefined;
	}

	/** The chat's selected main agent model, and its catalog entry when the agent lists it. */
	private _resolveMainAgentModel(context: IAgentHostUtilityModelContext): IMainAgentModel | undefined {
		const chat = context.chat && isAhpChatChannel(context.chat) ? context.chat : this._chatOwnership.getDefaultChat(context.session);
		if (chat === undefined) {
			return undefined;
		}
		const agent = this._providerService.getProviderForChat(context.session, chat);
		if (!agent) {
			return undefined;
		}
		const state = this._stateManager.getChatState(chat) ?? (this._chatOwnership.isDefaultChat(context.session, chat) ? this._stateManager.getSessionState(context.session) : undefined);
		// Prefer the model of the turn being served: the provider applies a turn's
		// model after admission, and a chat that is not resident has no selection.
		// A model router is not a model; use its pick, or else the chat's applied model.
		const concrete = (candidate: ModelSelection | undefined) => candidate && !isModelRouterModelId(candidate.id) ? candidate : undefined;
		const routedModel = readUsageInfoMeta(state?.activeTurn?.usage).modelRouted?.chosenModel;
		const selection = concrete(context.model)
			?? (routedModel !== undefined ? { id: routedModel } : undefined)
			?? concrete(state?.activeTurn?.message.model)
			?? agent.chats.getModel?.(URI.parse(chat), createAgentChatContext(this._stateManager, this._authenticationService, context.session, chat, this._chatOwnership.resolveChatStorageResource(context.session, chat), this._sessionStateStore.peek(URI.parse(context.session))))
			?? concrete(state?.turns.at(-1)?.message.model);
		if (!selection) {
			return undefined;
		}
		return { agent, selection, model: agent.models.get().find(m => m.id === selection.id) };
	}

	private _byokUtilityModelDefault(): AgentHostByokUtilityModelDefault {
		return this._configurationService.getRootValue(platformRootSchema, AgentHostByokUtilityModelDefaultConfigKey) ?? 'mainAgent';
	}

	/**
	 * Runs a utility request on a registered model source's model, at the source's endpoint. While the source can't
	 * serve the model, or a direct completion can't take the request, the bridge serves it instead.
	 */
	private async _modelSourceChatCompletion(context: IAgentHostUtilityModelContext, route: Extract<UtilityModelRoute, { readonly kind: 'modelSource' }>, request: IUtilityModelChatCompletionRequest, cancellationToken: CancellationToken): Promise<string> {
		const { agent, modelId } = route;
		const completionRequest = toUtilityCompletionRequest(request);
		if (completionRequest && agent.completeWithModelSource) {
			try {
				return await this._reportByokChatCompletion(context, request, modelId, cancellationToken, () => agent.completeWithModelSource!(modelId, completionRequest, cancellationToken));
			} catch (error) {
				if (!(error instanceof AgentModelSourceUnavailableError)) {
					throw error;
				}
				this._logService.trace(`[AgentHostUtilityModelService] The model source of '${modelId}' can't serve it: ${error.message}`);
			}
		}
		if (route.bridgeModel && this._byokUtilityModelsSupported && this._byokModels() && this._byokBridgeRegistry.getServingConnection()) {
			return this._byokChatCompletion(context, route.bridgeModel.vendor, route.bridgeModel.modelId, request, cancellationToken);
		}
		this._logService.trace(`[AgentHostUtilityModelService] Neither a model source nor a renderer serves '${modelId}'.`);
		throw new AgentHostUtilityModelUnavailableError(AgentHostUtilityModelUnavailableReason.ByokModelUnavailable);
	}

	private async _byokChatCompletion(context: IAgentHostUtilityModelContext, vendor: string, modelId: string, request: IUtilityModelChatCompletionRequest, cancellationToken: CancellationToken): Promise<string> {
		// Same keys as the Responses translation, with a low temperature for utility requests.
		const modelOptions: Record<string, unknown> = {
			temperature: request.temperature ?? UTILITY_DEFAULT_TEMPERATURE,
			top_p: UTILITY_DEFAULT_TOP_P,
			...(request.maxTokens !== undefined ? { max_tokens: request.maxTokens } : {}),
		};
		const connection = this._byokBridgeRegistry.getServingConnection();
		if (!connection) {
			throw new AgentHostUtilityModelUnavailableError(AgentHostUtilityModelUnavailableReason.ByokModelUnavailable);
		}
		const bridgeRequest: IByokLmChatRequest = {
			vendor,
			modelId,
			input: request.messages.map(message => ({
				type: 'message',
				role: message.role,
				content: [{ type: 'text', text: message.content }],
			})),
			modelOptions,
		};
		return this._reportByokChatCompletion(context, request, `${vendor}/${modelId}`, cancellationToken, async () => {
			const result = await connection.chat(bridgeRequest);
			return {
				text: result.output.flatMap(item => item.type === 'message' ? item.content.map(part => part.text) : []).join(''),
				usage: result.usage,
				error: result.error,
			};
		});
	}

	/** Runs a BYOK utility request with `complete`, and reports the call on the Microsoft telemetry stream. */
	private async _reportByokChatCompletion(context: IAgentHostUtilityModelContext, request: IUtilityModelChatCompletionRequest, model: string, cancellationToken: CancellationToken, complete: () => Promise<{ readonly text: string; readonly usage?: IByokLmChatResult['usage']; readonly error?: string }>): Promise<string> {
		const startTime = Date.now();
		const report = (outcome: IAgentHostUtilityModelCallReport['outcome'], usage?: IByokLmChatResult['usage']) => {
			const callReport: IAgentHostUtilityModelCallReport = {
				context: request.telemetry,
				outcome,
				isBYOK: true,
				promptTokenCount: usage?.inputTokens,
				completionTokens: usage?.outputTokens,
				tokenCount: usage?.inputTokens !== undefined && usage.outputTokens !== undefined ? usage.inputTokens + usage.outputTokens : undefined,
				reasoningTokens: usage?.reasoningTokens,
				timeToComplete: Date.now() - startTime,
			};
			reportUtilityModelCall(this._telemetryService, callReport);
		};
		this._logService.debug(`[AgentHostUtilityModelService] BYOK utility request: ${model}`);
		let result: Awaited<ReturnType<typeof complete>>;
		try {
			CancellationToken.throwIfCanceled(cancellationToken);
			result = await raceCancellationError(complete(), cancellationToken);
		} catch (error) {
			// An agent refuses a model its source can't serve without calling it.
			if (!(error instanceof AgentModelSourceUnavailableError)) {
				report(cancellationToken.isCancellationRequested ? 'cancelled' : getUtilityModelCallFailureOutcome(error, undefined));
			}
			throw error;
		}
		const text = result.error ? '' : result.text;
		report(text ? 'success' : 'error', result.usage);
		if (result.error) {
			throw new Error(`BYOK utility request failed for ${model}: ${result.error}`);
		}
		if (!text) {
			throw new Error(`BYOK utility request for ${model} returned no text content`);
		}
		return text;
	}
}

/**
 * Whether a chat's main agent model comes from a registered model source. The Copilot agent withdraws a removed or
 * draining source's models from its catalog, but the chat keeps its selection; recognize it by its id.
 */
function isModelSourceSelection(agent: IAgent, selection: ModelSelection, model: IAgentModelInfo | undefined): boolean {
	return model ? model.modelSourceId !== undefined : agent.id === COPILOT_CLI_AGENT_PROVIDER_ID && isModelSourceModelId(selection.id);
}

/** How the bridge addresses the window language model `identifier`, `<vendor>/[<group>/]<id>`. */
function toBridgeModel(identifier: string | undefined): IBridgeModel | undefined {
	const separator = identifier?.indexOf('/') ?? -1;
	return identifier && separator > 0 && separator < identifier.length - 1 ? { vendor: identifier.slice(0, separator), modelId: identifier.slice(separator + 1) } : undefined;
}
