/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import type * as http from 'http';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../log/common/log.js';
import { CodexProxyService, remapCodexReviewerModel } from '../../../node/codex/codexProxyService.js';
import type { IByokResponsesUpstream } from '../../../node/byokLm/upstreams/byokUpstreams.js';
import type { ILocalResponsesUpstream, ILocalUpstreamResponse } from '../../../node/localModels/upstreams/localResponsesUpstream.js';

// #region Test fakes

/** Local upstream double: claims models per `serves`, records bodies, replays a canned response. */
class FakeLocalResponsesUpstream implements ILocalResponsesUpstream {
	declare readonly _serviceBrand: undefined;

	readonly servedBodies: string[] = [];
	serves: (modelId: string | undefined) => boolean = () => false;
	respondError: Error | undefined;
	status = 200;
	contentType = 'text/event-stream';
	sse = 'event: response.completed\ndata: {}\n\n';

	servesModel(modelId: string | undefined): boolean {
		return this.serves(modelId);
	}

	async respondToResponses(body: string): Promise<ILocalUpstreamResponse> {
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
class FakeByokResponsesUpstream implements IByokResponsesUpstream {
	declare readonly _serviceBrand: undefined;

	readonly servedBodies: string[] = [];
	serves: (modelId: string | undefined) => boolean = () => false;
	status = 200;
	contentType = 'text/event-stream';
	sse = 'event: response.completed\ndata: {}\n\n';

	servesModel(modelId: string | undefined): boolean {
		return this.serves(modelId);
	}

	async respondToResponses(body: string): Promise<ILocalUpstreamResponse> {
		this.servedBodies.push(body);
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

function postResponses(url: string, init: { headers?: Record<string, string>; body?: string }): Promise<{ status: number; body: string }> {
	return getHttp().then(httpMod => new Promise((resolve, reject) => {
		const u = new URL(url);
		const req = httpMod.request({
			hostname: u.hostname,
			port: u.port,
			path: u.pathname + u.search,
			method: 'POST',
			headers: init.headers,
		}, res => {
			const chunks: Buffer[] = [];
			res.on('data', c => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
			res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
			res.on('error', reject);
		});
		req.on('error', reject);
		if (init.body !== undefined) {
			req.write(init.body);
		}
		req.end();
	}));
}

function get(url: string, headers?: Record<string, string>): Promise<{ status: number; body: string }> {
	return getHttp().then(httpMod => new Promise((resolve, reject) => {
		const u = new URL(url);
		const req = httpMod.request({
			hostname: u.hostname,
			port: u.port,
			path: u.pathname + u.search,
			method: 'GET',
			headers,
		}, res => {
			const chunks: Buffer[] = [];
			res.on('data', c => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
			res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
			res.on('error', reject);
		});
		req.on('error', reject);
		req.end();
	}));
}

// #endregion

const TOKEN = 'gh-test-token';

suite('CodexProxyService', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	async function withProxy(fn: (handle: { baseUrl: string; nonce: string }) => Promise<void>, local?: FakeLocalResponsesUpstream, byok?: FakeByokResponsesUpstream): Promise<void> {
		const service = new CodexProxyService(new NullLogService(), local ?? new FakeLocalResponsesUpstream(), byok ?? new FakeByokResponsesUpstream());
		const handle = await service.start(TOKEN);
		try {
			await fn(handle);
		} finally {
			handle.dispose();
			service.dispose();
		}
	}

	test('serves an empty Codex model catalog', async () => {
		await withProxy(async handle => {
			const response = await get(`${handle.baseUrl}/v1/models?client_version=0.146.0`, {
				'Authorization': `Bearer ${handle.nonce}`,
				'User-Agent': 'codex/0.146.0',
			});
			assert.strictEqual(response.status, 200);
			assert.deepStrictEqual(JSON.parse(response.body), { models: [] });
		});
	});

	test('remaps the unsupported auto-review reviewer model onto the last primary model', async () => {
		const local = new FakeLocalResponsesUpstream();
		local.serves = () => true;
		await withProxy(async handle => {
			const body = (model: string) => JSON.stringify({ model, stream: true, input: [] });
			// A normal turn establishes the session's primary model...
			await postResponses(`${handle.baseUrl}/v1/responses`, {
				headers: { 'Authorization': `Bearer ${handle.nonce}`, 'User-Agent': 'codex/1.0' },
				body: body('gpt-5.5'),
			});
			// ...then the auto-review reviewer fires with the unsupported model.
			await postResponses(`${handle.baseUrl}/v1/responses`, {
				headers: { 'Authorization': `Bearer ${handle.nonce}`, 'User-Agent': 'codex/1.0' },
				body: body('codex-auto-review'),
			});
			assert.deepStrictEqual(local.servedBodies.map(served => JSON.parse(served).model), ['gpt-5.5', 'gpt-5.5']);
		}, local);
	});

	test('forwards the auto-review reviewer model unchanged when no primary model has been seen', async () => {
		const local = new FakeLocalResponsesUpstream();
		local.serves = () => true;
		await withProxy(async handle => {
			await postResponses(`${handle.baseUrl}/v1/responses`, {
				headers: { 'Authorization': `Bearer ${handle.nonce}`, 'User-Agent': 'codex/1.0' },
				body: JSON.stringify({ model: 'codex-auto-review', stream: true, input: [] }),
			});
			// Graceful degradation: nothing to remap onto, so the request is
			// forwarded verbatim (and fails upstream, exactly as before).
			assert.strictEqual(JSON.parse(local.servedBodies.at(-1)!).model, 'codex-auto-review');
		}, local);
	});

	test('remaps the reviewer model onto the most recent primary model', async () => {
		const local = new FakeLocalResponsesUpstream();
		local.serves = () => true;
		await withProxy(async handle => {
			const headers = { 'Authorization': `Bearer ${handle.nonce}`, 'User-Agent': 'codex/1.0' };
			await postResponses(`${handle.baseUrl}/v1/responses`, { headers, body: JSON.stringify({ model: 'gpt-5.5', input: [] }) });
			await postResponses(`${handle.baseUrl}/v1/responses`, { headers, body: JSON.stringify({ model: 'gpt-5-codex', input: [] }) });
			await postResponses(`${handle.baseUrl}/v1/responses`, { headers, body: JSON.stringify({ model: 'codex-auto-review', input: [] }) });
			assert.strictEqual(JSON.parse(local.servedBodies.at(-1)!).model, 'gpt-5-codex');
		}, local);
	});

	suite('portable history', () => {
		const reasoning = { type: 'reasoning', id: 'rs_copilot', summary: [{ type: 'summary_text', text: 'Résumé 🐈' }], encrypted_content: 'account-bound-ciphertext' };
		const portableReasoning = { type: reasoning.type, id: reasoning.id, summary: reasoning.summary };
		const toolCall = { type: 'function_call', call_id: 'call_1', name: 'read_file', arguments: '{"encrypted_content":"user-data"}' };
		const toolResult = { type: 'function_call_output', call_id: 'call_1', output: '{"encrypted_content":"user-data"}' };
		const message = { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'The answer.' }] };

		test('omits account-bound reasoning from portable requests without changing tool history', async () => {
			const local = new FakeLocalResponsesUpstream();
			local.serves = () => true;
			await withProxy(async handle => {
				const body = { model: 'gpt-5', stream: true, include: ['reasoning.encrypted_content', 'message.output_text.logprobs'], input: [reasoning, toolCall, toolResult, message] };
				await postResponses(`${handle.baseUrl}/v1/responses`, {
					headers: { 'Authorization': `Bearer ${handle.nonce}`, 'x-vscode-codex-portable-history': 'true' },
					body: JSON.stringify(body),
				});
				assert.deepStrictEqual(JSON.parse(local.servedBodies[0]), { ...body, include: ['message.output_text.logprobs'], input: [portableReasoning, toolCall, toolResult, message] });
			}, local);
		});

		test('keeps ordinary requests byte-for-byte unchanged', async () => {
			const local = new FakeLocalResponsesUpstream();
			local.serves = () => true;
			await withProxy(async handle => {
				const body = JSON.stringify({ model: 'gpt-5', stream: true, include: ['reasoning.encrypted_content'], input: [reasoning] }, null, 2);
				const response = await postResponses(`${handle.baseUrl}/v1/responses`, { headers: { 'Authorization': `Bearer ${handle.nonce}` }, body });
				assert.deepStrictEqual({ request: local.servedBodies[0], response: response.body }, { request: body, response: 'event: response.completed\ndata: {}\n\n' });
			}, local);
		});
	});

	suite('local upstream', () => {
		const LOCAL_ID = 'vscode-on-device/mai-code';

		test('routes a bridge selection id to the local upstream and never to BYOK', async () => {
			const local = new FakeLocalResponsesUpstream();
			local.serves = id => id === LOCAL_ID;
			const byok = new FakeByokResponsesUpstream();
			byok.serves = () => true;
			await withProxy(async handle => {
				const response = await postResponses(`${handle.baseUrl}/v1/responses`, {
					headers: { 'Authorization': `Bearer ${handle.nonce}` },
					body: JSON.stringify({ model: LOCAL_ID, stream: true, input: [] }),
				});
				assert.strictEqual(response.status, 200);
				assert.ok(response.body.includes('response.completed'), response.body);
				assert.strictEqual(byok.servedBodies.length, 0, 'BYOK must not see a local-model request');
				assert.strictEqual(local.servedBodies.length, 1);
				assert.strictEqual(JSON.parse(local.servedBodies[0]).model, LOCAL_ID);
			}, local, byok);
		});

		test('a model no upstream serves is refused with 404 and never reaches either upstream', async () => {
			const local = new FakeLocalResponsesUpstream();
			local.serves = id => id === LOCAL_ID;
			const byok = new FakeByokResponsesUpstream();
			await withProxy(async handle => {
				const response = await postResponses(`${handle.baseUrl}/v1/responses`, {
					headers: { 'Authorization': `Bearer ${handle.nonce}` },
					body: JSON.stringify({ model: 'gpt-5', stream: true, input: [] }),
				});
				assert.strictEqual(response.status, 404);
				assert.strictEqual(JSON.parse(response.body).error.type, 'invalid_request_error');
				assert.strictEqual(local.servedBodies.length, 0);
				assert.strictEqual(byok.servedBodies.length, 0);
			}, local, byok);
		});

		test('a fail-closed local response (409) is written through unchanged', async () => {
			const local = new FakeLocalResponsesUpstream();
			local.serves = () => true;
			local.status = 409;
			local.contentType = 'application/json';
			local.sse = JSON.stringify({ error: { type: 'model_not_active', message: 'MAI Code is not loaded.' } });
			await withProxy(async handle => {
				const response = await postResponses(`${handle.baseUrl}/v1/responses`, {
					headers: { 'Authorization': `Bearer ${handle.nonce}` },
					body: JSON.stringify({ model: LOCAL_ID, stream: true, input: [] }),
				});
				assert.strictEqual(response.status, 409);
				assert.strictEqual(JSON.parse(response.body).error.type, 'model_not_active');
			}, local);
		});

		test('a reviewer request remapped onto the local model rides the local branch too', async () => {
			const local = new FakeLocalResponsesUpstream();
			local.serves = id => id === LOCAL_ID;
			const byok = new FakeByokResponsesUpstream();
			await withProxy(async handle => {
				await postResponses(`${handle.baseUrl}/v1/responses`, {
					headers: { 'Authorization': `Bearer ${handle.nonce}` },
					body: JSON.stringify({ model: LOCAL_ID, stream: true, input: [] }),
				});
				await postResponses(`${handle.baseUrl}/v1/responses`, {
					headers: { 'Authorization': `Bearer ${handle.nonce}` },
					body: JSON.stringify({ model: 'codex-auto-review', stream: true, input: [] }),
				});
				assert.strictEqual(byok.servedBodies.length, 0);
				assert.strictEqual(local.servedBodies.length, 2);
				assert.strictEqual(JSON.parse(local.servedBodies[1]).model, LOCAL_ID);
			}, local, byok);
		});
	});

	suite('BYOK upstream', () => {
		const BYOK_ID = 'ollama/qwen3-coder';

		test('routes a BYOK selection id to the BYOK upstream and never to the local bridge', async () => {
			const byok = new FakeByokResponsesUpstream();
			byok.serves = id => id === BYOK_ID;
			const local = new FakeLocalResponsesUpstream();
			local.serves = id => id?.startsWith('vscode-on-device/') ?? false;
			await withProxy(async handle => {
				const response = await postResponses(`${handle.baseUrl}/v1/responses`, {
					headers: { 'Authorization': `Bearer ${handle.nonce}` },
					body: JSON.stringify({ model: BYOK_ID, stream: true, input: [] }),
				});
				assert.strictEqual(response.status, 200);
				assert.ok(response.body.includes('response.completed'), response.body);
				assert.strictEqual(local.servedBodies.length, 0, 'the local bridge must not see a BYOK-model request');
				assert.strictEqual(byok.servedBodies.length, 1);
				assert.strictEqual(JSON.parse(byok.servedBodies[0]).model, BYOK_ID);
			}, local, byok);
		});

		test('an on-device id claimed by both upstreams rides the local branch first', async () => {
			const local = new FakeLocalResponsesUpstream();
			local.serves = () => true;
			const byok = new FakeByokResponsesUpstream();
			byok.serves = () => true;
			await withProxy(async handle => {
				await postResponses(`${handle.baseUrl}/v1/responses`, {
					headers: { 'Authorization': `Bearer ${handle.nonce}` },
					body: JSON.stringify({ model: 'vscode-on-device/mai-code', stream: true, input: [] }),
				});
				assert.strictEqual(local.servedBodies.length, 1);
				assert.strictEqual(byok.servedBodies.length, 0);
			}, local, byok);
		});

		test('a BYOK 404 (model not in any window) is written through unchanged', async () => {
			const byok = new FakeByokResponsesUpstream();
			byok.serves = () => true;
			byok.status = 404;
			byok.contentType = 'application/json';
			byok.sse = JSON.stringify({ error: { type: 'not_found_error', message: 'not available' } });
			await withProxy(async handle => {
				const response = await postResponses(`${handle.baseUrl}/v1/responses`, {
					headers: { 'Authorization': `Bearer ${handle.nonce}` },
					body: JSON.stringify({ model: BYOK_ID, stream: true, input: [] }),
				});
				assert.strictEqual(response.status, 404);
			}, undefined, byok);
		});

		test('an upstream throw is reported as a 502 api_error', async () => {
			const local = new FakeLocalResponsesUpstream();
			local.serves = () => true;
			local.respondError = new Error('bridge exploded');
			await withProxy(async handle => {
				const response = await postResponses(`${handle.baseUrl}/v1/responses`, {
					headers: { 'Authorization': `Bearer ${handle.nonce}` },
					body: JSON.stringify({ model: 'vscode-on-device/mai-code', stream: true, input: [] }),
				});
				assert.deepStrictEqual({ status: response.status, error: JSON.parse(response.body).error }, {
					status: 502,
					error: { type: 'api_error', message: 'bridge exploded' },
				});
			}, local);
		});
	});

	suite('remapCodexReviewerModel', () => {
		test('records the primary model and leaves the body untouched', () => {
			const state = { lastPrimaryModel: undefined as string | undefined };
			const result = remapCodexReviewerModel(JSON.stringify({ model: 'gpt-5.5', input: [] }), state);
			assert.deepStrictEqual({ remappedFrom: result.remappedFrom, lastPrimaryModel: state.lastPrimaryModel, model: JSON.parse(result.body).model }, { remappedFrom: undefined, lastPrimaryModel: 'gpt-5.5', model: 'gpt-5.5' });
		});

		test('remaps the reviewer model and reports the substitution', () => {
			const state = { lastPrimaryModel: 'gpt-5.5' as string | undefined };
			const result = remapCodexReviewerModel(JSON.stringify({ model: 'codex-auto-review', input: [] }), state);
			assert.deepStrictEqual({ remappedFrom: result.remappedFrom, remappedTo: result.remappedTo, model: JSON.parse(result.body).model }, { remappedFrom: 'codex-auto-review', remappedTo: 'gpt-5.5', model: 'gpt-5.5' });
		});

		test('returns the original body for unparseable or model-less payloads', () => {
			const state = { lastPrimaryModel: 'gpt-5.5' as string | undefined };
			assert.deepStrictEqual({
				unparseable: remapCodexReviewerModel('not json', state).body,
				modelless: remapCodexReviewerModel(JSON.stringify({ input: [] }), state).body,
			}, {
				unparseable: 'not json',
				modelless: JSON.stringify({ input: [] }),
			});
		});
	});
});
