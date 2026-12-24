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
