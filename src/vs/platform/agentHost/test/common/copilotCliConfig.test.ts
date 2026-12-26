/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { CopilotCliConfigKey, copilotCliConfigSchema } from '../../common/copilotCliConfig.js';

suite('copilotCliConfig', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('M365 rollout is a default-off boolean root setting', () => {
		const property = copilotCliConfigSchema.toProtocol().properties[CopilotCliConfigKey.M365Enabled];
		assert.deepStrictEqual({
			key: CopilotCliConfigKey.M365Enabled,
			type: property.type,
			default: property.default,
			valid: [true, false, 'true', 1, null, undefined].map(value => copilotCliConfigSchema.validate(CopilotCliConfigKey.M365Enabled, value)),
		}, {
			key: 'm365Enabled',
			type: 'boolean',
			default: false,
			valid: [true, true, false, false, false, false],
		});
	});

	test('image watermark is an independent default-off preference', () => {
		const watermark = copilotCliConfigSchema.toProtocol().properties.imageGenerationWatermark;
		assert.deepStrictEqual({
			type: watermark?.type,
			default: watermark?.default,
			title: watermark?.title,
		}, {
			type: 'boolean',
			default: false,
			title: 'Image Watermark',
		});
	});

	test('on-device model keys are default-off booleans with a string path', () => {
		const properties = copilotCliConfigSchema.toProtocol().properties;
		assert.strictEqual(properties[CopilotCliConfigKey.LocalModelEnabled].type, 'boolean');
		assert.strictEqual(properties[CopilotCliConfigKey.LocalModelEnabled].default, false);
		assert.strictEqual(properties[CopilotCliConfigKey.LocalModelUseInAuto].default, false);
		assert.strictEqual(properties[CopilotCliConfigKey.LocalModelAccountGate].default, false);
		assert.strictEqual(properties[CopilotCliConfigKey.LocalModelLlamaServerPath].type, 'string');
		assert.strictEqual(properties[CopilotCliConfigKey.LocalModelLlamaServerPath].default, '');
	});

});
