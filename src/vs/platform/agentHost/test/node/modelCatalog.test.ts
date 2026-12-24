/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../base/common/event.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import type { IByokLmBridgeConnection, IByokLmModelInfo } from '../../common/agentHostByokLm.js';
import type { IByokLmBridgeRegistry } from '../../node/byokLmBridgeRegistry.js';
import type { ILocalModelSetupService } from '../../node/localModels/localModelSetupService.js';
import type { ILocalModelModelRow, ILocalModelProvider, LocalModelProviderSelection } from '../../node/localModels/localModelProvider.js';
import { buildModelCatalog, IModelCatalogService, ModelCatalogService } from '../../node/localModels/modelCatalog.js';

// #region Fakes

const LOCAL_ROW: ILocalModelModelRow = {
	id: 'mai-code',
	name: 'MAI Code 7B',
	familyId: 'family-1',
	contentId: 'content-1',
	active: true,
	maxContextWindow: 32768,
	maxPromptTokens: 30720,
	maxOutputTokens: 2048,
};

const BYOK_MODEL: IByokLmModelInfo = {
	vendor: 'ollama',
	id: 'qwen3-coder',
	name: 'Qwen3 Coder',
	modelIdentifier: 'ollama/qwen3-coder',
	maxContextWindowTokens: 40960,
	maxOutputTokens: 4096,
	supportsVision: true,
};

/** Provider stand-in exposing only what the catalog reads: rows and their change event. */
class FakeLocalModelProvider {

	private readonly _onDidChangeModelRows = new Emitter<void>();
	readonly onDidChangeModelRows: Event<void> = this._onDidChangeModelRows.event;

	constructor(private _rows: readonly ILocalModelModelRow[]) { }

	getModelRows(): readonly ILocalModelModelRow[] {
		return this._rows;
	}

	setRows(rows: readonly ILocalModelModelRow[]): void {
		this._rows = rows;
		this._onDidChangeModelRows.fire();
	}

	dispose(): void {
		this._onDidChangeModelRows.dispose();
	}
}

/** Setup-service stand-in: `applySelection`-style provider swaps with the change event. */
class FakeLocalModelSetupService implements ILocalModelSetupService {

	declare readonly _serviceBrand: undefined;
	readonly isLocalAgentHost = true;
	provider: ILocalModelProvider | undefined;
	readonly servingAccess = undefined;

	private readonly _onDidChangeProvider = new Emitter<ILocalModelProvider | undefined>();
	readonly onDidChangeProvider: Event<ILocalModelProvider | undefined> = this._onDidChangeProvider.event;

	applySelection(_selection: LocalModelProviderSelection): ILocalModelProvider | undefined {
		return this.provider;
	}

	setProvider(provider: ILocalModelProvider | undefined): void {
		this.provider = provider;
		this._onDidChangeProvider.fire(provider);
	}

	dispose(): void {
		this._onDidChangeProvider.dispose();
	}
}

/** Registry stand-in: a cached snapshot plus the push signal, like a serving window's. */
class FakeByokLmBridgeRegistry implements IByokLmBridgeRegistry {

	declare readonly _serviceBrand: undefined;

	private _models: readonly IByokLmModelInfo[] = [];
	private readonly _onDidChangeModels = new Emitter<void>();
	readonly onDidChangeModels: Event<void> = this._onDidChangeModels.event;

	register(_clientId: string, _connection: IByokLmBridgeConnection): IDisposable {
		throw new Error('not used by the catalog');
	}

	getModels(): readonly IByokLmModelInfo[] {
		return this._models;
	}

	getServingConnection(): IByokLmBridgeConnection | undefined {
		return undefined;
	}

	async whenModelAvailable(): Promise<boolean> {
		return false;
	}

	setModels(models: readonly IByokLmModelInfo[]): void {
		this._models = models;
		this._onDidChangeModels.fire();
	}

	dispose(): void {
		this._onDidChangeModels.dispose();
	}
}

function asProvider(fake: FakeLocalModelProvider): ILocalModelProvider {
	return fake as unknown as ILocalModelProvider;
}

// #endregion

suite('modelCatalog', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function toDisposableLike(disposable: { dispose(): void }): IDisposable {
		return { dispose: () => disposable.dispose() };
	}

	function createService(): { service: IModelCatalogService; setup: FakeLocalModelSetupService; registry: FakeByokLmBridgeRegistry } {
		const setup = new FakeLocalModelSetupService();
		const registry = new FakeByokLmBridgeRegistry();
		const service = new ModelCatalogService(setup, registry);
		store.add(service);
		store.add(toDisposableLike(setup));
		store.add(toDisposableLike(registry));
		return { service, setup, registry };
	}

	// #region buildModelCatalog

	test('unions installed local rows and BYOK models into unified selection entries', () => {
		const entries = buildModelCatalog([LOCAL_ROW], [BYOK_MODEL]);
		assert.deepStrictEqual(entries, [
			{
				selectionId: 'vscode-on-device/mai-code',
				label: 'MAI Code 7B',
				source: 'local',
				maxContextWindow: 32768,
				maxPromptTokens: 30720,
				maxOutputTokens: 2048,
				supportsVision: false,
			},
			{
				selectionId: 'ollama/qwen3-coder',
				label: 'Qwen3 Coder',
				source: 'byok',
				maxContextWindow: 40960,
				maxPromptTokens: undefined,
				maxOutputTokens: 4096,
				supportsVision: true,
			},
		]);
	});

	test('a BYOK label falls back to the provider-local id, and a group stays inside the selection id', () => {
		const grouped: IByokLmModelInfo = { vendor: 'openai', id: 'gpt-mini', modelIdentifier: 'openai/team/gpt-mini' };
		const entries = buildModelCatalog([], [grouped]);
		assert.strictEqual(entries.length, 1);
		assert.strictEqual(entries[0].selectionId, 'openai/team/gpt-mini');
		assert.strictEqual(entries[0].label, 'gpt-mini');
		assert.strictEqual(entries[0].source, 'byok');
	});

	test('empty inputs yield an empty catalog', () => {
		assert.deepStrictEqual(buildModelCatalog([], []), []);
	});

	// #endregion

	// #region ModelCatalogService

	test('the catalog is empty without a provider or BYOK models', () => {
		const { service } = createService();
		assert.deepStrictEqual(service.getAvailableModelCatalog().get(), []);
	});

	test('the catalog follows provider swaps and model-row changes', () => {
		const { service, setup } = createService();
		const provider = new FakeLocalModelProvider([LOCAL_ROW]);
		setup.setProvider(asProvider(provider));
		assert.deepStrictEqual(service.getAvailableModelCatalog().get().map(entry => entry.selectionId), ['vscode-on-device/mai-code']);

		provider.setRows([]);
		assert.deepStrictEqual(service.getAvailableModelCatalog().get(), []);

		// A swap to no provider (selection 'none') withdraws the local rows.
		setup.setProvider(undefined);
		assert.deepStrictEqual(service.getAvailableModelCatalog().get(), []);
		provider.dispose();
	});

	test('the catalog follows BYOK snapshot changes and keeps local rows first', () => {
		const { service, setup, registry } = createService();
		const provider = new FakeLocalModelProvider([LOCAL_ROW]);
		setup.setProvider(asProvider(provider));
		registry.setModels([BYOK_MODEL]);
		assert.deepStrictEqual(
			service.getAvailableModelCatalog().get().map(entry => entry.selectionId),
			['vscode-on-device/mai-code', 'ollama/qwen3-coder'],
		);
		registry.setModels([]);
		assert.deepStrictEqual(
			service.getAvailableModelCatalog().get().map(entry => entry.selectionId),
			['vscode-on-device/mai-code'],
		);
		provider.dispose();
	});

	// #endregion
});
