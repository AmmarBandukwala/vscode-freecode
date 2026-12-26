/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { DisposableStore, IDisposable } from '../../../../base/common/lifecycle.js';
import { Event } from '../../../../base/common/event.js';
import { IObservable, constObservable } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ICreatedDevContainerEnvironment, IDevContainerAgentHostConnector, IDevContainerAgentHostService, IDevContainerAgentHostTarget, IDevContainerEnvironment, IDevContainerEnvironmentCreateOptions, IDevContainerFolderContainer } from '../common/devContainerAgentHostService.js';

/**
 * Null implementation of {@link IDevContainerAgentHostService} for windows without Dev Container
 * support: no connector can ever launch a workspace, so every Dev Container affordance stays hidden.
 */
export class NullDevContainerAgentHostService implements IDevContainerAgentHostService {
	declare readonly _serviceBrand: undefined;

	readonly onDidChangeAvailability = Event.None;

	readonly environments: IObservable<readonly IDevContainerEnvironment[]> = constObservable([]);
	readonly environmentHosts: IObservable<ReadonlySet<string>> = constObservable(new Set<string>());
	readonly folderContainers: IObservable<readonly IDevContainerFolderContainer[]> = constObservable([]);

	registerConnector(_connector: IDevContainerAgentHostConnector): IDisposable {
		return new DisposableStore();
	}

	async isAvailable(_workspaceUri: URI): Promise<boolean> {
		return false;
	}

	async connect(_workspaceUri: URI, _token: CancellationToken, _options?: { readonly sandboxEnabled?: boolean; readonly requireRunning?: boolean }): Promise<IDevContainerAgentHostTarget> {
		throw new Error('Dev Containers are not supported in this window.');
	}

	getSandboxSupported(_workspaceUri: URI): boolean | undefined {
		return undefined;
	}

	async showLog(_workspaceUri: URI): Promise<void> { }

	async disconnect(_workspaceUri: URI): Promise<void> { }

	async createEnvironment(_sourceAddress: string, _options: IDevContainerEnvironmentCreateOptions): Promise<ICreatedDevContainerEnvironment> {
		throw new Error('Dev Containers are not supported in this window.');
	}

	async deleteEnvironment(_address: string): Promise<void> { }

	async refreshFolderContainers(): Promise<void> { }
}

// Of the Agents window and of editor windows, whose sessions providers used to create Dev Container sessions
registerSingleton(IDevContainerAgentHostService, NullDevContainerAgentHostService, InstantiationType.Delayed);
