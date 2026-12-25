/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { createHash } from 'crypto';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { redactMcpRoutingProxyToolName, toTelemetryToolId } from '../../node/agentHostToolTelemetryId.js';
import { SERVER_TOOL_NAMES } from '../../node/shared/serverToolGroups.js';

suite('Agent Host tool telemetry IDs', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('reports host server tool names verbatim', () => {
		for (const name of SERVER_TOOL_NAMES) {
			assert.strictEqual(toTelemetryToolId(name), name);
		}
	});

	test('hashes names the host does not define', () => {
		const invented = 'the_model_just_made_this_up';
		assert.strictEqual(
			toTelemetryToolId(invented),
			`sha256:${createHash('sha256').update(invented).digest('hex')}`,
		);
	});

	test('hashes calls to tools the session does not offer', () => {
		const name = SERVER_TOOL_NAMES[0];
		const hashed = `sha256:${createHash('sha256').update(name).digest('hex')}`;
		assert.strictEqual(toTelemetryToolId(name, 'unknown'), hashed);
	});

	test('collapses retired MCP routing proxy names whose suffix embeds a server identity', () => {
		assert.strictEqual(redactMcpRoutingProxyToolName('mcp_route_secret-server'), 'mcp_route_redacted');
		assert.strictEqual(toTelemetryToolId('mcp_route_secret-server'), 'mcp_route_redacted');
		assert.strictEqual(redactMcpRoutingProxyToolName('view'), 'view');
	});
});
