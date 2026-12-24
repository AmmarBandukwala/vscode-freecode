/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * The shape every loopback-proxy upstream hands back: a status, response headers,
 * and a body stream the proxy writes straight to the CLI it serves. Upstreams
 * never touch the proxy's `http.ServerResponse` themselves, which keeps the
 * proxy's in-flight bookkeeping (abort on disconnect, refcounted teardown) in one
 * place whether the upstream is the local model bridge, the BYOK LM bridge, or a
 * cloud API.
 */
export interface IUpstreamResponse {
	readonly status: number;
	readonly headers: Record<string, string>;
	readonly body: ReadableStream<Uint8Array>;
}

/** A response whose whole body is already known, e.g. an error envelope. */
export function upstreamBodyResponse(status: number, payload: string, contentType: string): IUpstreamResponse {
	const encoded = new TextEncoder().encode(payload);
	return {
		status,
		headers: { 'content-type': contentType },
		body: new ReadableStream<Uint8Array>({ start: controller => { controller.enqueue(encoded); controller.close(); } }),
	};
}
