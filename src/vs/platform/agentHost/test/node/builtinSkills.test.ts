/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { decodeBase64 } from '../../../../base/common/buffer.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import type { IAgentModelInfo } from '../../common/agent.js';
import { parseModelRouter, resolveModelRouter } from '../../common/modelRouter.js';
import { ReasoningEffortConfigKey } from '../../common/reasoningEffort.js';
import { CopilotBuiltinSkillResourceProvider, getCopilotBuiltinSkillSource } from '../../node/shared/builtinSkills.js';
import { AhpErrorCodes, ContentEncoding } from '../../common/state/sessionProtocol.js';

suite('Copilot builtin troubleshoot skill', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const skills = [
		{ name: 'troubleshoot', uri: 'agent-builtin-skill:/troubleshoot/SKILL.md' },
		{ name: 'model-router', uri: 'agent-builtin-skill:/model-router/SKILL.md' },
	];

	test('reads the published built-in source templates and historical message URIs', async () => {
		const provider = new CopilotBuiltinSkillResourceProvider();
		const results = await Promise.all(skills.map(async skill => {
			const uri = URI.parse(skill.uri);
			const source = await provider.read(uri, ContentEncoding.Utf8);
			const encoded = await provider.read(uri, ContentEncoding.Base64);
			const historical = await provider.read(URI.parse(`agent-builtin:/skill/${skill.name}`), ContentEncoding.Utf8);
			return {
				name: skill.name,
				contentType: source.contentType,
				header: source.data.startsWith('> Built-in skill source.'),
				template: source.data.includes(skill.name === 'troubleshoot' ? '{{COPILOT_SESSION_LOG_CONTEXT}}' : '{{COPILOT_MODEL_ROUTERS}}'),
				encodingsMatch: decodeBase64(encoded.data).toString() === source.data,
				historicalMatches: historical.data === source.data,
			};
		}));
		assert.deepStrictEqual(results, ['troubleshoot', 'model-router'].map(name => ({
			name, contentType: 'text/markdown', header: true, template: true, encodingsMatch: true, historicalMatches: true,
		})));
	});

	test('rejects unknown built-in skill resources', async () => {
		const provider = new CopilotBuiltinSkillResourceProvider();
		for (const resource of ['agent-builtin-skill:/unknown/SKILL.md', 'agent-builtin:/skill/review', 'agent-builtin-skill://other/troubleshoot/SKILL.md']) {
			await assert.rejects(provider.read(URI.parse(resource), ContentEncoding.Utf8), { code: AhpErrorCodes.NotFound });
		}
	});

	test('the model-router skill\'s examples are valid routers whose every route finds a model', () => {
		const content = getCopilotBuiltinSkillSource(URI.parse('agent-builtin-skill:/model-router/SKILL.md')) ?? '';
		const models = ['claude-opus-5.5', 'claude-sonnet-5.5', 'claude-haiku-5.5', 'gpt-6.1-sol'].map((id): IAgentModelInfo => ({
			provider: 'copilotcli', id, name: id, supportsVision: true,
			configSchema: { type: 'object', properties: { [ReasoningEffortConfigKey]: { type: 'string', title: 'Effort', enum: ['low', 'medium', 'high'] } } },
		}));
		const checked = [...content.matchAll(/```yaml\n(?<example>[\s\S]*?)\n```/g)].map(match => {
			const parsed = parseModelRouter(match.groups?.example ?? '', 'daily-driver.model-router.yaml');
			const resolved = parsed.router ? resolveModelRouter(parsed.router, models) : undefined;
			return { diagnostics: [...parsed.diagnostics, ...resolved?.diagnostics ?? []].map(diagnostic => diagnostic.message), models: resolved?.routes.map(route => route.model.id) };
		});
		assert.deepStrictEqual(checked, [
			{ diagnostics: [], models: ['claude-opus-5.5', 'claude-haiku-5.5', 'gpt-6.1-sol'] },
			{ diagnostics: [], models: ['claude-opus-5.5', 'claude-opus-5.5', 'claude-haiku-5.5'] },
		]);
	});
});
