/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../base/common/event.js';
import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { NullLogService } from '../../../log/common/log.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import type { IByokLmBridgeRegistry } from '../../node/byokLmBridgeRegistry.js';
import type { IByokLmBridgeConnection, IByokLmChatRequest, IByokLmChatResult, IByokLmFunctionCallItem, IByokLmFunctionCallOutputItem, IByokLmFunctionTool, IByokLmMessageItem, IByokLmModelInfo, IByokLmStreamDeltaBody, IByokLmTextPart } from '../../common/agentHostByokLm.js';
import { ByokMessagesUpstream, ByokResponsesUpstream } from '../../node/byokLm/upstreams/byokUpstreams.js';

// #region Fakes

const VENDOR = 'ollama';
const MODEL_ID = 'qwen3-coder';
const AGENT_MODEL_ID = `${VENDOR}/${MODEL_ID}`;

const MODEL_INFO: IByokLmModelInfo = {
	vendor: VENDOR,
	id: MODEL_ID,
	modelIdentifier: `${VENDOR}/${MODEL_ID}`,
	maxOutputTokens: 2048,
};

/** One renderer connection: records the request, replays canned deltas then the authoritative result. */
class FakeByokLmBridgeConnection implements IByokLmBridgeConnection {

	readonly requests: IByokLmChatRequest[] = [];
	result: IByokLmChatResult = { output: [{ type: 'message', content: [{ type: 'text', text: 'Hello world' }] }] };
	deltas: readonly IByokLmStreamDeltaBody[] = [{ kind: 'text', delta: 'Hello world' }];
	throws: Error | undefined;
	/** When set, `chat` delivers its deltas but never settles, keeping the stream open. */
	pending = false;

	private readonly _onDidDelta = new Emitter<{ requestId: string } & IByokLmStreamDeltaBody>();
	readonly onDidDelta = this._onDidDelta.event;

	private readonly _onDidChangeModels = new Emitter<IByokLmModelInfo[]>();
	readonly onDidChangeModels = this._onDidChangeModels.event;

	async chat(request: IByokLmChatRequest): Promise<IByokLmChatResult> {
		this.requests.push(request);
		if (request.requestId) {
			for (const delta of this.deltas) {
				this._onDidDelta.fire({ requestId: request.requestId, ...delta });
			}
		}
		if (this.pending) {
			return new Promise<IByokLmChatResult>(() => { /* never settles */ });
		}
		if (this.throws) {
			throw this.throws;
		}
		return this.result;
	}
}

class FakeByokLmBridgeRegistry implements IByokLmBridgeRegistry {

	declare readonly _serviceBrand: undefined;

	models: readonly IByokLmModelInfo[] = [MODEL_INFO];
	connection: FakeByokLmBridgeConnection | undefined;

	constructor() {
		this.connection = new FakeByokLmBridgeConnection();
	}

	register(): IDisposable {
		return toDisposable(() => { /* no-op */ });
	}

	getModels(): readonly IByokLmModelInfo[] {
		return this.models;
	}

	getServingConnection(): IByokLmBridgeConnection | undefined {
		return this.connection;
	}

	async whenModelAvailable(): Promise<boolean> {
		return this.models.some(model => `${model.vendor}/${model.id}` === AGENT_MODEL_ID);
	}

	onDidChangeModels(): IDisposable {
		return toDisposable(() => { /* no-op */ });
	}
}

// #endregion

// #region Helpers

function responsesBody(model: string, stream: boolean): string {
	return JSON.stringify({
		model,
		stream,
		instructions: 'You are terse.',
		input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] }],
		tools: [{ type: 'function', name: 'shell', description: 'Run a command', parameters: { type: 'object' } }],
		max_output_tokens: 100,
	});
}

function messagesBody(model: string, stream: boolean): string {
	return JSON.stringify({
		model,
		stream,
		system: [{ type: 'text', text: 'You are terse.' }],
		messages: [
			{ role: 'user', content: 'list files' },
			{ role: 'assistant', content: [{ type: 'tool_use', id: 'tu_1', name: 'shell', input: { cmd: 'ls' } }] },
			{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'file1\nfile2' }] },
		],
		tools: [{ name: 'shell', description: 'Run a command', input_schema: { type: 'object' } }],
		max_tokens: 100,
	});
}

/** A conversation whose last turn is plain user prose, the shape an empty answer is judged against. */
function plainMessagesBody(model: string, stream: boolean): string {
	return JSON.stringify({
		model,
		stream,
		messages: [{ role: 'user', content: 'hi' }],
		max_tokens: 100,
	});
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<string> {
	const reader = stream.getReader();
	const parts: string[] = [];
	const decoder = new TextDecoder();
	while (true) {
		const { done, value } = await reader.read();
		if (done) {
			break;
		}
		if (value) {
			parts.push(decoder.decode(value, { stream: true }));
		}
	}
	return parts.join('');
}

function parseSse(text: string): { event: string; data: any }[] {
	const events: { event: string; data: any }[] = [];
	for (const frame of text.split('\n\n')) {
		const ev = /^event: (.+)$/m.exec(frame);
		const data = /^data: (.+)$/m.exec(frame);
		if (ev && data) {
			events.push({ event: ev[1], data: JSON.parse(data[1]) });
		}
	}
	return events;
}

// #endregion

suite('ByokUpstreams', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let registry: FakeByokLmBridgeRegistry;
	let connection: FakeByokLmBridgeConnection;
	let responses: ByokResponsesUpstream;
	let messages: ByokMessagesUpstream;

	function setUp(): void {
		registry = new FakeByokLmBridgeRegistry();
		connection = registry.connection!;
		responses = store.add(new ByokResponsesUpstream(registry, new NullLogService()));
		messages = store.add(new ByokMessagesUpstream(registry, new NullLogService()));
	}

	// #region Model claiming

	test('a BYOK-shaped id is claimed and a provider-local id is not', () => {
		setUp();
		assert.strictEqual(responses.servesModel(AGENT_MODEL_ID), true);
		assert.strictEqual(messages.servesModel(AGENT_MODEL_ID), true);
		// A grouped provider still has one vendor segment; the rest is the selection id.
		assert.strictEqual(responses.servesModel('openai/group/gpt-mini'), true);
	});

	test('cloud ids, on-device ids and a missing id are never claimed', () => {
		setUp();
		for (const id of ['gpt-5.1-codex', 'claude-sonnet-4-5', 'vscode-on-device/mai-code', undefined]) {
			assert.strictEqual(responses.servesModel(id), false, `responses claimed ${id}`);
			assert.strictEqual(messages.servesModel(id), false, `messages claimed ${id}`);
		}
	});

	// #endregion

	// #region Responses wire (codex)

	test('a responses request reaches the bridge translated and streams Responses SSE back', async () => {
		setUp();
		const result = await responses.respondToResponses(responsesBody(AGENT_MODEL_ID, true), new AbortController().signal);
		assert.strictEqual(result.status, 200);
		assert.strictEqual(result.headers['content-type'], 'text/event-stream');

		const sent = connection.requests[0];
		assert.strictEqual(sent.vendor, VENDOR);
		assert.strictEqual(sent.modelId, MODEL_ID);
		assert.strictEqual(sent.instructions, 'You are terse.');
		assert.strictEqual(sent.input[0].type, 'message');
		assert.strictEqual(((sent.input[0] as IByokLmMessageItem).content[0] as IByokLmTextPart).text, 'hi');
		assert.strictEqual(sent.tools?.[0].name, 'shell');
		assert.strictEqual((sent.modelOptions as { max_tokens?: number }).max_tokens, 100);
		assert.ok(sent.requestId, 'a streamed request must be named so deltas route back to it');

		const events = parseSse(await readAll(result.body));
		assert.strictEqual(events[0].event, 'response.created');
		const textDeltas = events.filter(e => e.event === 'response.output_text.delta');
		assert.strictEqual(textDeltas.map(e => e.data.delta).join(''), 'Hello world');
		assert.strictEqual(events.at(-1)?.event, 'response.completed');
	});

	test('a non-streaming responses request answers with a single Responses JSON body', async () => {
		setUp();
		const result = await responses.respondToResponses(responsesBody(AGENT_MODEL_ID, false), new AbortController().signal);
		assert.strictEqual(result.status, 200);
		assert.strictEqual(result.headers['content-type'], 'application/json');
		assert.ok(!connection.requests[0].requestId, 'a buffered request must not be named');
		const body = JSON.parse(await readAll(result.body));
		assert.strictEqual(body.output[0].type, 'message');
		assert.strictEqual(body.output[0].content[0].text, 'Hello world');
	});

	test('a tool call streams as a function_call item and completes with tool_use', async () => {
		setUp();
		connection.deltas = [{ kind: 'toolCall', callId: 'call_1', name: 'shell', isCustom: false, value: '{"cmd":"ls"}' }];
		connection.result = { output: [{ type: 'function_call', callId: 'call_1', name: 'shell', argumentsJson: '{"cmd":"ls"}' }] };
		const result = await responses.respondToResponses(responsesBody(AGENT_MODEL_ID, true), new AbortController().signal);
		const events = parseSse(await readAll(result.body));
		const added = events.find(e => e.event === 'response.output_item.added');
		assert.strictEqual(added?.data.item.type, 'function_call');
		const completed = events.at(-1);
		assert.strictEqual(completed?.event, 'response.completed');
		assert.strictEqual(completed?.data.response.output[0].name, 'shell');
	});

	// #endregion

	// #region Messages wire (claude)

	test('a messages request reaches the bridge translated and streams Anthropic SSE back', async () => {
		setUp();
		const result = await messages.respondToMessages(messagesBody(AGENT_MODEL_ID, true), new AbortController().signal);
		assert.strictEqual(result.status, 200);
		assert.strictEqual(result.headers['content-type'], 'text/event-stream');

		const sent = connection.requests[0];
		assert.strictEqual(sent.vendor, VENDOR);
		assert.strictEqual(sent.modelId, MODEL_ID);
		assert.strictEqual(sent.instructions, 'You are terse.');
		assert.strictEqual(((sent.input[0] as IByokLmMessageItem).content[0] as IByokLmTextPart).text, 'list files');
		assert.strictEqual(sent.input[1].type, 'function_call');
		assert.strictEqual((sent.input[1] as IByokLmFunctionCallItem).argumentsJson, '{"cmd":"ls"}');
		assert.strictEqual(sent.input[2].type, 'function_call_output');
		assert.strictEqual((sent.input[2] as IByokLmFunctionCallOutputItem).output, 'file1\nfile2');
		assert.strictEqual(sent.tools?.[0].name, 'shell');
		assert.deepStrictEqual((sent.tools?.[0] as IByokLmFunctionTool).parametersSchema, { type: 'object' });
		assert.strictEqual((sent.modelOptions as { max_tokens?: number }).max_tokens, 100);

		const events = parseSse(await readAll(result.body));
		assert.strictEqual(events[0].event, 'message_start');
		const deltas = events.filter(e => e.event === 'content_block_delta');
		assert.strictEqual(deltas.map(e => e.data.delta.text).join(''), 'Hello world');
		assert.strictEqual(events.at(-1)?.event, 'message_stop');
	});

	test('a non-streaming messages request answers with one Anthropic Message', async () => {
		setUp();
		const result = await messages.respondToMessages(messagesBody(AGENT_MODEL_ID, false), new AbortController().signal);
		assert.strictEqual(result.status, 200);
		assert.strictEqual(result.headers['content-type'], 'application/json');
		const message = JSON.parse(await readAll(result.body));
		assert.strictEqual(message.type, 'message');
		assert.strictEqual(message.role, 'assistant');
		assert.strictEqual(message.content[0].text, 'Hello world');
		assert.strictEqual(message.stop_reason, 'end_turn');
	});

	test('a bridge tool call becomes an Anthropic tool_use block with tool_use stop reason', async () => {
		setUp();
		connection.deltas = [{ kind: 'toolCall', callId: 'call_1', name: 'shell', isCustom: false, value: '{"cmd":"ls"}' }];
		connection.result = { output: [{ type: 'function_call', callId: 'call_1', name: 'shell', argumentsJson: '{"cmd":"ls"}' }] };
		const result = await messages.respondToMessages(messagesBody(AGENT_MODEL_ID, true), new AbortController().signal);
		const events = parseSse(await readAll(result.body));
		const toolStart = events.find(e => e.event === 'content_block_start' && e.data.content_block.type === 'tool_use');
		assert.strictEqual(toolStart?.data.content_block.name, 'shell');
		const jsonDeltas = events.filter(e => e.event === 'content_block_delta' && e.data.delta.type === 'input_json_delta');
		assert.strictEqual(jsonDeltas.map(e => e.data.delta.partial_json).join(''), '{"cmd":"ls"}');
		assert.strictEqual(events.find(e => e.event === 'message_delta')?.data.delta.stop_reason, 'tool_use');
	});

	// #endregion

	// #region Failures

	test('a model absent from the BYOK snapshot is a 4xx and never reaches the bridge', async () => {
		setUp();
		registry.models = [];
		const responsesResult = await responses.respondToResponses(responsesBody(AGENT_MODEL_ID, true), new AbortController().signal);
		const messagesResult = await messages.respondToMessages(messagesBody(AGENT_MODEL_ID, true), new AbortController().signal);
		for (const result of [responsesResult, messagesResult]) {
			assert.ok(result.status >= 400 && result.status < 500, `expected 4xx, got ${result.status}`);
			await readAll(result.body);
		}
		assert.strictEqual(connection.requests.length, 0);
	});

	test('no serving renderer connection is a 503', async () => {
		setUp();
		registry.connection = undefined;
		const responsesResult = await responses.respondToResponses(responsesBody(AGENT_MODEL_ID, true), new AbortController().signal);
		const messagesResult = await messages.respondToMessages(messagesBody(AGENT_MODEL_ID, true), new AbortController().signal);
		for (const result of [responsesResult, messagesResult]) {
			assert.strictEqual(result.status, 503);
			await readAll(result.body);
		}
	});

	test('a bridge failure before any output keeps a JSON 502', async () => {
		setUp();
		connection.deltas = [];
		connection.throws = new Error('provider is down');
		for (const result of [
			await responses.respondToResponses(responsesBody(AGENT_MODEL_ID, true), new AbortController().signal),
			await messages.respondToMessages(messagesBody(AGENT_MODEL_ID, true), new AbortController().signal),
		]) {
			assert.strictEqual(result.status, 502);
			assert.ok((await readAll(result.body)).includes('provider is down'));
		}
	});

	test('a bridge failure after visible output closes the stream instead of failing it', async () => {
		setUp();
		connection.throws = new Error('provider died mid-stream');
		const result = await responses.respondToResponses(responsesBody(AGENT_MODEL_ID, true), new AbortController().signal);
		assert.strictEqual(result.status, 200);
		const events = parseSse(await readAll(result.body));
		assert.ok(events.some(e => e.event === 'response.output_text.delta'));
		assert.strictEqual(events.at(-1)?.event, 'response.completed');
	});

	test('an empty answer to a user message is a 4xx rather than an empty 200', async () => {
		setUp();
		connection.deltas = [];
		connection.result = { output: [] };
		const responsesResult = await responses.respondToResponses(responsesBody(AGENT_MODEL_ID, true), new AbortController().signal);
		const messagesResult = await messages.respondToMessages(plainMessagesBody(AGENT_MODEL_ID, true), new AbortController().signal);
		for (const result of [responsesResult, messagesResult]) {
			assert.ok(result.status >= 400 && result.status < 500, `expected 4xx, got ${result.status}`);
			await readAll(result.body);
		}
	});

	test('a bridge-reported error with no output is a 502', async () => {
		setUp();
		connection.deltas = [];
		connection.result = { output: [], error: 'model not loaded' };
		const result = await responses.respondToResponses(responsesBody(AGENT_MODEL_ID, true), new AbortController().signal);
		assert.strictEqual(result.status, 502);
		assert.ok((await readAll(result.body)).includes('model not loaded'));
	});

	test('an unparseable request body is a 400', async () => {
		setUp();
		const result = await responses.respondToResponses('{not json', new AbortController().signal);
		assert.strictEqual(result.status, 400);
		await readAll(result.body);
	});

	// #endregion

	// #region Cancellation

	test('an aborted caller signal closes the stream without a late completion', async () => {
		setUp();
		connection.pending = true;
		const ac = new AbortController();
		const result = await responses.respondToResponses(responsesBody(AGENT_MODEL_ID, true), ac.signal);
		const reader = result.body.getReader();
		const first = await reader.read();
		assert.ok(first.value);
		// The client goes away; whatever was queued still drains, but nothing after it does.
		ac.abort();
		reader.releaseLock();
		const rest = await readAll(result.body);
		assert.ok(!rest.includes('response.completed'), 'a closed stream must not gain a completion');
	});

	// #endregion

	// #region Availability

	test('whenModelAvailable is not required: a listed model serves immediately', async () => {
		setUp();
		const result = await responses.respondToResponses(responsesBody(AGENT_MODEL_ID, true), new AbortController().signal);
		assert.strictEqual(result.status, 200);
		await readAll(result.body);
	});

	test('a model the renderer reports under a provider group is claimed by its agent id', async () => {
		setUp();
		registry.models = [{ vendor: 'openai', id: 'gpt-mini', modelIdentifier: 'openai/team/gpt-mini' }];
		const upstream = store.add(new ByokResponsesUpstream(registry, new NullLogService()));
		assert.strictEqual(upstream.servesModel('openai/team/gpt-mini'), true);
		const result = await upstream.respondToResponses(responsesBody('openai/team/gpt-mini', false), new AbortController().signal);
		assert.strictEqual(result.status, 200);
		await readAll(result.body);
		assert.strictEqual(connection.requests[0].vendor, 'openai');
		assert.strictEqual(connection.requests[0].modelId, 'team/gpt-mini');
	});

	// #endregion
});
