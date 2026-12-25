/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import {
	encodeForwardedChatError,
	extractForwardedErrorInfo,
	IForwardedChatError,
	PROXY_ERROR_PREFIX,
	toChatErrorMeta,
	tryBuildChatErrorMeta,
	tryParseForwardedChatError,
} from '../../node/shared/proxyChatError.js';

function makeForwardedError(type: string, reason: string, requestId = 'req-1'): IForwardedChatError {
	return {
		fetchError: {
			type,
			reason,
			requestId,
			capiError: { code: type, message: reason },
		},
	};
}

suite('proxyChatError', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	suite('encode / parse round-trip', () => {

		test('round-trips a forwarded error', () => {
			const original = makeForwardedError('quotaExceeded', 'no credits');
			const encoded = encodeForwardedChatError(original);
			assert.ok(encoded.startsWith(PROXY_ERROR_PREFIX));
			assert.deepStrictEqual(tryParseForwardedChatError(encoded), original);
		});

		test('extracts a marker embedded mid-message, stopping at whitespace', () => {
			const original = makeForwardedError('rateLimited', 'slow down');
			const text = `upstream request failed: 429 Too Many Requests — slow down ${encodeForwardedChatError(original)} trailing words`;
			assert.deepStrictEqual(tryParseForwardedChatError(text), original);
		});

		test('returns undefined when no marker is present', () => {
			assert.strictEqual(tryParseForwardedChatError(undefined), undefined);
			assert.strictEqual(tryParseForwardedChatError('just a plain error message'), undefined);
		});

		test('returns undefined for a malformed base64 payload', () => {
			assert.strictEqual(tryParseForwardedChatError(`${PROXY_ERROR_PREFIX}not-valid-base64!!!`), undefined);
		});

		test('returns undefined when the decoded payload lacks a fetchError type', () => {
			const badPayload = `${PROXY_ERROR_PREFIX}${Buffer.from(JSON.stringify({ fetchError: {} })).toString('base64')}`;
			assert.strictEqual(tryParseForwardedChatError(badPayload), undefined);
		});

		test('returns undefined for an oversized marker payload without decoding it', () => {
			// A marker that rode along in model-influenced text could be arbitrarily
			// large; the parser must reject it before allocating/decoding.
			const huge = `${PROXY_ERROR_PREFIX}${'A'.repeat(9 * 1024)}`;
			assert.strictEqual(tryParseForwardedChatError(huge), undefined);
		});
	});

	suite('meta helpers', () => {

		test('toChatErrorMeta nests under chatError', () => {
			const forwarded = makeForwardedError('notFound', 'missing');
			assert.deepStrictEqual(toChatErrorMeta(forwarded), { chatError: forwarded });
		});

		test('tryBuildChatErrorMeta returns the meta record for a marked message, else undefined', () => {
			const forwarded = makeForwardedError('quotaExceeded', 'no credits');
			assert.deepStrictEqual(tryBuildChatErrorMeta(encodeForwardedChatError(forwarded)), { chatError: forwarded });
			assert.strictEqual(tryBuildChatErrorMeta('plain message'), undefined);
		});
	});

	suite('extractForwardedErrorInfo', () => {

		test('strips the marker and attaches _meta for a marked message', () => {
			const forwarded = makeForwardedError('quotaExceeded', 'no credits');
			const marked = `quota ${encodeForwardedChatError(forwarded)}`;
			assert.deepStrictEqual(extractForwardedErrorInfo(marked), { message: 'quota', _meta: { chatError: forwarded } });
		});

		test('returns the message unchanged and omits _meta for a plain message', () => {
			const info = extractForwardedErrorInfo('something went wrong');
			assert.deepStrictEqual(info, { message: 'something went wrong' });
			assert.ok(!Object.hasOwn(info, '_meta'), '_meta should be omitted, not set to undefined');
		});
	});
});
