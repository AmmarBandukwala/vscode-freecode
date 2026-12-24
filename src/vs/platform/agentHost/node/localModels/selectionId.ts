/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { LOCAL_MODEL_SENTINEL_PROVIDER_NAME } from '../../common/localModel.js';

/**
 * The selection id of a direct-selection row, `vscode-on-device/<id>`. The runtime accepts the bare `<id>` in `setModel`
 * but resolves it as a CAPI model, so rows are only ever published and selected by this id.
 */
export function getLocalModelSelectionId(rowId: string): string {
	return `${LOCAL_MODEL_SENTINEL_PROVIDER_NAME}/${rowId}`;
}

/**
 * Parses a unified selection id into the serving alias of its direct-selection row, or `undefined` when
 * `id` is not a local selection id. The single selection-id-keyed resolution the proxies and the catalog
 * share: a request model id is resolved through here, never through a Copilot `capiId`.
 */
export function parseLocalModelSelectionId(id: string | undefined): string | undefined {
	if (!id) {
		return undefined;
	}
	const prefix = `${LOCAL_MODEL_SENTINEL_PROVIDER_NAME}/`;
	return id.startsWith(prefix) && id.length > prefix.length ? id.slice(prefix.length) : undefined;
}

/** Whether `id` is the unified selection id of a local (bridge) direct-selection row. */
export function isLocalModelSelectionId(id: string | undefined): boolean {
	return parseLocalModelSelectionId(id) !== undefined;
}
