/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { createDecorator } from '../../../../instantiation/common/instantiation.js';
import { ILogService } from '../../../../log/common/log.js';
import { LOCAL_MODEL_SENTINEL_PROVIDER_NAME } from '../../../common/localModel.js';
import { getByokLmAgentModelId, ByokLmImageMimeType, type IByokLmChatRequest, type IByokLmChatResult, type IByokLmContentPart, type IByokLmInputItem, type IByokLmOutputItem, type IByokLmStreamDelta, type IByokLmTool } from '../../../common/agentHostByokLm.js';
import { IUpstreamResponse, upstreamBodyResponse } from '../../shared/upstreamResponse.js';
import { IByokLmBridgeRegistry } from '../../byokLmBridgeRegistry.js';
import { bridgeResultToResponsesBody, BYOK_INTERRUPTED_RESPONSE_NOTE, BYOK_MAX_TOOLS, capBridgeTools, createResponsesSseEmitter, endsWithUserMessage, hasVisibleBridgeOutput, hasVisibleDelta, isMintedResponseId, responsesErrorBody, type IResponsesRequest, ResponsesTranslationError, responsesRequestToBridge } from '../byokResponsesTranslation.js';

type JsonBody = Record<string, unknown>;

const PROXY_LOG_PREFIX = 'BYOK upstream';

/** A BYOK model that answered a user message with nothing the runtime can show. */
const EMPTY_RESPONSE_STATUS = 422;

let requestCounter = 0;

/** Names a streamed request so the bridge's deltas can be routed back to its response. */
function nextRequestId(): string {
	requestCounter = (requestCounter + 1) % Number.MAX_SAFE_INTEGER;
	return `byokup_${Date.now().toString(36)}_${requestCounter.toString(36)}`;
}

function isObject(value: unknown): value is JsonBody {
	return typeof value === 'object' && value !== null;
}

function isSupportedImageMimeType(mimeType: string): mimeType is ByokLmImageMimeType {
	return mimeType === 'image/png' || mimeType === 'image/jpeg' || mimeType === 'image/gif' || mimeType === 'image/webp' || mimeType === 'image/bmp';
}

function emptyResponseMessage(modelId: string | undefined): string {
	return `The model '${modelId}' returned an empty response with no text or tool calls. This can happen when the conversation exceeds the model's context window or output token limit. Try again, start a new session, or choose a different model.`;
}

// #region Model identity

/**
 * Splits a BYOK agent model id (`vendor/[group/]id`, see `getByokLmAgentModelId`) into the vendor and
 * provider-local selection id the bridge contract wants. Ids without a vendor segment are Copilot-API
 * shaped, and the on-device prefix belongs to the local bridge, so neither is a BYOK selection.
 */
function splitByokAgentModelId(modelId: string | undefined): { readonly vendor: string; readonly modelId: string } | undefined {
	if (!modelId || modelId.startsWith(`${LOCAL_MODEL_SENTINEL_PROVIDER_NAME}/`)) {
		return undefined;
	}
	const separator = modelId.indexOf('/');
	if (separator <= 0 || separator === modelId.length - 1) {
		return undefined;
	}
	return { vendor: modelId.slice(0, separator), modelId: modelId.slice(separator + 1) };
}

/** Whether `modelId` carries the BYOK shape, whether or not a renderer currently serves that model. */
export function isByokProxyModelId(modelId: string | undefined): boolean {
	return splitByokAgentModelId(modelId) !== undefined;
}

/**
 * The BYOK model a request names, or `undefined` when no connected renderer serves it. Matching goes
 * through {@link getByokLmAgentModelId} so a provider-group selection id is compared the same way the
 * catalog advertised it.
 */
function resolveByokModel(registry: IByokLmBridgeRegistry, modelId: string | undefined): { readonly vendor: string; readonly modelId: string } | undefined {
	const split = splitByokAgentModelId(modelId);
	if (!split || !modelId) {
		return undefined;
	}
	const known = registry.getModels().some(model => getByokLmAgentModelId(model) === modelId);
	return known ? split : undefined;
}

// #endregion

// #region Response plumbing

/** Buffers SSE frames until the proxy starts reading the body, then streams them through. */
class FrameStreamWriter {

	readonly body: ReadableStream<Uint8Array>;

	private readonly _encoder = new TextEncoder();
	private readonly _pending: string[] = [];
	private _controller: ReadableStreamDefaultController<Uint8Array> | undefined;
	private _closed = false;

	constructor(private readonly _onCancelled: () => void) {
		this.body = new ReadableStream<Uint8Array>({
			start: controller => {
				this._controller = controller;
				for (const frame of this._pending) {
					controller.enqueue(this._encoder.encode(frame));
				}
				this._pending.length = 0;
				if (this._closed) {
					controller.close();
				}
			},
			cancel: () => this._onCancelled(),
		});
	}

	write(frames: readonly string[]): void {
		if (this._closed) {
			return;
		}
		if (!this._controller) {
			this._pending.push(...frames);
			return;
		}
		for (const frame of frames) {
			try {
				this._controller.enqueue(this._encoder.encode(frame));
			} catch {
				// The consumer went away mid-write; the rest of the stream is moot.
				return;
			}
		}
	}

	close(): void {
		if (this._closed) {
			return;
		}
		this._closed = true;
		try {
			this._controller?.close();
		} catch { /* already closed */ }
	}
}

/** Runs `signal`'s abort through `onAbort` and stops caring once the returned handle is disposed. */
function onAbort(signal: AbortSignal, onAbort: () => void): () => void {
	if (signal.aborted) {
		onAbort();
		return () => { /* nothing to detach */ };
	}
	const listener = () => onAbort();
	signal.addEventListener('abort', listener, { once: true });
	return () => signal.removeEventListener('abort', listener);
}

// #endregion

// #region Anthropic <-> bridge translation

function joinTextParts(parts: readonly unknown[]): string {
	const texts: string[] = [];
	for (const part of parts) {
		if (isObject(part) && part.type === 'text' && typeof part.text === 'string') {
			texts.push(part.text);
		}
	}
	return texts.join('\n');
}

/** Anthropic content (a plain string or a block array) as bridge content parts. */
function toBridgeContent(content: unknown): IByokLmContentPart[] {
	if (typeof content === 'string') {
		return content.length ? [{ type: 'text', text: content }] : [];
	}
	if (!Array.isArray(content)) {
		return [];
	}
	const parts: IByokLmContentPart[] = [];
	for (const block of content) {
		if (!isObject(block) || typeof block.type !== 'string') {
			continue;
		}
		switch (block.type) {
			case 'text':
				if (typeof block.text === 'string' && block.text.length) {
					parts.push({ type: 'text', text: block.text });
				}
				break;
			case 'image': {
				const source = isObject(block.source) ? block.source : undefined;
				const mimeType = typeof source?.media_type === 'string' ? source.media_type : '';
				const data = typeof source?.data === 'string' ? source.data : '';
				if (source?.type === 'base64' && data && isSupportedImageMimeType(mimeType)) {
					parts.push({ type: 'image', mimeType, data });
				}
				break;
			}
			default:
				// `thinking`/`redacted_thinking` history is provider state the LM API cannot re-send,
				// and `document` blocks have no LM-API equivalent; both are dropped.
				break;
		}
	}
	return parts;
}

/**
 * Maps an Anthropic `/v1/messages` body to a bridge request: `system` (the SDK sends a content-block
 * array; a plain string is also accepted) becomes `instructions`; `messages[].content[]` maps to
 * `input` items (text to a `message`, assistant `tool_use` to `function_call`, user `tool_result` to
 * `function_call_output`); the flat Anthropic tool fields map to bridge function tools with
 * `input_schema` as `parametersSchema`; `max_tokens`/`temperature`/`top_p` map to `modelOptions`.
 */
export function anthropicToBridgeRequest(vendor: string, modelId: string, body: JsonBody): IByokLmChatRequest {
	const input: IByokLmInputItem[] = [];
	const history = Array.isArray(body.messages) ? body.messages : [];
	for (const raw of history) {
		if (!isObject(raw)) {
			continue;
		}
		const role = raw.role === 'assistant' ? 'assistant' : 'user';
		const blocks = Array.isArray(raw.content) ? raw.content : [];
		const texts: string[] = [];
		const toolCalls: IByokLmInputItem[] = [];
		const toolResults: IByokLmInputItem[] = [];
		for (const block of blocks) {
			if (!isObject(block) || typeof block.type !== 'string') {
				continue;
			}
			switch (block.type) {
				case 'text':
					if (typeof block.text === 'string') {
						texts.push(block.text);
					}
					break;
				case 'tool_use':
					toolCalls.push({
						type: 'function_call',
						callId: typeof block.id === 'string' ? block.id : `call_${generateUuid()}`,
						name: typeof block.name === 'string' ? block.name : '',
						argumentsJson: isObject(block.input) ? JSON.stringify(block.input) : typeof block.input === 'string' ? block.input : '',
					});
					break;
				case 'tool_result': {
					const output = typeof block.content === 'string'
						? block.content
						: joinTextParts(Array.isArray(block.content) ? block.content : []) || (Array.isArray(block.content) && block.content.length ? '[attachment]' : '');
					toolResults.push({
						type: 'function_call_output',
						callId: typeof block.tool_use_id === 'string' ? block.tool_use_id : '',
						output,
						...(Array.isArray(block.content) ? { content: toBridgeContent(block.content) } : {}),
					});
					break;
				}
				default:
					break;
			}
		}
		const content = typeof raw.content === 'string' ? toBridgeContent(raw.content) : toBridgeContent(blocks);
		// A tool result is its own item, and the provider wants it before any prose of the same turn.
		input.push(...toolResults);
		if (content.length) {
			input.push({ type: 'message', role, content });
		}
		input.push(...toolCalls);
	}

	const tools: IByokLmTool[] = [];
	for (const tool of Array.isArray(body.tools) ? body.tools : []) {
		if (isObject(tool) && typeof tool.name === 'string') {
			tools.push({
				type: 'function',
				name: tool.name,
				...(typeof tool.description === 'string' ? { description: tool.description } : {}),
				...(isObject(tool.input_schema) ? { parametersSchema: tool.input_schema } : {}),
			});
		}
	}

	const modelOptions: JsonBody = {};
	if (typeof body.max_tokens === 'number') {
		modelOptions.max_tokens = body.max_tokens;
	}
	if (typeof body.temperature === 'number') {
		modelOptions.temperature = body.temperature;
	}
	if (typeof body.top_p === 'number') {
		modelOptions.top_p = body.top_p;
	}

	return {
		vendor,
		modelId,
		instructions: typeof body.system === 'string' ? body.system : joinTextParts(Array.isArray(body.system) ? body.system : []) || undefined,
		input,
		tools: tools.length ? tools : undefined,
		modelOptions: Object.keys(modelOptions).length ? modelOptions : undefined,
	};
}

function parseToolInput(argumentsJson: string): unknown {
	if (!argumentsJson.length) {
		return {};
	}
	try {
		return JSON.parse(argumentsJson);
	} catch {
		// Malformed arguments stay as raw text so the SDK surfaces them instead of losing the call.
		return { __raw: argumentsJson };
	}
}

/** The Anthropic content blocks one bridge result reports, in order. */
function anthropicBlocksFromBridgeOutput(output: readonly IByokLmOutputItem[]): JsonBody[] {
	const blocks: JsonBody[] = [];
	for (const item of output) {
		switch (item.type) {
			case 'message': {
				const text = item.content.map(part => part.text).join('');
				if (text.length) {
					blocks.push({ type: 'text', text });
				}
				break;
			}
			case 'reasoning': {
				const thinking = item.summary.join('\n');
				if (thinking.length) {
					blocks.push({ type: 'thinking', thinking, signature: '' });
				}
				break;
			}
			case 'function_call':
				blocks.push({ type: 'tool_use', id: item.callId, name: item.name, input: parseToolInput(item.argumentsJson) });
				break;
			case 'custom_tool_call':
				blocks.push({ type: 'tool_use', id: item.callId, name: item.name, input: parseToolInput(item.input) });
				break;
		}
	}
	return blocks;
}

/** The complete non-streaming Anthropic `Message` for one bridge result. */
function anthropicMessageFromBridge(result: IByokLmChatResult, model: string, messageId: string): JsonBody {
	const content = anthropicBlocksFromBridgeOutput(result.output);
	const stopReason = content.some(block => block.type === 'tool_use') ? 'tool_use' : 'end_turn';
	return {
		id: messageId,
		type: 'message',
		role: 'assistant',
		model,
		content,
		stop_reason: stopReason,
		stop_sequence: null,
		usage: {
			input_tokens: result.usage?.inputTokens ?? 0,
			output_tokens: result.usage?.outputTokens ?? 0,
		},
	};
}

/** Writes Anthropic Messages SSE frames from bridge deltas, closing with the authoritative result. */
interface IAnthropicBridgeEmitter {
	/** Frames for the message skeleton. Write these before the first delta frame. */
	begin(): string[];
	/** Frames for one streamed delta, in delta order. */
	push(delta: IByokLmStreamDelta): string[];
	/** Frames that close the message; blocks never streamed arrive here in full. */
	complete(result: IByokLmChatResult): string[];
	/** Frames that close the message after a failure discovered mid-stream. */
	fail(): string[];
}

function createAnthropicBridgeEmitter(model: string, messageId: string): IAnthropicBridgeEmitter {
	const frame = (event: string, data: unknown): string => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
	const blocks: JsonBody[] = [];
	let open: { readonly index: number; readonly kind: 'text' | 'thinking'; text: string } | undefined;
	let nextIndex = 0;

	const closeOpen = (): string[] => {
		if (!open) {
			return [];
		}
		blocks.push(open.kind === 'text'
			? { type: 'text', text: open.text }
			: { type: 'thinking', thinking: open.text, signature: '' });
		const frames = [frame('content_block_stop', { type: 'content_block_stop', index: open.index })];
		open = undefined;
		return frames;
	};

	const ensureOpen = (kind: 'text' | 'thinking'): string[] => {
		if (open?.kind === kind) {
			return [];
		}
		const frames = closeOpen();
		const index = nextIndex++;
		open = { index, kind, text: '' };
		frames.push(frame('content_block_start', {
			type: 'content_block_start',
			index,
			content_block: kind === 'text' ? { type: 'text', text: '' } : { type: 'thinking', thinking: '', signature: '' },
		}));
		return frames;
	};

	const pushText = (kind: 'text' | 'thinking', text: string): string[] => {
		if (!text.length) {
			return [];
		}
		const frames = ensureOpen(kind);
		const block = open!;
		block.text += text;
		frames.push(frame('content_block_delta', {
			type: 'content_block_delta',
			index: block.index,
			delta: kind === 'text' ? { type: 'text_delta', text } : { type: 'thinking_delta', thinking: text },
		}));
		return frames;
	};

	/** A whole block the deltas never streamed, emitted from the authoritative result. */
	const emitBlock = (block: JsonBody): string[] => {
		const index = nextIndex++;
		const frames = [frame('content_block_start', { type: 'content_block_start', index, content_block: block.type === 'tool_use' ? block : { ...block } })];
		if (block.type === 'text' || block.type === 'thinking') {
			const text = typeof block.text === 'string' ? block.text : typeof block.thinking === 'string' ? block.thinking : '';
			if (text.length) {
				frames.push(frame('content_block_delta', {
					type: 'content_block_delta',
					index,
					delta: block.type === 'text' ? { type: 'text_delta', text } : { type: 'thinking_delta', thinking: text },
				}));
			}
		} else if (block.type === 'tool_use') {
			const partial = JSON.stringify(block.input ?? {});
			if (partial.length) {
				frames.push(frame('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: partial } }));
			}
		}
		frames.push(frame('content_block_stop', { type: 'content_block_stop', index }));
		blocks.push(block);
		return frames;
	};

	const finish = (stopReason: string, usage: IByokLmChatResult['usage']): string[] => [
		frame('message_delta', { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: usage?.outputTokens ?? 0 } }),
		frame('message_stop', { type: 'message_stop' }),
	];

	return {
		begin(): string[] {
			return [frame('message_start', {
				type: 'message_start',
				message: {
					id: messageId,
					type: 'message',
					role: 'assistant',
					content: [],
					model,
					stop_reason: null,
					stop_sequence: null,
					usage: { input_tokens: 0, output_tokens: 0 },
				},
			})];
		},

		push(delta: IByokLmStreamDelta): string[] {
			switch (delta.kind) {
				case 'text':
					return pushText('text', delta.delta);
				case 'reasoning':
					return pushText('thinking', delta.delta);
				default: {
					// A tool call is complete when it arrives, so its block opens and closes at once.
					const frames = closeOpen();
					const index = nextIndex++;
					const contentBlock: JsonBody = { type: 'tool_use', id: delta.callId, name: delta.name, input: parseToolInput(delta.value) };
					frames.push(frame('content_block_start', { type: 'content_block_start', index, content_block: { type: 'tool_use', id: delta.callId, name: delta.name, input: {} } }));
					if (delta.value.length) {
						frames.push(frame('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: delta.value } }));
					}
					frames.push(frame('content_block_stop', { type: 'content_block_stop', index }));
					blocks.push(contentBlock);
					return frames;
				}
			}
		},

		complete(result: IByokLmChatResult): string[] {
			const frames = closeOpen();
			const authoritative = anthropicBlocksFromBridgeOutput(result.output);
			// Deltas are a prefix of the result, so anything past what was streamed is still owed.
			for (let i = blocks.length; i < authoritative.length; i++) {
				frames.push(...emitBlock(authoritative[i]));
			}
			const stopReason = blocks.some(block => block.type === 'tool_use') ? 'tool_use' : 'end_turn';
			frames.push(...finish(stopReason, result.usage));
			return frames;
		},

		fail(): string[] {
			// Closing as a normal completion keeps a runtime that retries from resending the output
			// this stream already delivered; the fixed note tells the user it is incomplete.
			const frames = pushText('text', BYOK_INTERRUPTED_RESPONSE_NOTE);
			frames.push(...closeOpen());
			frames.push(...finish('end_turn', undefined));
			return frames;
		},
	};
}

// #endregion

// #region Responses upstream (codex)

/**
 * Serves codex proxy traffic from a renderer BYOK model: a `/v1/responses` request whose model id is
 * a BYOK selection id is forwarded to the renderer LM API through the bridge and its streamed output
 * re-synthesized into OpenAI Responses events. The proxy never learns a vendor or provider-local id;
 * it asks {@link servesModel} and hands the raw body over.
 */
export interface IByokResponsesUpstream {
	readonly _serviceBrand: undefined;

	/** Whether `modelId` has the BYOK shape and must therefore be served here rather than by a cloud. */
	servesModel(modelId: string | undefined): boolean;

	/**
	 * Serves one `/v1/responses` body. A model no renderer serves is a 404 rather than a cloud
	 * fallback, and `signal` ending the request closes the stream without a late completion.
	 */
	respondToResponses(body: string, signal: AbortSignal): Promise<IUpstreamResponse>;
}

export const IByokResponsesUpstream = createDecorator<IByokResponsesUpstream>('byokResponsesUpstream');

function responsesError(status: number, message: string, type = 'api_error'): IUpstreamResponse {
	return upstreamBodyResponse(status, responsesErrorBody(message, type), 'application/json');
}

/** {@link IByokResponsesUpstream} served by the renderer connections in {@link IByokLmBridgeRegistry}. */
export class ByokResponsesUpstream extends Disposable implements IByokResponsesUpstream {

	declare readonly _serviceBrand: undefined;

	constructor(
		@IByokLmBridgeRegistry private readonly _registry: IByokLmBridgeRegistry,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
	}

	servesModel(modelId: string | undefined): boolean {
		return isByokProxyModelId(modelId);
	}

	async respondToResponses(body: string, signal: AbortSignal): Promise<IUpstreamResponse> {
		let parsed: IResponsesRequest;
		try {
			parsed = JSON.parse(body) as IResponsesRequest;
		} catch {
			return responsesError(400, 'The BYOK model received a request it could not read.', 'invalid_request_error');
		}
		const rawModelId = typeof parsed.model === 'string' ? parsed.model : undefined;
		if (!isByokProxyModelId(rawModelId)) {
			return responsesError(404, 'The requested model is not a BYOK model.', 'not_found_error');
		}
		const target = resolveByokModel(this._registry, rawModelId);
		if (!target) {
			return responsesError(404, `The BYOK model '${rawModelId}' is not available in any VS Code window.`, 'not_found_error');
		}
		const connection = this._registry.getServingConnection();
		if (!connection) {
			return responsesError(503, 'No VS Code window is available to serve BYOK models.');
		}

		let bridgeRequest: IByokLmChatRequest;
		try {
			// A minted id is one this proxy advertised, never one the provider issued, so it is
			// dropped rather than forwarded: the renderer would resume state it does not own.
			const wire = { ...parsed, model: target.modelId };
			if (typeof wire.previous_response_id === 'string' && isMintedResponseId(wire.previous_response_id)) {
				delete (wire as { previous_response_id?: string }).previous_response_id;
			}
			bridgeRequest = responsesRequestToBridge(target.vendor, wire);
		} catch (err) {
			const message = err instanceof ResponsesTranslationError ? err.message : String(err);
			return responsesError(400, message, 'invalid_request_error');
		}

		const streaming = parsed.stream === true;
		bridgeRequest = {
			...bridgeRequest,
			modelOptions: { ...bridgeRequest.modelOptions, _enableThinking: true },
			...(streaming ? { requestId: nextRequestId() } : {}),
		};
		const capped = capBridgeTools(bridgeRequest);
		if (capped.droppedToolNames.length) {
			this._logService.warn(`[${PROXY_LOG_PREFIX}] sending ${capped.request.tools?.length ?? 0} of ${bridgeRequest.tools?.length ?? 0} tools to ${rawModelId} (limit ${BYOK_MAX_TOOLS})`);
			bridgeRequest = capped.request;
		}

		const writer = new FrameStreamWriter(() => { /* the CLI stopped reading */ });
		const emitter = createResponsesSseEmitter(target.modelId);
		const staged: string[] = [];
		let visible = false;
		let notifyVisible: () => void = () => { /* replaced below */ };
		const firstVisible = new Promise<void>(resolve => notifyVisible = resolve);
		const stopAbort = onAbort(signal, () => writer.close());

		const subscription = streaming && bridgeRequest.requestId
			? this._register(connection.onDidDelta(delta => {
				if (delta.requestId !== bridgeRequest.requestId) {
					return;
				}
				const frames = emitter.push(delta);
				if (!visible && hasVisibleDelta(delta)) {
					// The 200 is only committed once visible output arrives, so a request that
					// produces none keeps the JSON status below instead of an empty 200 stream.
					visible = true;
					writer.write(emitter.begin());
					writer.write(staged);
					staged.length = 0;
					notifyVisible();
				}
				if (visible) {
					writer.write(frames);
				} else {
					staged.push(...frames);
				}
			}))
			: undefined;

		const settled = connection.chat(bridgeRequest).then(
			result => ({ ok: true as const, result }),
			error => ({ ok: false as const, error })
		);

		if (streaming) {
			await Promise.race([firstVisible, settled]);
		}

		if (!visible) {
			const outcome = await settled;
			subscription?.dispose();
			stopAbort();
			const failure = !outcome.ok
				? outcome.error instanceof Error ? outcome.error.message : String(outcome.error)
				: outcome.result.error;
			if (failure) {
				this._logService.warn(`[${PROXY_LOG_PREFIX}] ${rawModelId} failed: ${failure}`);
				return responsesError(502, failure);
			}
			if (!outcome.ok) {
				return responsesError(502, 'The BYOK model failed.');
			}
			if (endsWithUserMessage(bridgeRequest.input) && !hasVisibleBridgeOutput(outcome.result.output)) {
				this._logService.warn(`[${PROXY_LOG_PREFIX}] ${rawModelId} returned no text or tool calls in reply to a user message`);
				return responsesError(EMPTY_RESPONSE_STATUS, emptyResponseMessage(rawModelId));
			}
			if (!streaming) {
				return upstreamBodyResponse(200, bridgeResultToResponsesBody(outcome.result, target.modelId), 'application/json');
			}
			// Only invisible output (reasoning) arrived: commit the stream with what the result reports.
			writer.write([...emitter.begin(), ...staged]);
			writer.write(emitter.complete(outcome.result));
			writer.close();
			return { status: 200, headers: { 'content-type': 'text/event-stream' }, body: writer.body };
		}

		void settled.then(outcome => {
			subscription?.dispose();
			stopAbort();
			if (!outcome.ok) {
				this._logService.warn(`[${PROXY_LOG_PREFIX}] ${rawModelId} failed after streaming output: ${outcome.error instanceof Error ? outcome.error.message : String(outcome.error)}`);
				writer.write(emitter.fail());
			} else if (outcome.result.error) {
				this._logService.warn(`[${PROXY_LOG_PREFIX}] ${rawModelId} reported an error after streaming output: ${outcome.result.error}`);
				writer.write(emitter.fail());
			} else {
				writer.write(emitter.complete(outcome.result));
			}
			writer.close();
		});
		return { status: 200, headers: { 'content-type': 'text/event-stream' }, body: writer.body };
	}
}

// #endregion

// #region Messages upstream (claude)

/**
 * Serves claude proxy traffic from a renderer BYOK model: a `/v1/messages` request whose model id is
 * a BYOK selection id is forwarded to the renderer LM API through the bridge and its streamed output
 * re-synthesized into Anthropic Messages events (or one `Message` JSON when not streaming).
 */
export interface IByokMessagesUpstream {
	readonly _serviceBrand: undefined;

	/** Whether `modelId` has the BYOK shape and must therefore be served here rather than by a cloud. */
	servesModel(modelId: string | undefined): boolean;

	/**
	 * Serves one `/v1/messages` body. `conversationId`, when the proxy has one, lets BYOK providers
	 * derive a stable prompt-cache key across the session's turns.
	 */
	respondToMessages(body: string, signal: AbortSignal, conversationId?: string): Promise<IUpstreamResponse>;
}

export const IByokMessagesUpstream = createDecorator<IByokMessagesUpstream>('byokMessagesUpstream');

function anthropicError(status: number, type: string, message: string): IUpstreamResponse {
	return upstreamBodyResponse(status, JSON.stringify({ type: 'error', error: { type, message } }), 'application/json');
}

/** {@link IByokMessagesUpstream} served by the renderer connections in {@link IByokLmBridgeRegistry}. */
export class ByokMessagesUpstream extends Disposable implements IByokMessagesUpstream {

	declare readonly _serviceBrand: undefined;

	constructor(
		@IByokLmBridgeRegistry private readonly _registry: IByokLmBridgeRegistry,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
	}

	servesModel(modelId: string | undefined): boolean {
		return isByokProxyModelId(modelId);
	}

	async respondToMessages(body: string, signal: AbortSignal, conversationId?: string): Promise<IUpstreamResponse> {
		let parsed: JsonBody;
		try {
			parsed = JSON.parse(body) as JsonBody;
		} catch {
			return anthropicError(400, 'invalid_request_error', 'The BYOK model received a request it could not read.');
		}
		const rawModelId = typeof parsed.model === 'string' ? parsed.model : undefined;
		if (!isByokProxyModelId(rawModelId)) {
			return anthropicError(404, 'not_found_error', 'The requested model is not a BYOK model.');
		}
		const target = resolveByokModel(this._registry, rawModelId);
		if (!target) {
			return anthropicError(404, 'not_found_error', `The BYOK model '${rawModelId}' is not available in any VS Code window.`);
		}
		const connection = this._registry.getServingConnection();
		if (!connection) {
			return anthropicError(503, 'api_error', 'No VS Code window is available to serve BYOK models.');
		}

		const bridgeRequest0 = anthropicToBridgeRequest(target.vendor, target.modelId, parsed);
		const streaming = parsed.stream === true;
		const bridgeRequest: IByokLmChatRequest = {
			...bridgeRequest0,
			modelOptions: {
				...bridgeRequest0.modelOptions,
				_enableThinking: true,
				...(conversationId ? { _conversationId: conversationId } : {}),
			},
			...(streaming ? { requestId: nextRequestId() } : {}),
		};
		const capped = capBridgeTools(bridgeRequest);
		if (capped.droppedToolNames.length) {
			this._logService.warn(`[${PROXY_LOG_PREFIX}] sending ${capped.request.tools?.length ?? 0} of ${bridgeRequest.tools?.length ?? 0} tools to ${rawModelId} (limit ${BYOK_MAX_TOOLS})`);
		}
		const request = capped.request;

		const writer = new FrameStreamWriter(() => { /* the SDK stopped reading */ });
		const messageId = `msg_${generateUuid().replace(/-/g, '')}`;
		const emitter = createAnthropicBridgeEmitter(target.modelId, messageId);
		const staged: string[] = [];
		let visible = false;
		let notifyVisible: () => void = () => { /* replaced below */ };
		const firstVisible = new Promise<void>(resolve => notifyVisible = resolve);
		const stopAbort = onAbort(signal, () => writer.close());

		const subscription = streaming && request.requestId
			? this._register(connection.onDidDelta(delta => {
				if (delta.requestId !== request.requestId) {
					return;
				}
				const frames = emitter.push(delta);
				if (!visible && hasVisibleDelta(delta)) {
					visible = true;
					writer.write(emitter.begin());
					writer.write(staged);
					staged.length = 0;
					notifyVisible();
				}
				if (visible) {
					writer.write(frames);
				} else {
					staged.push(...frames);
				}
			}))
			: undefined;

		const settled = connection.chat(request).then(
			result => ({ ok: true as const, result }),
			error => ({ ok: false as const, error })
		);

		if (streaming) {
			await Promise.race([firstVisible, settled]);
		}

		if (!visible) {
			const outcome = await settled;
			subscription?.dispose();
			stopAbort();
			const failure = !outcome.ok
				? outcome.error instanceof Error ? outcome.error.message : String(outcome.error)
				: outcome.result.error;
			if (failure) {
				this._logService.warn(`[${PROXY_LOG_PREFIX}] ${rawModelId} failed: ${failure}`);
				return anthropicError(502, 'api_error', failure);
			}
			if (!outcome.ok) {
				return anthropicError(502, 'api_error', 'The BYOK model failed.');
			}
			if (endsWithUserMessage(request.input) && !hasVisibleBridgeOutput(outcome.result.output)) {
				this._logService.warn(`[${PROXY_LOG_PREFIX}] ${rawModelId} returned no text or tool calls in reply to a user message`);
				return anthropicError(EMPTY_RESPONSE_STATUS, 'api_error', emptyResponseMessage(rawModelId));
			}
			if (!streaming) {
				return upstreamBodyResponse(200, JSON.stringify(anthropicMessageFromBridge(outcome.result, target.modelId, messageId)), 'application/json');
			}
			writer.write([...emitter.begin(), ...staged]);
			writer.write(emitter.complete(outcome.result));
			writer.close();
			return { status: 200, headers: { 'content-type': 'text/event-stream' }, body: writer.body };
		}

		void settled.then(outcome => {
			subscription?.dispose();
			stopAbort();
			if (!outcome.ok) {
				this._logService.warn(`[${PROXY_LOG_PREFIX}] ${rawModelId} failed after streaming output: ${outcome.error instanceof Error ? outcome.error.message : String(outcome.error)}`);
				writer.write(emitter.fail());
			} else if (outcome.result.error) {
				this._logService.warn(`[${PROXY_LOG_PREFIX}] ${rawModelId} reported an error after streaming output: ${outcome.result.error}`);
				writer.write(emitter.fail());
			} else {
				writer.write(emitter.complete(outcome.result));
			}
			writer.close();
		});
		return { status: 200, headers: { 'content-type': 'text/event-stream' }, body: writer.body };
	}
}

// #endregion
