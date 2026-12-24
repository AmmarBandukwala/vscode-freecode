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
import { LocalResponsesUpstream } from '../../node/localModels/upstreams/localResponsesUpstream.js';

// #region Fakes

const ALIAS = 'mai-code';
const SELECTION_ID = `vscode-on-device/${ALIAS}`;

/** Canned llama.cpp chat/completions SSE: text deltas, then a split function call, then [DONE]. */
const CANNED_SSE = [
	'data: ' + JSON.stringify({ choices: [{ delta: { content: 'Hello ' } }] }) + '\n\n',
	'data: ' + JSON.stringify({ choices: [{ delta: { content: 'world' } }] }) + '\n\n',
	'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'shell', arguments: '{"cm' } }] } }] }) + '\n\n',
	'data: ' + JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'd":"ls"}' } }] } }] }) + '\n\n',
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

async function startStubLlamaServer(sse: string = CANNED_SSE, destroyMidStream = false): Promise<IStubServer> {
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

function responsesBody(model: string): string {
	return JSON.stringify({
		model,
		stream: true,
		instructions: 'You are helpful.',
		input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'list files' }] }],
		tools: [{ type: 'function', name: 'shell', parameters: { type: 'object' } }],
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

suite('LocalResponsesUpstream', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let stub: IStubServer;
	let serving: FakeServingAccess;
	let upstream: LocalResponsesUpstream;

	async function setUp(opts?: { destroyMidStream?: boolean; familyState?: 'active' | 'incoming' | 'inactive'; gates?: boolean; snapshot?: boolean }): Promise<void> {
		stub = await startStubLlamaServer(CANNED_SSE, opts?.destroyMidStream);
		const endpoint: ILocalModelLoopbackEndpoint = { baseUrl: stub.url, apiKey: 'test-key' };
		serving = new FakeServingAccess(opts?.snapshot === false ? undefined : makeSnapshot(endpoint));
		serving.families.set(ALIAS, { familyId: 'fam-1', displayName: 'MAI Code', state: opts?.familyState ?? 'active' });
		if (opts?.gates === false) {
			serving.gates = { enabled: false, accountGate: true, useInAuto: false };
		}
		upstream = store.add(new LocalResponsesUpstream(new FakeLocalModelSetupService(serving), new NullLogService()));
	}

	teardown(() => {
		stub?.close();
	});

	test('serves a responses request as completed responses SSE from the bridge', async () => {
		await setUp();
		assert.strictEqual(upstream.servesModel(SELECTION_ID), true);
		const result = await upstream.respondToResponses(responsesBody(SELECTION_ID), new AbortController().signal);
		assert.strictEqual(result.status, 200);
		assert.strictEqual(result.headers['content-type'], 'text/event-stream');
		const events = parseSse(await readAll(result.body));
		assert.strictEqual(events[0].event, 'response.created');
		assert.strictEqual(events.at(-1)?.event, 'response.completed');
		const output = events.at(-1)!.data.response.output;
		const textItem = output.find((item: any) => item.type === 'message');
		assert.strictEqual(textItem.content[0].text, 'Hello world');
		// the bridge saw a chat/completions request for the alias, with the endpoint key
		const forwarded = JSON.parse(stub.lastBody());
		assert.strictEqual(forwarded.model, ALIAS);
		assert.strictEqual(forwarded.messages[0].role, 'system');
		assert.strictEqual(forwarded.messages[1].content, 'list files');
		assert.strictEqual(forwarded.tools[0].function.name, 'shell');
		assert.strictEqual(stub.lastAuth(), 'Bearer test-key');
	});

	test('function-call round trip survives translation', async () => {
		await setUp();
		const result = await upstream.respondToResponses(responsesBody(SELECTION_ID), new AbortController().signal);
		const events = parseSse(await readAll(result.body));
		const argDeltas = events.filter(e => e.event === 'response.function_call_arguments.delta');
		assert.strictEqual(argDeltas.length, 2);
		const completed = events.at(-1)!.data.response.output;
		const toolItem = completed.find((item: any) => item.type === 'function_call');
		assert.strictEqual(toolItem.name, 'shell');
		assert.strictEqual(toolItem.arguments, '{"cmd":"ls"}');
		assert.strictEqual(toolItem.call_id, 'call_1');
	});

	test('unknown model id is a 404 and acquires no serving lease', async () => {
		await setUp();
		assert.strictEqual(upstream.servesModel('vscode-on-device/not-installed'), false);
		const result = await upstream.respondToResponses(responsesBody('vscode-on-device/not-installed'), new AbortController().signal);
		assert.ok(result.status >= 400 && result.status < 500, `expected 4xx, got ${result.status}`);
		await readAll(result.body);
		assert.strictEqual(serving.leaseCount, 0);
		assert.strictEqual(serving.ensureStartedCalls.length, 0);
	});

	test('inactive family fails closed with 409 and never starts or swaps', async () => {
		await setUp({ familyState: 'inactive' });
		const result = await upstream.respondToResponses(responsesBody(SELECTION_ID), new AbortController().signal);
		assert.strictEqual(result.status, 409);
		await readAll(result.body);
		assert.strictEqual(serving.ensureStartedCalls.length, 0);
		assert.strictEqual(serving.leaseCount, 0);
	});

	test('disabled gate is a 503 with no lease', async () => {
		await setUp({ gates: false });
		const result = await upstream.respondToResponses(responsesBody(SELECTION_ID), new AbortController().signal);
		assert.strictEqual(result.status, 503);
		await readAll(result.body);
		assert.strictEqual(serving.leaseCount, 0);
	});

	test('non-local model ids are never claimed', async () => {
		await setUp();
		assert.strictEqual(upstream.servesModel('gpt-5'), false);
		assert.strictEqual(upstream.servesModel(undefined), false);
	});

	test('lease and slot are released when the stream completes', async () => {
		await setUp();
		const result = await upstream.respondToResponses(responsesBody(SELECTION_ID), new AbortController().signal);
		assert.strictEqual(serving.liveLeases, 1);
		assert.strictEqual(serving.liveSlots, 1);
		await readAll(result.body);
		assert.strictEqual(serving.liveLeases, 0);
		assert.strictEqual(serving.liveSlots, 0);
	});

	test('mid-stream server failure emits response.failed and closes', async () => {
		await setUp({ destroyMidStream: true });
		const result = await upstream.respondToResponses(responsesBody(SELECTION_ID), new AbortController().signal);
		assert.strictEqual(result.status, 200);
		const events = parseSse(await readAll(result.body));
		assert.strictEqual(events.at(-1)?.event, 'response.failed');
		assert.strictEqual(serving.liveLeases, 0);
	});
});
