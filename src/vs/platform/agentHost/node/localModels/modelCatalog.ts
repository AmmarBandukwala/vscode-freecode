/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { IObservable, observableValue } from '../../../../base/common/observable.js';
import { createDecorator } from '../../../instantiation/common/instantiation.js';
import { getByokLmAgentModelId, type IByokLmModelInfo } from '../../common/agentHostByokLm.js';
import { IByokLmBridgeRegistry } from '../byokLmBridgeRegistry.js';
import { ILocalModelSetupService } from './localModelSetupService.js';
import type { ILocalModelModelRow } from './localModelProvider.js';
import { getLocalModelSelectionId, parseLocalModelSelectionId } from './selectionId.js';

/**
 * One selectable model of the unified catalog: the union of the bridge's installed
 * direct-selection rows and the renderer BYOK snapshot. The `selectionId` is the
 * provider-neutral id the picker writes into the session config, the harnesses
 * project into their launch configs, and the proxies resolve back to an upstream —
 * `vscode-on-device/<alias>` for a local row (see `getLocalModelSelectionId`),
 * `vendor/[group/]id` for a BYOK model (see `getByokLmAgentModelId`).
 */
export interface IModelCatalogEntry {
	readonly selectionId: string;
	readonly label: string;
	readonly source: 'local' | 'byok';
	readonly maxContextWindow: number | undefined;
	readonly maxPromptTokens: number | undefined;
	readonly maxOutputTokens: number | undefined;
	readonly supportsVision: boolean;
}

/** Whether `id` is a local catalog selection id; the harness auth gates use this to skip the Copilot gate. */
export function isLocalCatalogSelectionId(id: string | undefined): boolean {
	return parseLocalModelSelectionId(id) !== undefined;
}

/**
 * Whether `id` is a BYOK catalog selection id (`vendor/[group/]id`). Mirrors the
 * proxy upstreams' canonical split (see `isByokProxyModelId`): the on-device prefix
 * belongs to the local bridge and a bare id is cloud-shaped, so neither is BYOK.
 */
export function isByokCatalogSelectionId(id: string | undefined): boolean {
	if (!id || isLocalCatalogSelectionId(id)) {
		return false;
	}
	const separator = id.indexOf('/');
	return separator > 0 && separator < id.length - 1;
}

/**
 * Builds the unified catalog: installed local rows first, then the renderer's BYOK
 * models. Pure; both inputs may be empty. Local rows never collide with BYOK ids
 * because the BYOK shape excludes the sentinel prefix.
 */
export function buildModelCatalog(localRows: readonly ILocalModelModelRow[], byokModels: readonly IByokLmModelInfo[]): IModelCatalogEntry[] {
	const entries: IModelCatalogEntry[] = [];
	for (const row of localRows) {
		entries.push({
			selectionId: getLocalModelSelectionId(row.id),
			label: row.name,
			source: 'local',
			maxContextWindow: row.maxContextWindow,
			maxPromptTokens: row.maxPromptTokens,
			maxOutputTokens: row.maxOutputTokens,
			supportsVision: false,
		});
	}
	for (const model of byokModels) {
		entries.push({
			selectionId: getByokLmAgentModelId(model),
			label: model.name ?? model.id,
			source: 'byok',
			maxContextWindow: model.maxContextWindowTokens,
			maxPromptTokens: model.maxPromptTokens,
			maxOutputTokens: model.maxOutputTokens,
			supportsVision: model.supportsVision ?? false,
		});
	}
	return entries;
}

export const IModelCatalogService = createDecorator<IModelCatalogService>('modelCatalogService');

/**
 * The unified local+BYOK model catalog every kept harness publishes its picker
 * rows from. Inert where neither source exists: no bridge provider (remote hosts,
 * `chat.copilot.localModel.enabled` off) and no serving renderer connection.
 */
export interface IModelCatalogService {
	readonly _serviceBrand: undefined;

	/** The current catalog; updates when the bridge provider swaps, its rows change, or the BYOK snapshot is pushed. */
	getAvailableModelCatalog(): IObservable<readonly IModelCatalogEntry[]>;
}

/** {@link IModelCatalogService} over {@link ILocalModelSetupService} and {@link IByokLmBridgeRegistry}. */
export class ModelCatalogService extends Disposable implements IModelCatalogService {

	declare readonly _serviceBrand: undefined;

	private readonly _catalog = observableValue<readonly IModelCatalogEntry[]>('modelCatalog', []);
	private readonly _providerListener = this._register(new DisposableStore());

	constructor(
		@ILocalModelSetupService private readonly _setup: ILocalModelSetupService,
		@IByokLmBridgeRegistry private readonly _byok: IByokLmBridgeRegistry,
	) {
		super();
		this._register(this._setup.onDidChangeProvider(provider => {
			this._bindProviderRows(provider?.onDidChangeModelRows);
			this._refresh();
		}));
		this._register(this._byok.onDidChangeModels(() => this._refresh()));
		this._bindProviderRows(this._setup.provider?.onDidChangeModelRows);
		this._refresh();
	}

	getAvailableModelCatalog(): IObservable<readonly IModelCatalogEntry[]> {
		return this._catalog;
	}

	private _bindProviderRows(onDidChangeModelRows: Event<void> | undefined): void {
		this._providerListener.clear();
		if (onDidChangeModelRows) {
			this._providerListener.add(onDidChangeModelRows(() => this._refresh()));
		}
	}

	private _refresh(): void {
		this._catalog.set(buildModelCatalog(this._setup.provider?.getModelRows() ?? [], this._byok.getModels()), undefined);
	}
}
