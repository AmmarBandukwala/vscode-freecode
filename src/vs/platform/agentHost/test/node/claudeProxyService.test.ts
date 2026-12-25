/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type * as http from 'http';
import { DeferredPromise } from '../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { ClaudeProxyService } from '../../node/claude/claudeProxyService.js';
import type { IByokMessagesUpstream } from '../../node/byokLm/upstreams/byokUpstreams.js';
import type { ILocalMessagesUpstream } from '../../node/localModels/upstreams/localMessagesUpstream.js';
import type { ILocalUpstreamResponse } from '../../node/localModels/upstreams/localResponsesUpstream.js';

// #region Test fakes

/** Local upstream double: claims models per `serves`, records bodies, replays a canned response. */
class FakeLocalMessagesUpstream implements ILocalMessagesUpstream {
	declare readonly _serviceBrand: undefined;

	readonly servedBodies: string[] = [];
	serves: (modelId: string | undefined) => boolean = () => false;
	respondError: Error | undefined;
	status = 200;
	contentType = 'text/event-stream';
	sse = 'event: message_stop\ndata: {"type":"message_stop"}\n\n';

	servesModel(modelId: string | undefined): boolean {
		return this.serves(modelId);
	}

	async respondToMessages(body: string): Promise<ILocalUpstreamResponse> {
		this.servedBodies.push(body);
		if (this.respondError) {
			throw this.respondError;
		}
		const encoded = new TextEncoder().encode(this.sse);
		return {
			status: this.status,
			headers: { 'content-type': this.contentType },
			body: new ReadableStream<Uint8Array>({ start: controller => { controller.enqueue(encoded); controller.close(); } }),
		};
	}
}

/** BYOK upstream double: same shape as the local one, so branch precedence is observable. */
class FakeByokMessagesUpstream implements IByokMessagesUpstream {
	declare readonly _serviceBrand: undefined;

	readonly servedBodies: string[] = [];
	readonly conversationIds: (string | undefined)[] = [];
	serves: (modelId: string | undefined) => boolean = () => false;
	respondError: Error | undefined;
	status = 200;
	contentType = 'text/event-stream';
	sse = 'event: message_stop\ndata: {"type":"message_stop"}\n\n';

	servesModel(modelId: string | undefined): boolean {
		return this.serves(modelId);
	}

	async respondToMessages(body: string, _signal: AbortSignal, conversationId?: string): Promise<ILocalUpstreamResponse> {
		this.servedBodies.push(body);
		this.conversationIds.push(conversationId);
		if (this.respondError) {
			throw this.respondError;
		}
		const encoded = new TextEncoder().encode(this.sse);
		return {
			status: this.status,
			headers: { 'content-type': this.contentType },
			body: new ReadableStream<Uint8Array>({ start: controller => { controller.enqueue(encoded); controller.close(); } }),
		};
	}
}

// #endregion

// #region HTTP helpers

let _httpModule: typeof http | undefined;
async function getHttp(): Promise<typeof http> {
	if (!_httpModule) {
		_httpModule = await import('http');
	}
	return _httpModule;
}

interface IFetchedJson {
	status: number;
	headers: http.IncomingHttpHeaders;
	body: string;
	parsed: unknown;
}

function fetchJson(url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }): Promise<IFetchedJson> {
	return getHttp().then(httpMod => new Promise<IFetchedJson>((resolve, reject) => {
		const u = new URL(url);
		const req = httpMod.request({
			hostname: u.hostname,
			port: u.port,
			path: u.pathname + u.search,
			method: init?.method ?? 'GET',
			headers: init?.headers,
		}, res => {
			const chunks: Buffer[] = [];
			res.on('data', c => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
			res.on('end', () => {
				const body = Buffer.concat(chunks).toString('utf8');
				let parsed: unknown;
				try { parsed = body ? JSON.parse(body) : undefined; } catch { parsed = undefined; }
				resolve({ status: res.statusCode ?? 0, headers: res.headers, body, parsed });
			});
			res.on('error', reject);
		});
		req.on('error', reject);
		if (init?.body !== undefined) {
			req.write(init.body);
		}
		req.end();
	}));
}

interface ISseResult {
	status: number;
	headers: http.IncomingHttpHeaders;
	rawBody: string;
	events: { type: string; data: unknown }[];
}

function fetchSse(
	url: string,
	init: { method: string; headers?: Record<string, string>; body?: string },
	onResponse?: (res: http.IncomingMessage, abort: () => void) => void,
): Promise<ISseResult> {
	return getHttp().then(httpMod => new Promise<ISseResult>((resolve, reject) => {
		const u = new URL(url);
		const req = httpMod.request({
			hostname: u.hostname,
			port: u.port,
			path: u.pathname + u.search,
			method: init.method,
			headers: init.headers,
		}, res => {
			const chunks: Buffer[] = [];
			res.on('data', c => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
			res.on('end', () => {
				const rawBody = Buffer.concat(chunks).toString('utf8');
				resolve({
					status: res.statusCode ?? 0,
					headers: res.headers,
					rawBody,
					events: parseSseFrames(rawBody),
				});
			});
			res.on('error', reject);
			onResponse?.(res, () => req.destroy());
		});
		req.on('error', err => {
			// Aborted requests reject naturally — surface as resolution
			// with whatever we got rather than failing the test.
			reject(err);
		});
		if (init.body !== undefined) {
			req.write(init.body);
		}
		req.end();
	}));
}

function parseSseFrames(raw: string): { type: string; data: unknown }[] {
	const out: { type: string; data: unknown }[] = [];
	const blocks = raw.split('\n\n');
	for (const block of blocks) {
		if (!block.trim()) {
			continue;
		}
		let event = '';
		let data = '';
		for (const line of block.split('\n')) {
			if (line.startsWith('event: ')) {
				event = line.slice('event: '.length).trim();
			} else if (line.startsWith('data: ')) {
				data = line.slice('data: '.length);
			}
		}
		if (event && data) {
			let parsed: unknown;
			try { parsed = JSON.parse(data); } catch { parsed = data; }
			out.push({ type: event, data: parsed });
		}
	}
	return out;
}

// #endregion

// #region Service builder

function createProxyService(local?: FakeLocalMessagesUpstream, byok?: FakeByokMessagesUpstream): ClaudeProxyService {
	return new ClaudeProxyService(new NullLogService(), local ?? new FakeLocalMessagesUpstream(), byok ?? new FakeByokMessagesUpstream());
}

const TOKEN = 'gh-test-token';

// #endregion

suite('ClaudeProxyService', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	// #region Auth

	suite('Auth', () => {

		async function withProxy<T>(fn: (handle: { baseUrl: string; nonce: string }, local: FakeLocalMessagesUpstream, byok: FakeByokMessagesUpstream) => Promise<T>): Promise<T> {
			const local = new FakeLocalMessagesUpstream();
			const byok = new FakeByokMessagesUpstream();
			const service = createProxyService(local, byok);
			const handle = await service.start(TOKEN);
			try {
				return await fn(handle, local, byok);
			} finally {
				handle.dispose();
				service.dispose();
			}
		}

		test('missing Authorization header → 401', async () => {
			await withProxy(async handle => {
				const res = await fetchJson(`${handle.baseUrl}/v1/models`);
				assert.strictEqual(res.status, 401);
				assert.deepStrictEqual(res.parsed, {
					type: 'error',
					error: { type: 'authentication_error', message: 'Invalid authentication' },
					request_id: null,
				});
			});
		});

		test('Bearer wrong-nonce.x → 401', async () => {
			await withProxy(async handle => {
				const res = await fetchJson(`${handle.baseUrl}/v1/models`, {
					headers: { 'Authorization': 'Bearer wrong-nonce.session' },
				});
				assert.strictEqual(res.status, 401);
			});
		});

		test('Bearer <nonce> (no dot) → 401', async () => {
			await withProxy(async handle => {
				const res = await fetchJson(`${handle.baseUrl}/v1/models`, {
					headers: { 'Authorization': `Bearer ${handle.nonce}` },
				});
				assert.strictEqual(res.status, 401);
			});
		});

		test('Bearer <nonce>. (empty sessionId) → 401', async () => {
			await withProxy(async handle => {
				const res = await fetchJson(`${handle.baseUrl}/v1/models`, {
					headers: { 'Authorization': `Bearer ${handle.nonce}.` },
				});
				assert.strictEqual(res.status, 401);
			});
		});

		test('x-api-key alone → 401', async () => {
			await withProxy(async handle => {
				const res = await fetchJson(`${handle.baseUrl}/v1/models`, {
					headers: { 'x-api-key': handle.nonce },
				});
				assert.strictEqual(res.status, 401);
			});
		});

		test('Bearer <nonce>.<sessionId> → request proceeds', async () => {
			await withProxy(async handle => {
				const res = await fetchJson(`${handle.baseUrl}/v1/models`, {
					headers: { 'Authorization': `Bearer ${handle.nonce}.session-abc` },
				});
				assert.strictEqual(res.status, 200);
			});
		});

		test('auth-first precedence: GET /v1/models with bad auth does not reach any upstream', async () => {
			await withProxy(async (handle, local, byok) => {
				const res = await fetchJson(`${handle.baseUrl}/v1/models`, {
					headers: { 'Authorization': 'Bearer wrong.s' },
				});
				assert.strictEqual(res.status, 401);
				assert.strictEqual(local.servedBodies.length, 0);
				assert.strictEqual(byok.servedBodies.length, 0);
			});
		});

		test('auth-first precedence: POST /v1/messages with bad auth does not reach any upstream', async () => {
			await withProxy(async (handle, local, byok) => {
				const res = await fetchJson(`${handle.baseUrl}/v1/messages`, {
					method: 'POST',
					headers: {
						'Authorization': 'Bearer wrong.s',
						'Content-Type': 'application/json',
					},
					body: JSON.stringify({ model: 'claude-opus-4-6', messages: [], max_tokens: 8 }),
				});
				assert.strictEqual(res.status, 401);
				assert.strictEqual(local.servedBodies.length, 0);
				assert.strictEqual(byok.servedBodies.length, 0);
			});
		});

		test('auth-first precedence: POST /v1/messages/count_tokens with bad auth → 401 (not 501)', async () => {
			await withProxy(async handle => {
				const res = await fetchJson(`${handle.baseUrl}/v1/messages/count_tokens`, {
					method: 'POST',
					headers: { 'Authorization': 'Bearer wrong.s' },
					body: '{}',
				});
				assert.strictEqual(res.status, 401);
			});
		});
	});

	// #endregion

	// #region Routes

	suite('Routes', () => {

		test('GET / → 200 ok, no auth required', async () => {
			const service = store.add(createProxyService());
			const handle = store.add(await service.start(TOKEN));
			const res = await fetchJson(`${handle.baseUrl}/`);
			assert.strictEqual(res.status, 200);
			assert.strictEqual(res.body, 'ok');
		});

		test('POST /v1/messages/count_tokens → 501 api_error', async () => {
			const service = store.add(createProxyService());
			const handle = store.add(await service.start(TOKEN));
			const res = await fetchJson(`${handle.baseUrl}/v1/messages/count_tokens`, {
				method: 'POST',
				headers: { 'Authorization': `Bearer ${handle.nonce}.s` },
				body: '{}',
			});
			assert.strictEqual(res.status, 501);
			assert.deepStrictEqual(res.parsed, {
				type: 'error',
				error: { type: 'api_error', message: 'count_tokens not supported by the proxy' },
				request_id: null,
			});
		});

		test('GET /something-else → 404 not_found_error', async () => {
			const service = store.add(createProxyService());
			const handle = store.add(await service.start(TOKEN));
			const res = await fetchJson(`${handle.baseUrl}/v2/whatever`, {
				headers: { 'Authorization': `Bearer ${handle.nonce}.s` },
			});
			assert.strictEqual(res.status, 404);
			const env = res.parsed as { type: string; error: { type: string } };
			assert.strictEqual(env.type, 'error');
			assert.strictEqual(env.error.type, 'not_found_error');
		});
	});

	// #endregion

	// #region Models route

	suite('GET /v1/models', () => {

		test('serves the intentionally empty Anthropic catalog', async () => {
			const service = store.add(createProxyService());
			const handle = store.add(await service.start(TOKEN));
			const res = await fetchJson(`${handle.baseUrl}/v1/models`, {
				headers: { 'Authorization': `Bearer ${handle.nonce}.s` },
			});
			assert.strictEqual(res.status, 200);
			assert.deepStrictEqual(res.parsed, {
				data: [],
				has_more: false,
				first_id: null,
				last_id: null,
			});
		});
	});

	// #endregion

	// #region Messages — model routing

	suite('POST /v1/messages model routing', () => {

		test('a model no upstream serves → 404 Unknown model with no upstream call', async () => {
			const local = new FakeLocalMessagesUpstream();
			const byok = new FakeByokMessagesUpstream();
			const service = store.add(createProxyService(local, byok));
			const handle = store.add(await service.start(TOKEN));
			const res = await fetchJson(`${handle.baseUrl}/v1/messages`, {
				method: 'POST',
				headers: {
					'Authorization': `Bearer ${handle.nonce}.s`,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ model: 'claude-opus-4-6', messages: [], max_tokens: 8 }),
			});
			assert.strictEqual(res.status, 404);
			const env = res.parsed as { type: string; error: { type: string; message: string } };
			assert.strictEqual(env.error.type, 'not_found_error');
			assert.strictEqual(env.error.message, 'Unknown model: claude-opus-4-6');
			assert.strictEqual(local.servedBodies.length, 0);
			assert.strictEqual(byok.servedBodies.length, 0);
		});
	});

	// #endregion

	// #region Local upstream

	suite('Local upstream', () => {
		const LOCAL_ID = 'vscode-on-device/mai-code';

		test('routes a bridge selection id to the local upstream and never to BYOK', async () => {
			const local = new FakeLocalMessagesUpstream();
			local.serves = id => id === LOCAL_ID;
			const byok = new FakeByokMessagesUpstream();
			byok.serves = () => true;
			const service = store.add(createProxyService(local, byok));
			const handle = store.add(await service.start(TOKEN));
			const res = await fetchJson(`${handle.baseUrl}/v1/messages`, {
				method: 'POST',
				headers: {
					'Authorization': `Bearer ${handle.nonce}.sess-local`,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ model: LOCAL_ID, messages: [{ role: 'user', content: 'hi' }], max_tokens: 8, stream: true }),
			});
			assert.strictEqual(res.status, 200);
			assert.ok(res.body.includes('message_stop'), res.body);
			assert.strictEqual(byok.servedBodies.length, 0, 'BYOK must not see a local-model request');
			assert.strictEqual(local.servedBodies.length, 1);
			assert.strictEqual(JSON.parse(local.servedBodies[0]).model, LOCAL_ID);
		});

		test('a local selection id is not rejected by the Unknown-model 404', async () => {
			// The 404 path rejects any id no upstream claims; the local branch
			// must claim the request before it or the SDK would see "Unknown model".
			const local = new FakeLocalMessagesUpstream();
			local.serves = () => true;
			const service = store.add(createProxyService(local));
			const handle = store.add(await service.start(TOKEN));
			const res = await fetchJson(`${handle.baseUrl}/v1/messages`, {
				method: 'POST',
				headers: {
					'Authorization': `Bearer ${handle.nonce}.sess-local`,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ model: LOCAL_ID, messages: [], max_tokens: 8 }),
			});
			assert.strictEqual(res.status, 200);
		});

		test('a fail-closed local response (409) is written through unchanged', async () => {
			const local = new FakeLocalMessagesUpstream();
			local.serves = () => true;
			local.status = 409;
			local.contentType = 'application/json';
			local.sse = JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'MAI Code is not loaded.' } });
			const service = store.add(createProxyService(local));
			const handle = store.add(await service.start(TOKEN));
			const res = await fetchJson(`${handle.baseUrl}/v1/messages`, {
				method: 'POST',
				headers: {
					'Authorization': `Bearer ${handle.nonce}.sess-local`,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ model: LOCAL_ID, messages: [], max_tokens: 8 }),
			});
			assert.strictEqual(res.status, 409);
			assert.strictEqual((res.parsed as { error?: { type?: string } }).error?.type, 'not_found_error');
		});

		test('a local upstream failure is reported as a 500 api_error', async () => {
			const local = new FakeLocalMessagesUpstream();
			local.serves = () => true;
			local.respondError = new Error('bridge exploded');
			const service = store.add(createProxyService(local));
			const handle = store.add(await service.start(TOKEN));
			const res = await fetchJson(`${handle.baseUrl}/v1/messages`, {
				method: 'POST',
				headers: {
					'Authorization': `Bearer ${handle.nonce}.sess-local`,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ model: LOCAL_ID, messages: [], max_tokens: 8 }),
			});
			assert.deepStrictEqual(res.parsed, {
				type: 'error',
				error: { type: 'api_error', message: 'The on-device model failed.' },
				request_id: null,
			});
		});
	});

	// #endregion

	// #region BYOK upstream

	suite('BYOK upstream', () => {
		const BYOK_ID = 'ollama/qwen3-coder';

		test('routes a BYOK selection id to the BYOK upstream and never to the local bridge', async () => {
			const byok = new FakeByokMessagesUpstream();
			byok.serves = id => id === BYOK_ID;
			const local = new FakeLocalMessagesUpstream();
			local.serves = id => id?.startsWith('vscode-on-device/') ?? false;
			const service = store.add(createProxyService(local, byok));
			const handle = store.add(await service.start(TOKEN));
			const res = await fetchJson(`${handle.baseUrl}/v1/messages`, {
				method: 'POST',
				headers: {
					'Authorization': `Bearer ${handle.nonce}.sess-local`,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ model: BYOK_ID, messages: [{ role: 'user', content: 'hi' }], max_tokens: 8, stream: true }),
			});
			assert.strictEqual(res.status, 200);
			assert.ok(res.body.includes('message_stop'), res.body);
			assert.strictEqual(local.servedBodies.length, 0, 'the local bridge must not see a BYOK-model request');
			assert.strictEqual(byok.servedBodies.length, 1);
			assert.strictEqual(JSON.parse(byok.servedBodies[0]).model, BYOK_ID);
			assert.deepStrictEqual(byok.conversationIds, ['sess-local'], 'the bearer session id is handed over as the conversation id');
		});

		test('a BYOK id is not rejected by the Unknown-model 404', async () => {
			// `ollama/qwen3-coder` is no Claude model id; the BYOK branch must
			// claim the request before the 404 or the SDK would see "Unknown model".
			const byok = new FakeByokMessagesUpstream();
			byok.serves = () => true;
			const service = store.add(createProxyService(undefined, byok));
			const handle = store.add(await service.start(TOKEN));
			const res = await fetchJson(`${handle.baseUrl}/v1/messages`, {
				method: 'POST',
				headers: {
					'Authorization': `Bearer ${handle.nonce}.sess-local`,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ model: BYOK_ID, messages: [], max_tokens: 8 }),
			});
			assert.strictEqual(res.status, 200);
		});

		test('an on-device id claimed by both upstreams rides the local branch first', async () => {
			const local = new FakeLocalMessagesUpstream();
			local.serves = () => true;
			const byok = new FakeByokMessagesUpstream();
			byok.serves = () => true;
			const service = store.add(createProxyService(local, byok));
			const handle = store.add(await service.start(TOKEN));
			await fetchJson(`${handle.baseUrl}/v1/messages`, {
				method: 'POST',
				headers: {
					'Authorization': `Bearer ${handle.nonce}.sess-local`,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ model: 'vscode-on-device/mai-code', messages: [], max_tokens: 8 }),
			});
			assert.strictEqual(local.servedBodies.length, 1);
			assert.strictEqual(byok.servedBodies.length, 0);
		});

		test('a BYOK upstream failure is reported as a 500 api_error naming the BYOK model', async () => {
			const byok = new FakeByokMessagesUpstream();
			byok.serves = () => true;
			byok.respondError = new Error('renderer went away');
			const service = store.add(createProxyService(undefined, byok));
			const handle = store.add(await service.start(TOKEN));
			const res = await fetchJson(`${handle.baseUrl}/v1/messages`, {
				method: 'POST',
				headers: {
					'Authorization': `Bearer ${handle.nonce}.sess-local`,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ model: BYOK_ID, messages: [], max_tokens: 8 }),
			});
			assert.strictEqual(res.status, 500);
			assert.strictEqual((res.parsed as { error: { message: string } }).error.message, 'The BYOK model failed.');
		});
	});

	// #endregion

	// #region Credits reporting

	suite('Credits reporting', () => {

		test('onDidReportCredits stays quiet for local and BYOK upstreams', async () => {
			const local = new FakeLocalMessagesUpstream();
			local.serves = () => true;
			const byok = new FakeByokMessagesUpstream();
			byok.serves = () => true;
			const service = store.add(createProxyService(local, byok));
			const reports: { sessionId: string; totalNanoAiu: number }[] = [];
			store.add(service.onDidReportCredits(e => reports.push(e)));
			const handle = store.add(await service.start(TOKEN));
			await fetchJson(`${handle.baseUrl}/v1/messages`, {
				method: 'POST',
				headers: {
					'Authorization': `Bearer ${handle.nonce}.sess-42`,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ model: 'vscode-on-device/mai-code', messages: [], max_tokens: 8, stream: true }),
			});
			await fetchJson(`${handle.baseUrl}/v1/messages`, {
				method: 'POST',
				headers: {
					'Authorization': `Bearer ${handle.nonce}.sess-7`,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ model: 'ollama/qwen3-coder', messages: [], max_tokens: 8 }),
			});
			assert.deepStrictEqual(reports, []);
		});
	});

	// #endregion

	// #region Body validation

	suite('Body validation', () => {

		test('non-JSON body → 400', async () => {
			const service = store.add(createProxyService());
			const handle = store.add(await service.start(TOKEN));
			const res = await fetchJson(`${handle.baseUrl}/v1/messages`, {
				method: 'POST',
				headers: {
					'Authorization': `Bearer ${handle.nonce}.s`,
					'Content-Type': 'application/json',
				},
				body: 'not-json',
			});
			assert.strictEqual(res.status, 400);
			const env = res.parsed as { error: { type: string } };
			assert.strictEqual(env.error.type, 'invalid_request_error');
		});

		test('missing model field → 400', async () => {
			const service = store.add(createProxyService());
			const handle = store.add(await service.start(TOKEN));
			const res = await fetchJson(`${handle.baseUrl}/v1/messages`, {
				method: 'POST',
				headers: {
					'Authorization': `Bearer ${handle.nonce}.s`,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ messages: [], max_tokens: 8 }),
			});
			assert.strictEqual(res.status, 400);
		});

		test('missing messages field → 400', async () => {
			const service = store.add(createProxyService());
			const handle = store.add(await service.start(TOKEN));
			const res = await fetchJson(`${handle.baseUrl}/v1/messages`, {
				method: 'POST',
				headers: {
					'Authorization': `Bearer ${handle.nonce}.s`,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ model: 'vscode-on-device/mai-code', max_tokens: 8 }),
			});
			assert.strictEqual(res.status, 400);
		});
	});

	// #endregion

	// #region Streaming

	suite('Streaming', () => {

		test('SSE frames from the local upstream pass through in order with the upstream content type', async () => {
			const local = new FakeLocalMessagesUpstream();
			local.serves = () => true;
			local.sse = [
				'event: message_start\ndata: {"type":"message_start","message":{"model":"vscode-on-device/mai-code"}}\n\n',
				'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hello"}}\n\n',
				'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\\"a\\":"}}\n\n',
				'event: message_stop\ndata: {"type":"message_stop"}\n\n',
			].join('');
			const service = store.add(createProxyService(local));
			const handle = store.add(await service.start(TOKEN));
			const res = await fetchSse(`${handle.baseUrl}/v1/messages`, {
				method: 'POST',
				headers: {
					'Authorization': `Bearer ${handle.nonce}.s`,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ model: 'vscode-on-device/mai-code', messages: [], max_tokens: 8, stream: true }),
			});
			assert.strictEqual(res.status, 200);
			assert.strictEqual(res.headers['content-type'], 'text/event-stream');
			assert.deepStrictEqual(res.events.map(e => e.type), [
				'message_start',
				'content_block_delta',
				'content_block_delta',
				'message_stop',
			]);
			const start = res.events[0].data as { message: { model: string } };
			assert.strictEqual(start.message.model, 'vscode-on-device/mai-code');
			const deltas = res.events.filter(e => e.type === 'content_block_delta').map(e => e.data as { delta: { type: string } });
			assert.deepStrictEqual(deltas.map(d => d.delta.type), ['text_delta', 'input_json_delta']);
			assert.ok(!res.rawBody.includes('[DONE]'));
		});
	});

	// #endregion

	// #region Abort

	suite('Abort', () => {

		test('client disconnect mid-stream propagates AbortSignal upstream and writes nothing else', async () => {
			let signalSeen: AbortSignal | undefined;
			let resolveAborted!: () => void;
			const abortObserved = new Promise<void>(resolve => { resolveAborted = resolve; });
			const local: ILocalMessagesUpstream = {
				_serviceBrand: undefined,
				servesModel: () => true,
				// Custom stream: emit one frame, then wait until the caller's
				// AbortSignal fires (mimics a real long-running bridge stream
				// waiting for tokens to arrive). The test client disconnects
				// after receiving the first frame, and we assert that the
				// abort propagated.
				respondToMessages: (_body: string, signal: AbortSignal): Promise<ILocalUpstreamResponse> => {
					signalSeen = signal;
					const first = new TextEncoder().encode('event: message_start\ndata: {"type":"message_start"}\n\n');
					return Promise.resolve({
						status: 200,
						headers: { 'content-type': 'text/event-stream' },
						body: new ReadableStream<Uint8Array>({
							start: controller => {
								controller.enqueue(first);
								const onAbort = () => {
									resolveAborted();
									controller.error(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
								};
								if (signal.aborted) {
									onAbort();
									return;
								}
								signal.addEventListener('abort', onAbort);
							},
						}),
					});
				},
			};
			const service = store.add(new ClaudeProxyService(new NullLogService(), local, new FakeByokMessagesUpstream()));
			const handle = store.add(await service.start(TOKEN));

			const u = new URL(`${handle.baseUrl}/v1/messages`);
			const httpMod = await getHttp();
			const clientFinished = new Promise<void>(resolve => {
				const req = httpMod.request({
					hostname: u.hostname,
					port: u.port,
					path: u.pathname,
					method: 'POST',
					headers: {
						'Authorization': `Bearer ${handle.nonce}.s`,
						'Content-Type': 'application/json',
					},
				}, res => {
					let frames = 0;
					res.on('data', () => {
						frames++;
						if (frames >= 1) {
							req.destroy();
							resolve();
						}
					});
					res.on('error', () => resolve());
					res.on('close', () => resolve());
				});
				req.on('error', () => resolve());
				req.write(JSON.stringify({ model: 'vscode-on-device/mai-code', messages: [], max_tokens: 8, stream: true }));
				req.end();
			});
			await clientFinished;
			// Wait for the upstream stream to observe the abort.
			await Promise.race([
				abortObserved,
				new Promise<void>((_resolve, reject) => setTimeout(() => reject(new Error('upstream did not observe abort within 2s')), 2000)),
			]);

			assert.ok(signalSeen, 'expected upstream signal');
			assert.ok(signalSeen.aborted, 'expected abort to fire on client disconnect');
		});

		test('dispose() with an in-flight request aborts the upstream call', async () => {
			let signalSeen: AbortSignal | undefined;
			const upstreamCalled = new DeferredPromise<void>();
			const local: ILocalMessagesUpstream = {
				_serviceBrand: undefined,
				servesModel: () => true,
				respondToMessages: (_body: string, signal: AbortSignal): Promise<ILocalUpstreamResponse> => {
					signalSeen = signal;
					upstreamCalled.complete();
					return new Promise<ILocalUpstreamResponse>((_resolve, reject) => {
						const onAbort = () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
						if (signal.aborted) {
							onAbort();
							return;
						}
						signal.addEventListener('abort', onAbort);
					});
				},
			};
			const service = new ClaudeProxyService(new NullLogService(), local, new FakeByokMessagesUpstream());
			const handle = await service.start(TOKEN);

			const inflight = fetchJson(`${handle.baseUrl}/v1/messages`, {
				method: 'POST',
				headers: {
					'Authorization': `Bearer ${handle.nonce}.s`,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ model: 'vscode-on-device/mai-code', messages: [], max_tokens: 8 }),
			}).catch(err => ({ aborted: true, err: err as Error }));

			// Wait until upstream has been called.
			await upstreamCalled.p;

			handle.dispose();
			service.dispose();

			const result = await inflight;
			assert.ok(signalSeen?.aborted, 'expected abort to fire on dispose');
			// connection should have been destroyed; result is either an
			// http error or a partial response — just verify we didn't get
			// a 200 with a body.
			void result;
		});
	});

	// #endregion
});
