/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../base/common/event.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { NullLogService } from '../../../log/common/log.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import type { IByokLmBridgeConnection, IByokLmModelInfo } from '../../common/agentHostByokLm.js';
import { CODEX_COPILOT_MODEL_PROVIDER, parseCodexModelSelection } from '../../common/codexModelSelection.js';
import { CLAUDE_AGENT_PROVIDER_ID, CODEX_AGENT_PROVIDER_ID } from '../../common/agent.js';
import type { IByokLmBridgeRegistry } from '../../node/byokLmBridgeRegistry.js';
import { ByokMessagesUpstream, ByokResponsesUpstream } from '../../node/byokLm/upstreams/byokUpstreams.js';
import { buildCodexResumeParams } from '../../node/codex/codexLaunchConfig.js';
import { projectCodexCatalogModels } from '../../node/codex/codexAgent.js';
import { projectClaudeCatalogModels } from '../../node/claude/claudeAgent.js';
import { resolveClaudeSessionTransport, toClaudeSdkModelId } from '../../node/claude/claudeModelSelection.js';
import type { ILocalModelSetupService } from '../../node/localModels/localModelSetupService.js';
import type { ILocalModelModelRow, ILocalModelProvider, LocalModelProviderSelection } from '../../node/localModels/localModelProvider.js';
import { buildModelCatalog, isByokCatalogSelectionId, isLocalCatalogSelectionId, type IModelCatalogEntry } from '../../node/localModels/modelCatalog.js';
import type { IDirectFamilyLookup, ILocalModelLiveGates, IServingAccess, IServingIdentity, IServingLease, IServingSlot, IQueuedSlotOptions, IServingSnapshot } from '../../node/localModels/shim/servingAccess.js';
import { LocalMessagesUpstream } from '../../node/localModels/upstreams/localMessagesUpstream.js';
import { LocalResponsesUpstream } from '../../node/localModels/upstreams/localResponsesUpstream.js';

// #region Fakes

const ALIAS = 'mai-code';
const LOCAL_SELECTION_ID = `vscode-on-device/${ALIAS}`;
const BYOK_VENDOR = 'ollama';
const BYOK_MODEL_ID = 'qwen3-coder';
const BYOK_SELECTION_ID = `${BYOK_VENDOR}/${BYOK_MODEL_ID}`;

const LOCAL_ROW: ILocalModelModelRow = {
	id: ALIAS,
	name: 'MAI Code 7B',
	familyId: 'family-1',
	contentId: 'content-1',
	active: true,
	maxContextWindow: 32768,
	maxPromptTokens: 30720,
	maxOutputTokens: 2048,
};

const BYOK_MODEL: IByokLmModelInfo = {
	vendor: BYOK_VENDOR,
	id: BYOK_MODEL_ID,
	name: 'Qwen3 Coder',
	modelIdentifier: `${BYOK_VENDOR}/${BYOK_MODEL_ID}`,
	maxOutputTokens: 4096,
};

/** Serving stand-in that only resolves the installed alias; enough for `servesModel`. */
class FakeServingAccess implements IServingAccess {

	private readonly _families = new Map<string, IDirectFamilyLookup>([
		[ALIAS, { familyId: 'family-1', displayName: 'MAI Code 7B', state: 'active' }],
	]);

	getGates(): ILocalModelLiveGates {
		return { enabled: true, accountGate: true, useInAuto: false };
	}
	getAccountGeneration(): number {
		return 1;
	}
	getActiveServing(): IServingSnapshot | undefined {
		return undefined;
	}
	getHeldServing(): IServingSnapshot | undefined {
		return undefined;
	}
	isEndpointDown(): boolean {
		return false;
	}
	markEndpointDown(): void { /* no-op */ }
	acquireServingLease(_identity: IServingIdentity): IServingLease | undefined {
		return undefined;
	}
	tryAcquireSlot(_lease: IServingLease): IServingSlot | undefined {
		return undefined;
	}
	async acquireSlot(_lease: IServingLease, _options: IQueuedSlotOptions): Promise<IServingSlot> {
		throw new Error('not used by servesModel');
	}
	async ensureStarted(): Promise<IServingSnapshot> {
		throw new Error('not used by servesModel');
	}
	findFamilyByAlias(alias: string): IDirectFamilyLookup | undefined {
		return this._families.get(alias);
	}
}

/** Setup-service stand-in owning one provider with direct rows and a serving access. */
class FakeLocalModelSetupService implements ILocalModelSetupService {

	declare readonly _serviceBrand: undefined;
	readonly isLocalAgentHost = true;
	provider: ILocalModelProvider | undefined;
	readonly servingAccess: IServingAccess | undefined = new FakeServingAccess();

	private readonly _onDidChangeProvider = new Emitter<ILocalModelProvider | undefined>();
	readonly onDidChangeProvider: Event<ILocalModelProvider | undefined> = this._onDidChangeProvider.event;

	constructor() {
		this.provider = {
			getModelRows: () => [LOCAL_ROW],
			onDidChangeModelRows: Event.None,
			servingAccess: this.servingAccess,
		} as unknown as ILocalModelProvider;
	}

	applySelection(_selection: LocalModelProviderSelection): ILocalModelProvider | undefined {
		return this.provider;
	}

	dispose(): void {
		this._onDidChangeProvider.dispose();
	}
}

/** Registry stand-in with a fixed snapshot; `servesModel` never touches the connection. */
class FakeByokLmBridgeRegistry implements IByokLmBridgeRegistry {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeModels = new Emitter<void>();
	readonly onDidChangeModels: Event<void> = this._onDidChangeModels.event;

	register(_clientId: string, _connection: IByokLmBridgeConnection): IDisposable {
		throw new Error('not used by servesModel');
	}
	getModels(): readonly IByokLmModelInfo[] {
		return [BYOK_MODEL];
	}
	getServingConnection(): IByokLmBridgeConnection | undefined {
		return undefined;
	}
	async whenModelAvailable(): Promise<boolean> {
		return false;
	}

	dispose(): void {
		this._onDidChangeModels.dispose();
	}
}

// #endregion

/**
 * Pins the Task 9 contract end to end (at unit level): a catalog entry's unified
 * selection id survives the session-config `ModelSelection`, projects to the
 * harness-valid model id the CLI sends as `body.model`, and the proxy upstream for
 * that source claims exactly that id — for both sources and both harnesses.
 */
suite('selectionRoundTrip', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let catalog: readonly IModelCatalogEntry[] = [];

	setup(() => {
		catalog = buildModelCatalog([LOCAL_ROW], [BYOK_MODEL]);
	});

	function entry(source: 'local' | 'byok') {
		const found = catalog.find(candidate => candidate.source === source);
		assert.ok(found, `catalog is missing the ${source} entry`);
		return found;
	}

	// #region codex

	test('local entry: selection id reaches the codex launch config and the local responses upstream serves it', () => {
		const selected = { id: entry('local').selectionId };
		const parsed = parseCodexModelSelection(selected);
		assert.strictEqual(parsed.modelProvider, CODEX_COPILOT_MODEL_PROVIDER);
		const params = buildCodexResumeParams(parsed, 'thread-1', {});
		assert.strictEqual(params.model, LOCAL_SELECTION_ID);

		const setup = new FakeLocalModelSetupService();
		store.add({ dispose: () => setup.dispose() });
		const upstream = store.add(new LocalResponsesUpstream(setup, new NullLogService()));
		assert.strictEqual(upstream.servesModel(params.model), true);
	});

	test('byok entry: selection id reaches the codex launch config and the BYOK responses upstream serves it', () => {
		const selected = { id: entry('byok').selectionId };
		const parsed = parseCodexModelSelection(selected);
		assert.strictEqual(parsed.modelProvider, CODEX_COPILOT_MODEL_PROVIDER);
		const params = buildCodexResumeParams(parsed, 'thread-1', {});
		assert.strictEqual(params.model, BYOK_SELECTION_ID);

		const registry = new FakeByokLmBridgeRegistry();
		store.add({ dispose: () => registry.dispose() });
		const upstream = store.add(new ByokResponsesUpstream(registry, new NullLogService()));
		assert.strictEqual(upstream.servesModel(params.model), true);
	});

	// #endregion

	// #region claude

	test('local entry: selection id reaches the SDK model id, forces the proxy transport, and the local messages upstream serves it', () => {
		const selected = { id: entry('local').selectionId };
		const sdkModelId = toClaudeSdkModelId(selected);
		assert.strictEqual(sdkModelId, LOCAL_SELECTION_ID);
		// A local selection must never follow a native host default onto the SDK's own transport.
		assert.strictEqual(resolveClaudeSessionTransport({ model: selected, defaultMode: 'native' }), 'proxy');

		const setup = new FakeLocalModelSetupService();
		store.add({ dispose: () => setup.dispose() });
		const upstream = store.add(new LocalMessagesUpstream(setup, new NullLogService()));
		assert.strictEqual(upstream.servesModel(sdkModelId), true);
	});

	test('byok entry: selection id reaches the SDK model id, forces the proxy transport, and the BYOK messages upstream serves it', () => {
		const selected = { id: entry('byok').selectionId };
		const sdkModelId = toClaudeSdkModelId(selected);
		assert.strictEqual(sdkModelId, BYOK_SELECTION_ID);
		assert.strictEqual(resolveClaudeSessionTransport({ model: selected, defaultMode: 'native' }), 'proxy');

		const registry = new FakeByokLmBridgeRegistry();
		store.add({ dispose: () => registry.dispose() });
		const upstream = store.add(new ByokMessagesUpstream(registry, new NullLogService()));
		assert.strictEqual(upstream.servesModel(sdkModelId), true);
	});

	// #endregion

	// #region harness gates and projections

	test('the harness auth gates treat catalog ids as locally served, and cloud ids as not', () => {
		assert.strictEqual(isLocalCatalogSelectionId(LOCAL_SELECTION_ID), true);
		assert.strictEqual(isLocalCatalogSelectionId(BYOK_SELECTION_ID), false);
		assert.strictEqual(isByokCatalogSelectionId(BYOK_SELECTION_ID), true);
		assert.strictEqual(isByokCatalogSelectionId(LOCAL_SELECTION_ID), false);
		// A plain cloud model id (bare) and a provider-qualified selection are not BYOK-shaped.
		assert.strictEqual(isByokCatalogSelectionId('gpt-5.1-codex'), false);
		assert.strictEqual(isByokCatalogSelectionId('@provider=vscode-proxy:gpt-5.1-codex'), false);
	});

	test('harness projections publish the selection id verbatim under the owning agent provider', () => {
		const codexModels = projectCodexCatalogModels(catalog);
		assert.deepStrictEqual(codexModels.map(model => model.id), [LOCAL_SELECTION_ID, BYOK_SELECTION_ID]);
		assert.ok(codexModels.every(model => model.provider === CODEX_AGENT_PROVIDER_ID));
		assert.deepStrictEqual(codexModels.map(model => model.name), ['MAI Code 7B', 'Qwen3 Coder']);
		assert.strictEqual(codexModels[0].maxContextWindow, 32768);
		assert.strictEqual(codexModels[0].maxOutputTokens, 2048);

		const claudeModels = projectClaudeCatalogModels(catalog);
		assert.deepStrictEqual(claudeModels.map(model => model.id), [LOCAL_SELECTION_ID, BYOK_SELECTION_ID]);
		assert.ok(claudeModels.every(model => model.provider === CLAUDE_AGENT_PROVIDER_ID));
	});

	// #endregion
});
