/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { createDecorator } from '../../../../instantiation/common/instantiation.js';
import { ILogService } from '../../../../log/common/log.js';
import { LOCAL_MODEL_SENTINEL_PROVIDER_NAME } from '../../../common/localModel.js';
import { ILocalModelSetupService } from '../localModelSetupService.js';
import { adaptLocalRequestBody, computeLocalModelLimits, isConnectFailure, type LocalModelJsonBody } from '../shim/requestRouter.js';
import { LocalModelServingError } from '../shim/servingAccess.js';
import { anthropicToChatCompletions, streamChatCompletionsToAnthropic } from './chatCompletionsTranslation.js';
import type { ILocalUpstreamResponse } from './localResponsesUpstream.js';

const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/** Whether `url` targets this machine's loopback interface. Nothing else may receive an on-device request. */
function isLoopbackUrl(url: URL): boolean {
	return LOOPBACK_HOSTNAMES.has(url.hostname.toLowerCase());
}

/** Resolves a unified selection id (`vscode-on-device/<alias>`) to the serving alias, or `undefined` for any other id. */
function aliasOfLocalSelection(modelId: string | undefined): string | undefined {
	if (!modelId) {
		return undefined;
	}
	const prefix = `${LOCAL_MODEL_SENTINEL_PROVIDER_NAME}/`;
	return modelId.startsWith(prefix) && modelId.length > prefix.length ? modelId.slice(prefix.length) : undefined;
}

function jsonError(status: number, type: string, message: string): ILocalUpstreamResponse {
	const payload = JSON.stringify({ type: 'error', error: { type, message } });
	const encoded = new TextEncoder().encode(payload);
	return {
		status,
		headers: { 'content-type': 'application/json' },
		body: new ReadableStream<Uint8Array>({ start: controller => { controller.enqueue(encoded); controller.close(); } }),
	};
}

/** Maps a serving failure to a client response; an aborted caller signal is rethrown for the proxy's disconnect path. */
function servingErrorResponse(error: unknown, signal: AbortSignal): ILocalUpstreamResponse {
	if (signal.aborted) {
		throw error;
	}
	const code = error instanceof LocalModelServingError ? error.code : 'startFailed';
	const message = error instanceof LocalModelServingError ? error.message : 'The on-device model is unavailable.';
	return jsonError(code === 'modelNotActive' ? 409 : 503, code === 'modelNotActive' ? 'not_found_error' : 'api_error', message);
}

/**
 * Serves claude proxy traffic from the built-in local model bridge: an Anthropic `/v1/messages`
 * request whose model id is a bridge selection id is translated to a `chat/completions` request for
 * the loopback `llama-server` and its SSE re-synthesized into the Anthropic Messages event sequence
 * (or accumulated into a single `Message` JSON for non-streaming requests). The proxy never learns a
 * CAPI id; it asks {@link servesModel} and hands the raw body over.
 */
export interface ILocalMessagesUpstream {
	readonly _serviceBrand: undefined;

	/** Whether `modelId` names an installed bridge family this upstream must serve (and must not fall through to a cloud). */
	servesModel(modelId: string | undefined): boolean;

	/**
	 * Serves one `/v1/messages` body. Fails closed like the bridge's direct path: unknown or inactive
	 * families and disabled gates never start, swap, or lease the server. `signal` aborts the load wait,
	 * the slot queue, and the loopback stream together.
	 */
	respondToMessages(body: string, signal: AbortSignal): Promise<ILocalUpstreamResponse>;
}

export const ILocalMessagesUpstream = createDecorator<ILocalMessagesUpstream>('localMessagesUpstream');

/** {@link ILocalMessagesUpstream} served by the provider owned by {@link ILocalModelSetupService}; inert without one. */
export class LocalMessagesUpstream extends Disposable implements ILocalMessagesUpstream {

	declare readonly _serviceBrand: undefined;

	constructor(
		@ILocalModelSetupService private readonly _localModelSetup: ILocalModelSetupService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
	}

	servesModel(modelId: string | undefined): boolean {
		const alias = aliasOfLocalSelection(modelId);
		if (alias === undefined) {
			return false;
		}
		const serving = this._localModelSetup.servingAccess;
		return !!serving?.findFamilyByAlias(alias);
	}

	async respondToMessages(body: string, signal: AbortSignal): Promise<ILocalUpstreamResponse> {
		let parsed: LocalModelJsonBody;
		try {
			parsed = JSON.parse(body) as LocalModelJsonBody;
		} catch {
			return jsonError(400, 'invalid_request_error', 'The on-device model received a request it could not read.');
		}
		const serving = this._localModelSetup.servingAccess;
		const alias = aliasOfLocalSelection(typeof parsed.model === 'string' ? parsed.model : undefined);
		if (!serving || alias === undefined) {
			return jsonError(404, 'not_found_error', 'The requested model is not an on-device model.');
		}
		const gates = serving.getGates();
		if (!gates.enabled || !gates.accountGate) {
			return jsonError(503, 'api_error', 'On-device models are turned off.');
		}
		const family = serving.findFamilyByAlias(alias);
		if (!family) {
			return jsonError(404, 'not_found_error', `The on-device model '${alias}' is not installed.`);
		}
		if (family.state === 'inactive') {
			// Never trigger a swap from a request, and never serve another model.
			this._logService.info('[LocalModel] Claude request for an on-device model that is not active');
			return jsonError(409, 'not_found_error', `${family.displayName} isn't loaded.`);
		}

		let snapshot;
		try {
			snapshot = await serving.ensureStarted(family.familyId, signal);
		} catch (error) {
			return servingErrorResponse(error, signal);
		}
		const lease = snapshot.identity.familyId === family.familyId && snapshot.endpoint ? serving.acquireServingLease(snapshot.identity) : undefined;
		if (!lease || !snapshot.endpoint) {
			return jsonError(503, 'api_error', `${family.displayName} is no longer available.`);
		}
		const resources = new DisposableStore();
		let transferred = false;
		resources.add(lease);
		try {
			let slot;
			try {
				slot = await serving.acquireSlot(lease, { signal });
			} catch (error) {
				return servingErrorResponse(error, signal);
			}
			resources.add(slot);

			const limits = snapshot.props ? computeLocalModelLimits(snapshot.props, snapshot.limits) : undefined;
			const translated = anthropicToChatCompletions(parsed);
			// The bridge's translation always streams; a non-streaming client gets the accumulated Message.
			translated.stream = true;
			const adapted = adaptLocalRequestBody(translated, {
				mode: 'direct',
				alias: snapshot.identity.alias,
				maxOutputTokens: limits?.maxOutputTokens,
				thinking: snapshot.thinking,
			});
			const url = new URL('/v1/chat/completions', snapshot.endpoint.baseUrl);
			if (!isLoopbackUrl(url)) {
				this._logService.error('[LocalModel] Refusing to send an on-device request to a non-loopback endpoint');
				return jsonError(503, 'api_error', `${family.displayName} is no longer available.`);
			}
			let upstream: Response;
			try {
				upstream = await fetch(url, {
					method: 'POST',
					headers: {
						'content-type': 'application/json',
						'accept': 'text/event-stream',
						'authorization': `Bearer ${snapshot.endpoint.apiKey}`,
					},
					body: JSON.stringify(adapted),
					signal,
				});
			} catch (error) {
				if (isConnectFailure(error)) {
					serving.markEndpointDown(snapshot.identity.servingGeneration);
				}
				this._logService.warn(`[LocalModel] Claude local request could not reach llama-server (${error instanceof Error ? error.message : String(error)})`);
				return servingErrorResponse(error, signal);
			}
			if (!upstream.ok || !upstream.body) {
				const detail = await upstream.text().catch(() => '');
				this._logService.warn(`[LocalModel] Claude local request rejected by llama-server (status ${upstream.status})`);
				const status = upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502;
				return jsonError(status, 'api_error', detail.slice(0, 1000) || 'The on-device model rejected the request.');
			}

			const messageId = `msg_${generateUuid().replace(/-/g, '')}`;
			const responseBody = upstream.body;
			const wantsStream = parsed.stream === true;
			if (!wantsStream) {
				// Accumulate: run the same translation, then emit one Anthropic Message JSON.
				const frames: LocalModelJsonBody[] = [];
				const collect = (_event: string, data: LocalModelJsonBody): void => { frames.push(data); };
				const stream = new ReadableStream<Uint8Array>({
					start: async controller => {
						const encoder = new TextEncoder();
						try {
							const result = await streamChatCompletionsToAnthropic(responseBody, collect, { messageId, model: snapshot.identity.alias });
							if (result.outcome === 'failed') {
								this._logService.warn('[LocalModel] Claude local stream ended with an error before the response completed');
								const payload = JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'The local model stream ended unexpectedly.' } });
								controller.enqueue(encoder.encode(payload));
							} else {
								const message = {
									id: messageId,
									type: 'message' as const,
									role: 'assistant' as const,
									content: [...result.content],
									model: snapshot.identity.alias,
									stop_reason: result.stopReason,
									stop_sequence: null,
									usage: { input_tokens: 0, output_tokens: 0 },
								};
								controller.enqueue(encoder.encode(JSON.stringify(message)));
							}
						} catch (error) {
							this._logService.warn(`[LocalModel] Claude local response translation failed (${error instanceof Error ? error.message : String(error)})`);
							const payload = JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'The on-device model failed.' } });
							controller.enqueue(encoder.encode(payload));
						} finally {
							resources.dispose();
							try {
								controller.close();
							} catch { /* already closed */ }
						}
					},
					cancel: () => resources.dispose(),
				});
				transferred = true;
				return { status: 200, headers: { 'content-type': 'application/json' }, body: stream };
			}

			const stream = new ReadableStream<Uint8Array>({
				start: async controller => {
					const encoder = new TextEncoder();
					const write = (event: string, data: LocalModelJsonBody): void => {
						try {
							controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
						} catch { /* the client went away */ }
					};
					try {
						const result = await streamChatCompletionsToAnthropic(responseBody, write, { messageId, model: snapshot.identity.alias });
						if (result.outcome === 'failed') {
							this._logService.warn('[LocalModel] Claude local stream ended with an error after output started; not replayed');
						}
					} catch (error) {
						this._logService.warn(`[LocalModel] Claude local stream translation failed (${error instanceof Error ? error.message : String(error)})`);
						write('error', { type: 'error', error: { type: 'api_error', message: 'The on-device model failed.' } });
					} finally {
						resources.dispose();
						try {
							controller.close();
						} catch { /* already closed */ }
					}
				},
				cancel: () => resources.dispose(),
			});
			transferred = true;
			return { status: 200, headers: { 'content-type': 'text/event-stream' }, body: stream };
		} finally {
			if (!transferred) {
				resources.dispose();
			}
		}
	}
}
