/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../base/common/cancellation.js';
import { localize } from '../../nls.js';
import { InstantiationType, registerSingleton } from '../../platform/instantiation/common/extensions.js';
import { IRemoteWorkspaceFolder, IRemoteWorkspaceHandoffService, RemoteAgentHostHandoffResult, RemoteWorkspaceHandoffResult } from '../common/remoteWorkspaceHandoff.js';

/**
 * Null implementation of {@link IRemoteWorkspaceHandoffService} for windows without remote agent hosts:
 * no SSH, WSL or tunnel host can be handed off, so every handoff reports why the remote is unavailable.
 */
export class NullRemoteWorkspaceHandoffService implements IRemoteWorkspaceHandoffService {
	declare readonly _serviceBrand: undefined;

	async resolveHost(_remoteAuthority: string, _token: CancellationToken): Promise<RemoteAgentHostHandoffResult> {
		return { unavailableReason: localize('remoteWorkspaceHandoff.noRemoteHosts', "Remote agent hosts are not available in this window.") };
	}

	async resolveFolder(_folder: IRemoteWorkspaceFolder, _token: CancellationToken): Promise<RemoteWorkspaceHandoffResult> {
		return { unavailableReason: localize('remoteWorkspaceHandoff.noRemoteHosts', "Remote agent hosts are not available in this window.") };
	}
}

// Of the Agents window, whose workspace handoff used to resolve remote agent hosts
registerSingleton(IRemoteWorkspaceHandoffService, NullRemoteWorkspaceHandoffService, InstantiationType.Delayed);
