/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type Anthropic from '@anthropic-ai/sdk';
import type * as http from 'http';

/**
 * Anthropic-error helpers shared by the proxy. The proxy only authors
 * errors itself (auth failure, bad route, malformed body, unknown model,
 * `count_tokens`, upstream failure); on-machine upstream responses are
 * piped through verbatim and never re-enveloped here.
 */

/**
 * Build a synthetic Anthropic error envelope. `request_id` is `null`
 * because the proxy authored this error itself (no upstream request was
 * made, or the upstream request didn't supply one).
 */
function buildErrorEnvelope(type: Anthropic.ErrorType, message: string): Anthropic.ErrorResponse {
	return {
		type: 'error',
		error: { type, message },
		request_id: null,
	};
}

/**
 * Send a proxy-authored JSON error response. Caller must NOT have
 * written headers or body yet.
 */
export function writeJsonError(
	res: http.ServerResponse,
	status: number,
	type: Anthropic.ErrorType,
	message: string,
): void {
	res.writeHead(status, { 'Content-Type': 'application/json' });
	res.end(JSON.stringify(buildErrorEnvelope(type, message)));
}
