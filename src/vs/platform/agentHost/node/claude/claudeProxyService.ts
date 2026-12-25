/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type * as http from 'http';
import { Emitter, Event } from '../../../../base/common/event.js';
import { createDecorator } from '../../../instantiation/common/instantiation.js';
import { ILogService } from '../../../log/common/log.js';
import { ILocalMessagesUpstream } from '../localModels/upstreams/localMessagesUpstream.js';
import { IByokMessagesUpstream } from '../byokLm/upstreams/byokUpstreams.js';
import { IUpstreamResponse } from '../shared/upstreamResponse.js';
import {
	IProxyInFlight,
	ILoopbackProxyHandle,
	ILoopbackProxyRuntime,
	LoopbackProxyServer,
	readProxyRequestBody,
} from '../shared/loopbackProxyServer.js';
import { writeJsonError } from './anthropicErrors.js';
import { parseProxyBearer } from './claudeProxyAuth.js';

// #region Public types

/**
 * Handle returned by {@link IClaudeProxyService.start}. Refcounts the
 * underlying server: when every handle is disposed, the listener closes,
 * the token slot clears, and the nonce is destroyed. The next `start()`
 * call rebinds with a new port and a fresh nonce.
 *
 * **Subprocess ownership invariant.** Callers that hand `baseUrl` /
 * `nonce` to a Claude SDK subprocess MUST kill that subprocess before
 * calling `dispose()`. The subprocess cannot outlive the handle —
 * after `dispose()` the proxy may rebind on a different port and the
 * subprocess would silently lose its endpoint.
 */
export interface IClaudeProxyHandle extends ILoopbackProxyHandle {
	/** e.g. `http://127.0.0.1:54321` — no trailing slash. */
	readonly baseUrl: string;
	/** 256-bit hex string. Combine with a session id as `Bearer <nonce>.<sessionId>`. */
	readonly nonce: string;
}

/**
 * How the Claude provider reaches Anthropic, resolved once per session at
 * materialize time and threaded as data through `IMaterializeContext` into
 * `buildOptions` / `buildSubprocessEnv`.
 *
 * - `proxy`: the default. All `messages` traffic goes through the local
 *   {@link IClaudeProxyHandle}, which serves it on-machine from the local
 *   bridge or a BYOK bridge.
 * - `native`: BYO-Anthropic (Phase 19). The SDK talks to Anthropic directly on
 *   the user's own credentials (`ANTHROPIC_API_KEY`, or a subscription OAuth
 *   token in `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token`); no proxy is
 *   involved. The SDK's bundled `claude` CLI runs the turn.
 */
export type ClaudeTransport =
	| { readonly kind: 'proxy'; readonly handle: IClaudeProxyHandle }
	| { readonly kind: 'native' };

/**
 * A per-request credits report. The proxy previously surfaced the billed
 * credits a cloud endpoint reported as `copilot_usage.total_nano_aiu` on the
 * Anthropic SSE stream; with only on-device and BYOK upstreams left, no
 * upstream reports billed credits and the event stays quiet. The shape is
 * retained for its consumers.
 */
export interface IClaudeProxyCreditsReport {
	readonly sessionId: string;
	/** Billed credits for the request, in nano-AIU (1 credit = 1e9 nano-AIU). */
	readonly totalNanoAiu: number;
}

export interface IClaudeProxyService {
	readonly _serviceBrand: undefined;

	/**
	 * Fires once per completed request that reported billed credits. The
	 * on-device and BYOK upstreams report none, so this currently never
	 * fires; consumers keep accumulating per turn for when an upstream
	 * reports again.
	 */
	readonly onDidReportCredits: Event<IClaudeProxyCreditsReport>;

	/**
	 * Start the proxy (if not already running) and return a refcounted
	 * handle. The supplied `githubToken` is retained as the active token
	 * for the bind; if multiple callers hold handles concurrently, the
	 * most recent token wins (single-tenant assumption, see roadmap
	 * section 6).
	 */
	start(githubToken: string): Promise<IClaudeProxyHandle>;

	/**
	 * Force-close the proxy regardless of refcount and abort any
	 * in-flight requests. Idempotent. Subsequent `start()` calls rebind.
	 */
	dispose(): void;
}

export const IClaudeProxyService = createDecorator<IClaudeProxyService>('claudeProxyService');

// #endregion

// #region Internal state

/** Subclass-owned per-bind mutable state: the active GitHub token (retained for handle bookkeeping). */
interface IClaudeProxyState {
	githubToken: string;
}

type IClaudeProxyRuntime = ILoopbackProxyRuntime<IClaudeProxyState>;

// #endregion

// #region Implementation

const PROXY_USER_FACING_NAME = 'ClaudeProxyService';

/**
 * Local HTTP proxy that speaks the Anthropic Messages API on the inbound
 * side and serves it entirely on-machine: the local bridge (`llama-server`)
 * for on-device models and the BYOK bridge (a renderer's LM API) for
 * bring-your-own-key models. The Claude Agent SDK connects via
 * `ANTHROPIC_BASE_URL` + `ANTHROPIC_AUTH_TOKEN` and sees this as a real
 * Anthropic endpoint.
 *
 * Lifecycle is refcounted via {@link IClaudeProxyHandle}; see
 * {@link IClaudeProxyService.start} and the subprocess-ownership
 * invariant on `IClaudeProxyHandle`.
 */
export class ClaudeProxyService extends LoopbackProxyServer<IClaudeProxyState, string> implements IClaudeProxyService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidReportCredits = new Emitter<IClaudeProxyCreditsReport>();
	readonly onDidReportCredits: Event<IClaudeProxyCreditsReport> = this._onDidReportCredits.event;

	constructor(
		@ILogService logService: ILogService,
		@ILocalMessagesUpstream private readonly _localUpstream: ILocalMessagesUpstream,
		@IByokMessagesUpstream private readonly _byokUpstream: IByokMessagesUpstream,
	) {
		super(PROXY_USER_FACING_NAME, logService);
	}

	protected createState(githubToken: string): IClaudeProxyState {
		return { githubToken };
	}

	async start(githubToken: string): Promise<IClaudeProxyHandle> {
		const { runtime, release } = await this.acquire(githubToken);
		// Late-binding token update covers the case where multiple
		// concurrent callers awaited the same bind — last caller's token
		// wins, matching the single-tenant contract.
		runtime.state.githubToken = githubToken;
		return {
			baseUrl: runtime.baseUrl,
			nonce: runtime.nonce,
			dispose: release,
		};
	}

	override dispose(): void {
		super.dispose();
		this._onDidReportCredits.dispose();
	}

	protected override writeInternalError(res: http.ServerResponse): void {
		writeJsonError(res, 500, 'api_error', 'Internal proxy error');
	}

	// #region Dispatch

	protected override async handleRequest(
		req: http.IncomingMessage,
		res: http.ServerResponse,
		runtime: IClaudeProxyRuntime,
	): Promise<void> {
		const method = req.method ?? 'GET';
		const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
		this._logService.trace(`[${PROXY_USER_FACING_NAME}] ${method} ${pathname}`);

		// Health check is the only unauthenticated route.
		if (method === 'GET' && pathname === '/') {
			res.writeHead(200, { 'Content-Type': 'text/plain' });
			res.end('ok');
			return;
		}

		const auth = parseProxyBearer(req.headers, runtime.nonce);
		if (!auth.valid) {
			writeJsonError(res, 401, 'authentication_error', 'Invalid authentication');
			return;
		}

		if (method === 'GET' && pathname === '/v1/models') {
			this._handleModels(res);
			return;
		}

		if (method === 'POST' && pathname === '/v1/messages') {
			await this._handleMessages(req, res, runtime, auth.sessionId);
			return;
		}

		if (method === 'POST' && pathname === '/v1/messages/count_tokens') {
			writeJsonError(res, 501, 'api_error', 'count_tokens not supported by the proxy');
			return;
		}

		writeJsonError(res, 404, 'not_found_error', `No route for ${method} ${pathname}`);
	}

	// #endregion

	// #region GET /v1/models

	private _handleModels(res: http.ServerResponse): void {
		// The proxy serves only on-device and BYOK selection ids, which the
		// agent host resolves itself; there is no remote catalog to list, so
		// the Anthropic model catalog is intentionally empty.
		const body = {
			data: [],
			has_more: false,
			first_id: null,
			last_id: null,
		};
		res.writeHead(200, { 'Content-Type': 'application/json' });
		res.end(JSON.stringify(body));
	}

	// #endregion

	// #region POST /v1/messages

	private async _handleMessages(
		req: http.IncomingMessage,
		res: http.ServerResponse,
		runtime: IClaudeProxyRuntime,
		sessionId: string | undefined,
	): Promise<void> {
		let bodyString: string;
		try {
			bodyString = await readProxyRequestBody(req);
		} catch (err) {
			writeJsonError(res, 400, 'invalid_request_error', `Failed to read request body: ${stringifyError(err)}`);
			return;
		}

		let parsed: unknown;
		try {
			parsed = JSON.parse(bodyString);
		} catch {
			writeJsonError(res, 400, 'invalid_request_error', 'Request body is not valid JSON');
			return;
		}
		if (!parsed || typeof parsed !== 'object') {
			writeJsonError(res, 400, 'invalid_request_error', 'Request body must be a JSON object');
			return;
		}

		const body = parsed as Record<string, unknown>;
		const sdkModelId = body.model;
		if (typeof sdkModelId !== 'string' || sdkModelId.length === 0) {
			writeJsonError(res, 400, 'invalid_request_error', 'Missing required field: model');
			return;
		}
		if (!Array.isArray(body.messages)) {
			writeJsonError(res, 400, 'invalid_request_error', 'Missing required field: messages');
			return;
		}

		// Local bridge branch: a request whose model is an on-device selection id is served by the
		// loopback `llama-server` through the bridge and never leaves the machine. The Claude
		// model-id parsing the upstreams do only understands their own selection ids, so this
		// branch must come before the BYOK one.
		if (this._localUpstream.servesModel(sdkModelId)) {
			await this._handleUpstreamMessages(bodyString, res, runtime, 'on-device model', undefined, (body, signal) => this._localUpstream.respondToMessages(body, signal));
			return;
		}
		// BYOK branch: a request whose model is a `vendor/[group/]id` selection id is served by a
		// renderer's LM API through the BYOK bridge. Checked after the local branch because the
		// on-device selection id carries a slash too but belongs to the bridge.
		if (this._byokUpstream.servesModel(sdkModelId)) {
			await this._handleUpstreamMessages(bodyString, res, runtime, 'BYOK model', sessionId, (body, signal, conversationId) => this._byokUpstream.respondToMessages(body, signal, conversationId));
			return;
		}

		// No other model is served: the proxy has no cloud upstream.
		writeJsonError(res, 404, 'not_found_error', `Unknown model: ${sdkModelId}`);
	}

	/**
	 * Serves one `/v1/messages` body from an on-machine upstream (local bridge or BYOK bridge),
	 * with in-flight bookkeeping for cancellation. `respond` performs the upstream call; `sessionId`, when
	 * present, is handed over as the upstream's conversation id.
	 */
	private async _handleUpstreamMessages(
		bodyString: string,
		res: http.ServerResponse,
		runtime: IClaudeProxyRuntime,
		sourceName: string,
		sessionId: string | undefined,
		respond: (body: string, signal: AbortSignal, conversationId: string | undefined) => Promise<IUpstreamResponse>,
	): Promise<void> {
		const entry: IProxyInFlight = {
			ac: new AbortController(),
			res,
			clientGone: false,
		};
		runtime.inFlight.add(entry);
		const onClose = () => {
			entry.clientGone = true;
			entry.ac.abort();
		};
		res.on('close', onClose);
		try {
			const upstream = await respond(bodyString, entry.ac.signal, sessionId);
			res.writeHead(upstream.status, upstream.headers);
			const localReader = upstream.body.getReader();
			try {
				while (true) {
					const { done, value } = await localReader.read();
					if (done || entry.clientGone) {
						break;
					}
					if (value) {
						res.write(Buffer.from(value));
					}
				}
			} finally {
				try {
					localReader.releaseLock();
				} catch { /* ignore */ }
			}
			res.end();
		} catch (err) {
			if (entry.ac.signal.aborted) {
				if (!entry.clientGone && !res.writableEnded) {
					res.destroy();
				}
				return;
			}
			this._logService.warn(`[${PROXY_USER_FACING_NAME}] ${sourceName} request failed: ${stringifyError(err)}`);
			writeJsonError(res, 500, 'api_error', `The ${sourceName} failed.`);
		} finally {
			res.removeListener('close', onClose);
			runtime.inFlight.delete(entry);
		}
	}
}

// #endregion

// #region Helpers

function stringifyError(err: unknown): string {
	if (err instanceof Error) {
		return err.message;
	}
	return String(err);
}

// #endregion
