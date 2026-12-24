/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { SSEParser } from '../../../../../base/common/sseParser.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import type { LocalModelJsonBody } from '../shim/requestRouter.js';

/**
 * Translation between the OpenAI Responses wire shape the codex CLI speaks and the
 * `chat/completions` shape `llama-server` serves. Pure functions with no DI: the caller
 * owns the streams, the serving lease, and where the emitted SSE goes.
 *
 * Accepted gaps (Stage B design): encrypted `reasoning` items are dropped (llama.cpp has
 * no encrypted reasoning), `previous_response_id` is ignored (codex resends full history,
 * so stateless is safe), usage reports zero (local inference is free), document parts and
 * non-`function` tool types are dropped.
 */

function isObject(value: unknown): value is LocalModelJsonBody {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function partText(part: unknown): string | undefined {
	if (!isObject(part)) {
		return undefined;
	}
	if (part.type === 'input_text' || part.type === 'output_text' || part.type === 'text') {
		return typeof part.text === 'string' ? part.text : undefined;
	}
	return undefined;
}

function joinContentText(content: unknown): string {
	if (typeof content === 'string') {
		return content;
	}
	if (Array.isArray(content)) {
		const parts: string[] = [];
		for (const part of content) {
			const text = partText(part);
			if (text !== undefined) {
				parts.push(text);
			}
		}
		return parts.join('\n');
	}
	return '';
}

/**
 * Maps a `/v1/responses` request body to a `chat/completions` body: `instructions` becomes the
 * leading system message; `input` items map to `messages` (`message` parts joined, `function_call`
 * to an assistant `tool_calls` message, `function_call_output` to `role: tool` keyed by `call_id`,
 * `reasoning` items dropped); the flattened Responses tool fields are nested back under `function`;
 * `max_output_tokens` becomes `max_tokens` and `reasoning.effort` becomes `reasoning_effort`.
 */
export function responsesToChatCompletions(body: LocalModelJsonBody): LocalModelJsonBody {
	const messages: LocalModelJsonBody[] = [];
	if (typeof body.instructions === 'string' && body.instructions.length) {
		messages.push({ role: 'system', content: body.instructions });
	}
	const input = Array.isArray(body.input) ? body.input : [];
	for (const raw of input) {
		if (!isObject(raw) || typeof raw.type !== 'string') {
			continue;
		}
		switch (raw.type) {
			case 'message': {
				const role = raw.role === 'assistant' ? 'assistant' : raw.role === 'system' ? 'system' : 'user';
				const text = joinContentText(raw.content);
				if (role === 'assistant' && !text) {
					continue;
				}
				messages.push({ role, content: text });
				break;
			}
			case 'function_call': {
				messages.push({
					role: 'assistant',
					content: '',
					tool_calls: [{
						id: typeof raw.call_id === 'string' ? raw.call_id : generateUuid(),
						type: 'function',
						function: {
							name: typeof raw.name === 'string' ? raw.name : '',
							arguments: typeof raw.arguments === 'string' ? raw.arguments : '',
						},
					}],
				});
				break;
			}
			case 'function_call_output': {
				const output = typeof raw.output === 'string' ? raw.output : raw.output === undefined ? '' : JSON.stringify(raw.output);
				messages.push({ role: 'tool', tool_call_id: typeof raw.call_id === 'string' ? raw.call_id : '', content: output });
				break;
			}
			default:
				// `reasoning` and other item types carry nothing a GGUF chat template can use.
				break;
		}
	}
	const result: LocalModelJsonBody = {
		model: typeof body.model === 'string' ? body.model : '',
		messages,
		stream: body.stream !== false,
	};
	if (typeof body.max_output_tokens === 'number') {
		result.max_tokens = body.max_output_tokens;
	}
	const reasoning = isObject(body.reasoning) ? body.reasoning : undefined;
	if (reasoning && typeof reasoning.effort === 'string') {
		result.reasoning_effort = reasoning.effort;
	}
	if (Array.isArray(body.tools)) {
		const tools: LocalModelJsonBody[] = [];
		for (const tool of body.tools) {
			if (isObject(tool) && tool.type === 'function' && typeof tool.name === 'string') {
				tools.push({
					type: 'function',
					function: {
						name: tool.name,
						...(typeof tool.description === 'string' ? { description: tool.description } : {}),
						...(isObject(tool.parameters) ? { parameters: tool.parameters } : {}),
					},
				});
			}
		}
		if (tools.length) {
			result.tools = tools;
			if (body.tool_choice === 'auto' || body.tool_choice === 'none' || body.tool_choice === 'required') {
				result.tool_choice = body.tool_choice;
			} else if (isObject(body.tool_choice) && body.tool_choice.type === 'function' && typeof body.tool_choice.name === 'string') {
				result.tool_choice = { type: 'function', function: { name: body.tool_choice.name } };
			}
		}
	}
	return result;
}

/** Identifies the synthesized `response` object carried by every emitted event. */
export interface IResponsesStreamOptions {
	/** The response id reported to the client. */
	readonly responseId: string;
	/** The model name echoed on the response object (the alias actually serving). */
	readonly model: string;
}

/** How the upstream stream ended: cleanly completed, or failed mid-stream. */
export type ResponsesStreamOutcome = 'completed' | 'failed';

/**
 * Reads a `chat/completions` SSE stream and re-synthesizes the OpenAI Responses SSE vocabulary:
 * `response.created` → `response.in_progress` → per text block `output_item.added` +
 * `content_part.added` + `output_text.delta`* + close trio → per tool call `output_item.added` +
 * `function_call_arguments.delta`* + `.done` + `output_item.done` → `response.completed`; a stream
 * that breaks after it started yields `response.failed` instead. Split argument fragments are
 * accumulated per `index` and reassembled byte-exact into the completed `function_call` item.
 */
export async function streamChatCompletionsToResponses(
	source: ReadableStream<Uint8Array>,
	emit: (event: string, data: LocalModelJsonBody) => void,
	options: IResponsesStreamOptions
): Promise<ResponsesStreamOutcome> {
	const created = Math.floor(Date.now() / 1000);
	const response = (status: string, output: readonly LocalModelJsonBody[], error?: LocalModelJsonBody): LocalModelJsonBody => ({
		id: options.responseId,
		object: 'response',
		created_at: created,
		status,
		model: options.model,
		output,
		...(error ? { error } : {}),
	});
	const completedItems: LocalModelJsonBody[] = [];
	let nextOutputIndex = 0;
	let openText: { readonly id: string; readonly outputIndex: number; text: string } | undefined;
	const openTools = new Map<number, { readonly id: string; readonly outputIndex: number; callId: string; name: string; args: string }>();

	const closeText = (): void => {
		if (!openText) {
			return;
		}
		const { id, outputIndex, text } = openText;
		const part = { type: 'output_text', text, annotations: [] };
		emit('response.output_text.done', { type: 'response.output_text.done', item_id: id, output_index: outputIndex, content_index: 0, text });
		emit('response.content_part.done', { type: 'response.content_part.done', item_id: id, output_index: outputIndex, content_index: 0, part });
		const item = { id, type: 'message', role: 'assistant', status: 'completed', content: [part] };
		emit('response.output_item.done', { type: 'response.output_item.done', output_index: outputIndex, item });
		completedItems.push(item);
		openText = undefined;
	};
	const closeTool = (tool: { readonly id: string; readonly outputIndex: number; callId: string; name: string; args: string }): void => {
		emit('response.function_call_arguments.done', { type: 'response.function_call_arguments.done', item_id: tool.id, output_index: tool.outputIndex, arguments: tool.args });
		const item = { id: tool.id, type: 'function_call', call_id: tool.callId, name: tool.name, arguments: tool.args, status: 'completed' };
		emit('response.output_item.done', { type: 'response.output_item.done', output_index: tool.outputIndex, item });
		completedItems.push(item);
	};
	const closeAll = (): void => {
		closeText();
		for (const tool of openTools.values()) {
			closeTool(tool);
		}
		openTools.clear();
	};
	const ensureText = (): NonNullable<typeof openText> => {
		if (openText) {
			return openText;
		}
		const id = `msg_${generateUuid()}`;
		const outputIndex = nextOutputIndex++;
		openText = { id, outputIndex, text: '' };
		emit('response.output_item.added', { type: 'response.output_item.added', output_index: outputIndex, item: { id, type: 'message', role: 'assistant', status: 'in_progress', content: [] } });
		emit('response.content_part.added', { type: 'response.content_part.added', item_id: id, output_index: outputIndex, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } });
		return openText;
	};
	const ensureTool = (index: number): NonNullable<ReturnType<typeof openTools.get>> => {
		const existing = openTools.get(index);
		if (existing) {
			return existing;
		}
		// A tool call ends the text block; the CLI expects the message item closed first.
		closeText();
		const id = `fc_${generateUuid()}`;
		const outputIndex = nextOutputIndex++;
		const tool = { id, outputIndex, callId: `call_${generateUuid()}`, name: '', args: '' };
		openTools.set(index, tool);
		emit('response.output_item.added', { type: 'response.output_item.added', output_index: outputIndex, item: { id, type: 'function_call', call_id: tool.callId, name: '', arguments: '', status: 'in_progress' } });
		return tool;
	};

	emit('response.created', { type: 'response.created', response: response('in_progress', []) });
	emit('response.in_progress', { type: 'response.in_progress', response: response('in_progress', []) });

	const parser = new SSEParser(event => {
		if (event.data === '[DONE]') {
			return;
		}
		let payload: unknown;
		try {
			payload = JSON.parse(event.data);
		} catch {
			return;
		}
		if (!isObject(payload) || !Array.isArray(payload.choices) || !isObject(payload.choices[0])) {
			return;
		}
		const choice = payload.choices[0] as LocalModelJsonBody;
		const delta = isObject(choice.delta) ? choice.delta : undefined;
		if (delta) {
			if (typeof delta.content === 'string' && delta.content.length) {
				const text = ensureText();
				text.text += delta.content;
				emit('response.output_text.delta', { type: 'response.output_text.delta', item_id: text.id, output_index: text.outputIndex, content_index: 0, delta: delta.content });
			}
			if (Array.isArray(delta.tool_calls)) {
				for (let i = 0; i < delta.tool_calls.length; i++) {
					const fragment = delta.tool_calls[i];
					if (!isObject(fragment)) {
						continue;
					}
					const tool = ensureTool(typeof fragment.index === 'number' ? fragment.index : i);
					if (typeof fragment.id === 'string' && fragment.id.length) {
						tool.callId = fragment.id;
					}
					if (isObject(fragment.function)) {
						const fn = fragment.function as LocalModelJsonBody;
						if (typeof fn.name === 'string') {
							tool.name += fn.name;
						}
						if (typeof fn.arguments === 'string' && fn.arguments.length) {
							tool.args += fn.arguments;
							emit('response.function_call_arguments.delta', { type: 'response.function_call_arguments.delta', item_id: tool.id, output_index: tool.outputIndex, delta: fn.arguments });
						}
					}
				}
			}
		}
		if (typeof choice.finish_reason === 'string' && choice.finish_reason.length) {
			closeAll();
		}
	});

	const reader = source.getReader();
	let failed = false;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) {
				break;
			}
			if (value) {
				parser.feed(value);
			}
		}
	} catch {
		failed = true;
	} finally {
		try {
			reader.releaseLock();
		} catch { /* already released */ }
	}
	if (failed) {
		emit('response.failed', { type: 'response.failed', response: response('failed', completedItems, { type: 'server_error', message: 'The local model stream ended unexpectedly.' }) });
		return 'failed';
	}
	closeAll();
	emit('response.completed', { type: 'response.completed', response: response('completed', completedItems) });
	return 'completed';
}

/**
 * Maps an Anthropic `/v1/messages` request body to a `chat/completions` body: `system` (the SDK
 * sends a content-block array; a plain string is also accepted) becomes the leading system message;
 * `messages[].content[]` parts map to `messages` (`text` joined, assistant `tool_use` to a
 * `tool_calls` message with `input` JSON-stringified, user `tool_result` to `role: tool` keyed by
 * `tool_use_id`); the flat Anthropic tool fields nest back under `function` with `input_schema` as
 * `parameters`; `max_tokens`/`temperature`/`top_p` pass through.
 */
export function anthropicToChatCompletions(body: LocalModelJsonBody): LocalModelJsonBody {
	const messages: LocalModelJsonBody[] = [];
	const systemText = joinContentText(body.system);
	if (systemText.length) {
		messages.push({ role: 'system', content: systemText });
	}
	const history = Array.isArray(body.messages) ? body.messages : [];
	for (const raw of history) {
		if (!isObject(raw)) {
			continue;
		}
		const role = raw.role === 'assistant' ? 'assistant' : 'user';
		const content = raw.content;
		if (typeof content === 'string') {
			messages.push({ role, content });
			continue;
		}
		if (!Array.isArray(content)) {
			continue;
		}
		const texts: string[] = [];
		const toolCalls: LocalModelJsonBody[] = [];
		const toolResults: LocalModelJsonBody[] = [];
		for (const part of content) {
			if (!isObject(part) || typeof part.type !== 'string') {
				continue;
			}
			switch (part.type) {
				case 'text':
					if (typeof part.text === 'string') {
						texts.push(part.text);
					}
					break;
				case 'tool_use':
					toolCalls.push({
						id: typeof part.id === 'string' ? part.id : generateUuid(),
						type: 'function',
						function: {
							name: typeof part.name === 'string' ? part.name : '',
							arguments: isObject(part.input) ? JSON.stringify(part.input) : typeof part.input === 'string' ? part.input : '',
						},
					});
					break;
				case 'tool_result': {
					const output = typeof part.content === 'string' ? part.content : joinContentText(part.content);
					toolResults.push({ role: 'tool', tool_call_id: typeof part.tool_use_id === 'string' ? part.tool_use_id : '', content: output });
					break;
				}
				default:
					// `document`, `image`, thinking blocks: nothing a GGUF chat template can use.
					break;
			}
		}
		// Anthropic puts tool results in a user message; chat/completions wants role: tool.
		messages.push(...toolResults);
		if (texts.length || (role === 'user' && !toolResults.length)) {
			messages.push({ role, content: texts.join('\n') });
		}
		if (toolCalls.length) {
			messages.push({ role: 'assistant', content: texts.join('\n'), tool_calls: toolCalls });
		}
	}
	const result: LocalModelJsonBody = {
		model: typeof body.model === 'string' ? body.model : '',
		messages,
		stream: body.stream === true,
	};
	if (typeof body.max_tokens === 'number') {
		result.max_tokens = body.max_tokens;
	}
	if (typeof body.temperature === 'number') {
		result.temperature = body.temperature;
	}
	if (typeof body.top_p === 'number') {
		result.top_p = body.top_p;
	}
	if (Array.isArray(body.tools)) {
		const tools: LocalModelJsonBody[] = [];
		for (const tool of body.tools) {
			if (isObject(tool) && typeof tool.name === 'string') {
				tools.push({
					type: 'function',
					function: {
						name: tool.name,
						...(typeof tool.description === 'string' ? { description: tool.description } : {}),
						...(isObject(tool.input_schema) ? { parameters: tool.input_schema } : {}),
					},
				});
			}
		}
		if (tools.length) {
			result.tools = tools;
			if (isObject(body.tool_choice)) {
				const choice = body.tool_choice as LocalModelJsonBody;
				if (choice.type === 'auto' || choice.type === 'none' || choice.type === 'any') {
					result.tool_choice = choice.type === 'any' ? 'required' : choice.type;
				}
			}
		}
	}
	return result;
}

/** The chat/completions `finish_reason` values mapped to Anthropic `stop_reason`. */
function anthropicStopReason(finishReason: string | undefined): string {
	switch (finishReason) {
		case 'tool_calls': return 'tool_use';
		case 'length': return 'max_tokens';
		default: return 'end_turn';
	}
}

/** What {@link streamChatCompletionsToAnthropic} accumulated, so a non-streaming caller can build the final Message. */
export interface IAnthropicStreamResult {
	readonly outcome: ResponsesStreamOutcome;
	/** The completed content blocks (text and tool_use), in emission order. */
	readonly content: readonly LocalModelJsonBody[];
	readonly stopReason: string;
}

/** Identifies the synthesized Anthropic `Message` the events describe. */
export interface IAnthropicStreamOptions {
	/** The `message_start` message id reported to the client. */
	readonly messageId: string;
	/** The model name echoed on the message (the alias actually serving). */
	readonly model: string;
}

/**
 * Reads a `chat/completions` SSE stream and re-synthesizes the Anthropic Messages SSE vocabulary:
 * `message_start` → per text block `content_block_start` + `content_block_delta`(text_delta)* +
 * `content_block_stop` → per tool call `content_block_start`(tool_use) + `content_block_delta`
 * (input_json_delta)* + `content_block_stop` → `message_delta`(stop_reason) → `message_stop`; a
 * stream that breaks after it started yields an `error` event instead of the close pair. Split
 * argument fragments are accumulated per `index` and reassembled byte-exact into the block's input.
 */
export async function streamChatCompletionsToAnthropic(
	source: ReadableStream<Uint8Array>,
	emit: (event: string, data: LocalModelJsonBody) => void,
	options: IAnthropicStreamOptions
): Promise<IAnthropicStreamResult> {
	const content: LocalModelJsonBody[] = [];
	let nextIndex = 0;
	let openText: { readonly index: number; text: string } | undefined;
	let finishReason: string | undefined;
	const openTools = new Map<number, { readonly index: number; callId: string; name: string; args: string }>();

	const closeText = (): void => {
		if (!openText) {
			return;
		}
		emit('content_block_stop', { type: 'content_block_stop', index: openText.index });
		content.push({ type: 'text', text: openText.text });
		openText = undefined;
	};
	const closeTool = (tool: { readonly index: number; callId: string; name: string; args: string }): void => {
		emit('content_block_stop', { type: 'content_block_stop', index: tool.index });
		let input: unknown = {};
		try {
			input = tool.args.length ? JSON.parse(tool.args) : {};
		} catch {
			// Malformed arguments stay as raw text so the SDK surfaces them instead of losing the call.
			input = { __raw: tool.args };
		}
		content.push({ type: 'tool_use', id: tool.callId, name: tool.name, input });
	};
	const closeAll = (): void => {
		closeText();
		for (const tool of openTools.values()) {
			closeTool(tool);
		}
		openTools.clear();
	};
	const ensureText = (): NonNullable<typeof openText> => {
		if (openText) {
			return openText;
		}
		const index = nextIndex++;
		openText = { index, text: '' };
		emit('content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
		return openText;
	};
	const ensureTool = (index: number, fragment: LocalModelJsonBody): NonNullable<ReturnType<typeof openTools.get>> => {
		const existing = openTools.get(index);
		if (existing) {
			return existing;
		}
		// A tool call ends the text block; Anthropic blocks are sequential.
		closeText();
		const blockIndex = nextIndex++;
		const fn = isObject(fragment.function) ? fragment.function as LocalModelJsonBody : undefined;
		// The id and name arrive on the opening fragment; apply them before emitting the block so
		// the SDK sees a complete `tool_use` header, as the Anthropic protocol requires.
		const tool = {
			index: blockIndex,
			callId: typeof fragment.id === 'string' && fragment.id.length ? fragment.id : `toolu_${generateUuid().replace(/-/g, '').slice(0, 20)}`,
			name: typeof fn?.name === 'string' ? fn.name : '',
			args: '',
		};
		openTools.set(index, tool);
		emit('content_block_start', { type: 'content_block_start', index: blockIndex, content_block: { type: 'tool_use', id: tool.callId, name: tool.name, input: {} } });
		return tool;
	};

	emit('message_start', {
		type: 'message_start',
		message: {
			id: options.messageId,
			type: 'message',
			role: 'assistant',
			content: [],
			model: options.model,
			stop_reason: null,
			stop_sequence: null,
			usage: { input_tokens: 0, output_tokens: 0 },
		},
	});

	const parser = new SSEParser(event => {
		if (event.data === '[DONE]') {
			return;
		}
		let payload: unknown;
		try {
			payload = JSON.parse(event.data);
		} catch {
			return;
		}
		if (!isObject(payload) || !Array.isArray(payload.choices) || !isObject(payload.choices[0])) {
			return;
		}
		const choice = payload.choices[0] as LocalModelJsonBody;
		const delta = isObject(choice.delta) ? choice.delta : undefined;
		if (delta) {
			if (typeof delta.content === 'string' && delta.content.length) {
				const text = ensureText();
				text.text += delta.content;
				emit('content_block_delta', { type: 'content_block_delta', index: text.index, delta: { type: 'text_delta', text: delta.content } });
			}
			if (Array.isArray(delta.tool_calls)) {
				for (let i = 0; i < delta.tool_calls.length; i++) {
					const fragment = delta.tool_calls[i];
					if (!isObject(fragment)) {
						continue;
					}
					const toolIndex = typeof fragment.index === 'number' ? fragment.index : i;
					const isNew = !openTools.has(toolIndex);
					const tool = ensureTool(toolIndex, fragment);
					if (isObject(fragment.function)) {
						const fn = fragment.function as LocalModelJsonBody;
						// A new tool's name was applied on the opening fragment inside ensureTool.
						if (!isNew && typeof fn.name === 'string') {
							tool.name += fn.name;
						}
						if (typeof fn.arguments === 'string' && fn.arguments.length) {
							tool.args += fn.arguments;
							emit('content_block_delta', { type: 'content_block_delta', index: tool.index, delta: { type: 'input_json_delta', partial_json: fn.arguments } });
						}
					}
				}
			}
		}
		if (typeof choice.finish_reason === 'string' && choice.finish_reason.length) {
			finishReason = choice.finish_reason;
			closeAll();
		}
	});

	const reader = source.getReader();
	let failed = false;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) {
				break;
			}
			if (value) {
				parser.feed(value);
			}
		}
	} catch {
		failed = true;
	} finally {
		try {
			reader.releaseLock();
		} catch { /* already released */ }
	}
	const stopReason = anthropicStopReason(finishReason);
	if (failed) {
		emit('error', { type: 'error', error: { type: 'api_error', message: 'The local model stream ended unexpectedly.' } });
		return { outcome: 'failed', content, stopReason };
	}
	closeAll();
	emit('message_delta', { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 0 } });
	emit('message_stop', { type: 'message_stop' });
	return { outcome: 'completed', content, stopReason };
}
