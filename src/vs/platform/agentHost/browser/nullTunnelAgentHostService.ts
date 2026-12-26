/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../base/common/event.js';
import { ICachedTunnel, ITunnelAgentHostService, ITunnelDiscoveryOptions, ITunnelInfo, ITunnelVisibility, TunnelAutoConnectMode, TunnelGatewayServerType } from '../common/tunnelAgentHost.js';
import { InstantiationType, registerSingleton } from '../../instantiation/common/extensions.js';

/**
 * Null implementation of {@link ITunnelAgentHostService} for windows without dev tunnel support:
 * discovery finds no tunnels and connecting always fails.
 */
export class NullTunnelAgentHostService implements ITunnelAgentHostService {
	declare readonly _serviceBrand: undefined;

	readonly onDidChangeTunnels = Event.None;

	readonly canDeleteTunnels = false;

	async listTunnels(_options?: ITunnelDiscoveryOptions): Promise<ITunnelInfo[]> {
		return [];
	}

	getAutoConnectMode(_tunnel: ITunnelInfo): TunnelAutoConnectMode {
		return 'prompt';
	}

	async connect(_tunnel: ITunnelInfo, _authProvider?: 'github' | 'microsoft', _options?: { readonly userInitiated?: boolean }): Promise<void> {
		throw new Error('Dev tunnels are not supported in this window.');
	}

	async deleteTunnel(_tunnel: ITunnelInfo, _authProvider?: 'github' | 'microsoft'): Promise<void> { }

	async disconnect(_address: string): Promise<void> { }

	getCachedTunnels(): ICachedTunnel[] {
		return [];
	}

	cacheTunnel(_tunnel: ITunnelInfo, _authProvider?: 'github' | 'microsoft'): void { }

	updateCachedTunnel(_tunnel: ITunnelInfo): void { }

	removeCachedTunnel(_tunnelId: string): void { }

	isTunnelDismissed(_tunnelId: string): boolean {
		return false;
	}

	getTunnelVisibility(): ITunnelVisibility {
		return { dismissed: [], autoConnectSuppressed: [] };
	}

	dismissTunnel(_tunnelId: string): void { }

	clearTunnelDismissal(_tunnelId: string): void { }

	isAutoConnectSuppressed(_tunnelId: string): boolean {
		return false;
	}

	suppressAutoConnect(_tunnelId: string): void { }

	clearAutoConnectSuppression(_tunnelId: string): void { }

	async getAuthProvider(_options?: { silent?: boolean }): Promise<'github' | 'microsoft' | undefined> {
		return undefined;
	}

	getSelectedServerType(_address: string): TunnelGatewayServerType | 'unknown' | undefined {
		return undefined;
	}
}

// Of the Agents window, whose actions used to resolve dev tunnels
registerSingleton(ITunnelAgentHostService, NullTunnelAgentHostService, InstantiationType.Delayed);
