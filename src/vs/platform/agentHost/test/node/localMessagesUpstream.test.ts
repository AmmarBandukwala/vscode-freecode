/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type * as http from 'http';
import type { AddressInfo } from 'net';
import { Event } from '../../../../base/common/event.js';
import { NullLogService } from '../../../log/common/log.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import type { ILocalModelSetupService } from '../../node/localModels/localModelSetupService.js';
import type { ILocalModelProvider, LocalModelProviderSelection } from '../../node/localModels/localModelProvider.js';
import { LocalModelServingError, type IDirectFamilyLookup, type ILocalModelLiveGates, type ILocalModelLoopbackEndpoint, type IQueuedSlotOptions, type IServingAccess, type IServingIdentity, type IServingLease, type IServingSnapshot, type IServingSlot } from '../../node/localModels/shim/servingAccess.js';
import { LocalMessagesUpstream } from '../../node/localModels/upstreams/localMessagesUpstream.js';

// #region Fakes

const ALIAS = 'mai-code';
const SELECTION_ID = `vscode-on-device/${ALIAS}`;

/** Canned llama.cpp chat/completions SSE: text deltas, then finish. */
const CANNED_TEXT_SSE = [
	'data: ' + JSON.stringify({ choices: [{ delta: { content: 'Hello ' } }] }) + '\n\n',
	'data: ' + JSON.stringify({ choices: [{ delta: { content: 'world' } }] }) + '\n\n',
	'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n\n',
	'data: [DONE]\n\n'
].join('');

/** Canned llama.cpp chat/completions SSE: text, then a split function call, then finish. */
const CANNED_TOOL_SSE = [
	'data: ' + JSON.stringify({ choices: [{ delta: { content: 'Running' } }] }) + '\n\n',
	'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'shell', arguments: '{"cm' } }] } }] }) + '\n\n',
	'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'd":"ls"}' } }] } }] }) + '\n\n',
	'data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] }) + '\n\n',
	'data: [DONE]\n\n'
].join('');

interface IStubServer {
	readonly url: string;
	close(): void;
	lastBody(): string;
	lastAuth(): string;
}

let _httpModule: typeof http | undefined;
async function getHttp(): Promise<typeof http> {
	if (!_httpModule) {
		_httpModule = await import('http');
	}
	return _httpModule;
}

async function startStubLlamaServer(sse: string, destroyMidStream = false): Promise<IStubServer> {
	const httpMod = await getHttp();
	return new Promise(resolve => {
		let last = '';
		let lastAuth = '';
		const server = httpMod.createServer((req, res) => {
			let body = '';
			req.on('data', c => body += c);
			req.on('end', () => {
				last = body;
				lastAuth = String(req.headers.authorization ?? '');
				res.writeHead(200, { 'Content-Type': 'text/event-stream' });
				if (destroyMidStream) {
					// Flush the canned events first so the failure lands mid-body, not before the headers.
					res.write(sse, () => res.destroy());
					return;
				}
				res.end(sse);
			});
		});
		server.listen(0, '127.0.0.1', () => {
			const port = (server.address() as AddressInfo).port;
			resolve({ url: `http://127.0.0.1:${port}`, close: () => server.close(), lastBody: () => last, lastAuth: () => lastAuth });
		});
	});
}

class FakeServingAccess implements IServingAccess {

	leaseCount = 0;
	slotCount = 0;
	liveLeases = 0;
	liveSlots = 0;
	ensureStartedCalls: string[] = [];
	ensureStartedError: Error | undefined;
	gates: ILocalModelLiveGates = { enabled: true, accountGate: true, useInAuto: false };
	readonly families = new Map<string, IDirectFamilyLookup>();

	constructor(private _snapshot: IServingSnapshot | undefined) { }

	getGates(): ILocalModelLiveGates {
		return this.gates;
	}

	getAccountGeneration(): number {
		return 1;
	}

	getActiveServing(): IServingSnapshot | undefined {
		return this._snapshot;
	}

	getHeldServing(): IServingSnapshot | undefined {
		return undefined;
	}

	isEndpointDown(): boolean {
		return false;
	}

	markEndpointDown(): void { /* no-op */ }

	acquireServingLease(identity: IServingIdentity): IServingLease | undefined {
		this.leaseCount++;
		if (!this._snapshot || this._snapshot.identity.servingGeneration !== identity.servingGeneration) {
			return undefined;
		}
		this.liveLeases++;
		let released = false;
		return {
			identity,
			dispose: () => {
				if (!released) {
					released = true;
					this.liveLeases--;
				}
			},
		};
	}

	tryAcquireSlot(lease: IServingLease): IServingSlot | undefined {
		return { servingGeneration: lease.identity.servingGeneration, dispose: () => { /* no-op */ } };
	}

	async acquireSlot(lease: IServingLease, _options: IQueuedSlotOptions): Promise<IServingSlot> {
		this.slotCount++;
		this.liveSlots++;
		let released = false;
		return {
			servingGeneration: lease.identity.servingGeneration,
			dispose: () => {
				if (!released) {
					released = true;
					this.liveSlots--;
				}
			},
		};
	}

	async ensureStarted(familyId: string, _signal: AbortSignal): Promise<IServingSnapshot> {
		this.ensureStartedCalls.push(familyId);
		if (this.ensureStartedError) {
			throw this.ensureStartedError;
		}
		if (!this._snapshot || this._snapshot.identity.familyId !== familyId) {
			throw new LocalModelServingError('startFailed', 'no such family');
		}
		return this._snapshot;
	}

	findFamilyByAlias(alias: string): IDirectFamilyLookup | undefined {
		return this.families.get(alias.toLowerCase());
	}
}

class FakeLocalModelSetupService implements ILocalModelSetupService {
	declare readonly _serviceBrand: undefined;
	readonly isLocalAgentHost = true;
	readonly onDidChangeProvider = Event.None;
	readonly provider: ILocalModelProvider | undefined = undefined;
	constructor(public serving: IServingAccess | undefined) { }
	get servingAccess(): IServingAccess | undefined {
		return this.serving;
	}
	applySelection(_selection: LocalModelProviderSelection): ILocalModelProvider | undefined {
		return undefined;
	}
}

function makeSnapshot(endpoint: ILocalModelLoopbackEndpoint): IServingSnapshot {
	return {
		identity: { familyId: 'fam-1', contentId: 'content-1', capiId: 'mai-code-1.1-local', alias: ALIAS, servingGeneration: 7 },
		displayName: 'MAI Code',
		server: 'ready',
		autoEligible: true,
		swapInProgress: false,
		endpoint,
		props: { nCtx: 8192, totalSlots: 2 },
		limits: { maxContextWindowTokens: 8192, maxPromptTokens: 6144, maxOutputTokens: 2048 },
	};
}

// #endregion

// #region Helpers

/** An Anthropic `/v1/messages` body as the Claude SDK sends it: `system` as a content-block array. */
function messagesBody(model: string): string {
	return JSON.stringify({
		model,
		stream: true,
		system: [{ type: 'text', text: 'You are helpful.' }],
		messages: [
			{ role: 'user', content: 'list files' },
			{ role: 'assistant', content: [{ type: 'tool_use', id: 'tu_1', name: 'shell', input: { cmd: 'ls' } }] },
			{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'file1\nfile2' }] },
		],
		tools: [{ name: 'shell', description: 'Run a command', input_schema: { type: 'object' } }],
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

suite('LocalMessagesUpstream', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let stub: IStubServer;
	let serving: FakeServingAccess;
	let upstream: LocalMessagesUpstream;

	async function setUp(opts?: { sse?: string; destroyMidStream?: boolean; familyState?: 'active' | 'incoming' | 'inactive'; gates?: boolean; snapshot?: boolean }): Promise<void> {
		stub = await startStubLlamaServer(opts?.sse ?? CANNED_TEXT_SSE, opts?.destroyMidStream);
		const endpoint: ILocalModelLoopbackEndpoint = { baseUrl: stub.url, apiKey: 'test-key' };
		serving = new FakeServingAccess(opts?.snapshot === false ? undefined : makeSnapshot(endpoint));
		serving.families.set(ALIAS, { familyId: 'fam-1', displayName: 'MAI Code', state: opts?.familyState ?? 'active' });
		if (opts?.gates === false) {
			serving.gates = { enabled: false, accountGate: true, useInAuto: false };
		}
		upstream = store.add(new LocalMessagesUpstream(new FakeLocalModelSetupService(serving), new NullLogService()));
	}

	teardown(() => {
		stub?.close();
	});

	test('serves a text turn as a valid Anthropic event sequence ending message_stop', async () => {
		await setUp();
		assert.strictEqual(upstream.servesModel(SELECTION_ID), true);
		const result = await upstream.respondToMessages(messagesBody(SELECTION_ID), new AbortController().signal);
		assert.strictEqual(result.status, 200);
		assert.strictEqual(result.headers['content-type'], 'text/event-stream');
		const events = parseSse(await readAll(result.body));
		assert.strictEqual(events[0].event, 'message_start');
		assert.strictEqual(events[0].data.message.role, 'assistant');
		assert.strictEqual(events.at(-1)?.event, 'message_stop');
		// text block: start → deltas → stop, with the deltas carrying the joined text
		const starts = events.filter(e => e.event === 'content_block_start');
		assert.strictEqual(starts[0].data.content_block.type, 'text');
		const deltas = events.filter(e => e.event === 'content_block_delta');
		assert.strictEqual(deltas.map(e => e.data.delta.text).join(''), 'Hello world');
		assert.ok(events.some(e => e.event === 'content_block_stop'));
		const messageDelta = events.find(e => e.event === 'message_delta');
		assert.strictEqual(messageDelta?.data.delta.stop_reason, 'end_turn');
		// the bridge saw a chat/completions request: system array joined, alias model, endpoint key
		const forwarded = JSON.parse(stub.lastBody());
		assert.strictEqual(forwarded.model, ALIAS);
		assert.strictEqual(forwarded.messages[0].role, 'system');
		assert.strictEqual(forwarded.messages[0].content, 'You are helpful.');
		assert.strictEqual(forwarded.messages[1].content, 'list files');
		assert.strictEqual(forwarded.tools[0].function.name, 'shell');
		assert.strictEqual(forwarded.max_tokens, 100);
		assert.strictEqual(stub.lastAuth(), 'Bearer test-key');
	});

	test('a plain-string system prompt maps to the leading system message', async () => {
		await setUp();
		const body = JSON.stringify({ model: SELECTION_ID, stream: true, system: 'Be terse.', messages: [{ role: 'user', content: 'hi' }], max_tokens: 10 });
		const result = await upstream.respondToMessages(body, new AbortController().signal);
		await readAll(result.body);
		const forwarded = JSON.parse(stub.lastBody());
		assert.strictEqual(forwarded.messages[0].role, 'system');
		assert.strictEqual(forwarded.messages[0].content, 'Be terse.');
	});

	test('tool history maps to tool_calls and role:tool messages', async () => {
		await setUp();
		const result = await upstream.respondToMessages(messagesBody(SELECTION_ID), new AbortController().signal);
		await readAll(result.body);
		const forwarded = JSON.parse(stub.lastBody());
		const assistant = forwarded.messages.find((m: any) => m.role === 'assistant');
		assert.strictEqual(assistant.tool_calls[0].id, 'tu_1');
		assert.strictEqual(assistant.tool_calls[0].function.name, 'shell');
		assert.strictEqual(assistant.tool_calls[0].function.arguments, '{"cmd":"ls"}');
		const tool = forwarded.messages.find((m: any) => m.role === 'tool');
		assert.strictEqual(tool.tool_call_id, 'tu_1');
		assert.strictEqual(tool.content, 'file1\nfile2');
	});

	test('a function call is emitted as a tool_use block with reassembled input', async () => {
		await setUp({ sse: CANNED_TOOL_SSE });
		const result = await upstream.respondToMessages(messagesBody(SELECTION_ID), new AbortController().signal);
		const events = parseSse(await readAll(result.body));
		const toolStart = events.find(e => e.event === 'content_block_start' && e.data.content_block.type === 'tool_use');
		assert.ok(toolStart, 'expected a tool_use content block');
		assert.strictEqual(toolStart.data.content_block.name, 'shell');
		const jsonDeltas = events.filter(e => e.event === 'content_block_delta' && e.data.delta.type === 'input_json_delta');
		assert.strictEqual(jsonDeltas.map(e => e.data.delta.partial_json).join(''), '{"cmd":"ls"}');
		const messageDelta = events.find(e => e.event === 'message_delta');
		assert.strictEqual(messageDelta?.data.delta.stop_reason, 'tool_use');
		assert.strictEqual(events.at(-1)?.event, 'message_stop');
	});

	test('mid-stream server failure emits an Anthropic error event and closes', async () => {
		await setUp({ sse: CANNED_TEXT_SSE, destroyMidStream: true });
		const result = await upstream.respondToMessages(messagesBody(SELECTION_ID), new AbortController().signal);
		assert.strictEqual(result.status, 200);
		const events = parseSse(await readAll(result.body));
		assert.strictEqual(events.at(-1)?.event, 'error');
		assert.strictEqual(serving.liveLeases, 0);
	});

	test('a non-streaming request returns a single Anthropic Message JSON', async () => {
		await setUp();
		const body = JSON.stringify({ model: SELECTION_ID, system: 'Be terse.', messages: [{ role: 'user', content: 'hi' }], max_tokens: 10 });
		const result = await upstream.respondToMessages(body, new AbortController().signal);
		assert.strictEqual(result.status, 200);
		assert.strictEqual(result.headers['content-type'], 'application/json');
		const message = JSON.parse(await readAll(result.body));
		assert.strictEqual(message.type, 'message');
		assert.strictEqual(message.role, 'assistant');
		assert.strictEqual(message.stop_reason, 'end_turn');
		assert.strictEqual(message.content[0].text, 'Hello world');
		assert.strictEqual(serving.liveLeases, 0);
	});

	test('a non-streaming tool call returns a tool_use content block', async () => {
		await setUp({ sse: CANNED_TOOL_SSE });
		const body = JSON.stringify({ model: SELECTION_ID, messages: [{ role: 'user', content: 'ls' }], max_tokens: 10 });
		const result = await upstream.respondToMessages(body, new AbortController().signal);
		const message = JSON.parse(await readAll(result.body));
		assert.strictEqual(message.stop_reason, 'tool_use');
		const toolUse = message.content.find((b: any) => b.type === 'tool_use');
		assert.strictEqual(toolUse.name, 'shell');
		assert.deepStrictEqual(toolUse.input, { cmd: 'ls' });
	});

	test('unknown model id is a 404 and acquires no serving lease', async () => {
		await setUp();
		assert.strictEqual(upstream.servesModel('vscode-on-device/not-installed'), false);
		const result = await upstream.respondToMessages(messagesBody('vscode-on-device/not-installed'), new AbortController().signal);
		assert.ok(result.status >= 400 && result.status < 500, `expected 4xx, got ${result.status}`);
		await readAll(result.body);
		assert.strictEqual(serving.leaseCount, 0);
		assert.strictEqual(serving.ensureStartedCalls.length, 0);
	});

	test('inactive family fails closed with 409 and never starts or swaps', async () => {
		await setUp({ familyState: 'inactive' });
		const result = await upstream.respondToMessages(messagesBody(SELECTION_ID), new AbortController().signal);
		assert.strictEqual(result.status, 409);
		await readAll(result.body);
		assert.strictEqual(serving.ensureStartedCalls.length, 0);
		assert.strictEqual(serving.leaseCount, 0);
	});

	test('disabled gate is a 503 with no lease', async () => {
		await setUp({ gates: false });
		const result = await upstream.respondToMessages(messagesBody(SELECTION_ID), new AbortController().signal);
		assert.strictEqual(result.status, 503);
		await readAll(result.body);
		assert.strictEqual(serving.leaseCount, 0);
	});

	test('non-local model ids are never claimed', async () => {
		await setUp();
		assert.strictEqual(upstream.servesModel('claude-sonnet-4-5'), false);
		assert.strictEqual(upstream.servesModel(undefined), false);
	});

	test('lease and slot are released when the stream completes', async () => {
		await setUp();
		const result = await upstream.respondToMessages(messagesBody(SELECTION_ID), new AbortController().signal);
		assert.strictEqual(serving.liveLeases, 1);
		assert.strictEqual(serving.liveSlots, 1);
		await readAll(result.body);
		assert.strictEqual(serving.liveLeases, 0);
		assert.strictEqual(serving.liveSlots, 0);
	});
});
