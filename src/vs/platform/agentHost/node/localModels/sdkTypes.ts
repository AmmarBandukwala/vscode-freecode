/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Local shapes for the on-device model bridge: the per-request context a relayed
 * model-layer request carries and the sentinel session-config rows the provider
 * contributes. These used to be the Copilot SDK's types; the bridge is the only
 * consumer left, so they live here.
 */

/** How a model-layer request reached the bridge. */
export type LocalModelRequestTransport = 'http' | 'websocket';

/** The per-request context the bridge routes on; only `transport`, `sessionId`, `interactionType` and `signal` drive routing. */
export interface ILocalModelRequestContext {
	readonly requestId: string;
	readonly sessionId?: string;
	readonly agentId?: string;
	readonly agentInvocationId?: string;
	readonly parentAgentId?: string;
	readonly interactionType?: string;
	readonly traceparent?: string;
	readonly tracestate?: string;
	readonly transport: LocalModelRequestTransport;
	readonly url: string;
	readonly headers: Record<string, string>;
	readonly signal: AbortSignal;
}

/** The bridge surface callers relay model-layer requests through. */
export interface ILocalModelRequestHandler {
	handleRequest(request: Request, ctx: ILocalModelRequestContext): Promise<Response>;
}

/** A named provider connection row contributed to a session config; the sentinel row is `openai`-wire against the loopback origin. */
export interface ILocalModelNamedProviderConfig {
	readonly name: string;
	readonly type?: string;
	readonly wireApi?: 'completions' | 'responses';
	readonly baseUrl: string;
	readonly modelProvider?: string;
}

/** Capability flags a contributed model row overrides for the serving runtime. */
export interface ILocalModelCapabilitiesOverride {
	readonly supports?: {
		readonly vision?: boolean;
		readonly toolCalls?: boolean;
		readonly reasoningEffort?: boolean;
	};
}

/** A direct-selection model row contributed to a session config, referencing a {@link ILocalModelNamedProviderConfig} by name. */
export interface ILocalModelProviderModelConfig {
	readonly id: string;
	readonly provider: string;
	readonly name?: string;
	readonly maxPromptTokens?: number;
	readonly maxContextWindowTokens?: number;
	readonly maxOutputTokens?: number;
	readonly capabilities?: ILocalModelCapabilitiesOverride;
}
