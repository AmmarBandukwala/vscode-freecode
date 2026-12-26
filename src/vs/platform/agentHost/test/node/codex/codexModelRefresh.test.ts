/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IAgentHostStartupPerformance, NullAgentHostStartupPerformance } from '../../../node/agentHostStartupPerformance.js';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Event } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../base/test/common/virtualScheduling/index.js';
import { INativeEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { ITelemetryService } from '../../../../telemetry/common/telemetry.js';
import { NullTelemetryService } from '../../../../telemetry/common/telemetryUtils.js';
import { IAgentHostGitHubEndpointService } from '../../../node/agentHostGitHubEndpointService.js';
import { IAgentHostProxyResolver } from '../../../node/agentHostProxyResolver.js';
import { AgentConfigurationService, IAgentConfigurationService } from '../../../node/agentConfigurationService.js';
import { IAgentHostWorktreeIsolation, NullAgentHostWorktreeIsolation } from '../../../node/shared/worktreeIsolation.js';
import { IAgentHostCustomizationEnablementService } from '../../../node/agentHostCustomizationEnablementService.js';
import { AgentHostStateManager } from '../../../node/agentHostStateManager.js';
import { IAgentHostSessionTitleSignal } from '../../../node/agentHostSessionTitleSignal.js';
import { IAgentSdkDownloader } from '../../../node/agentSdkDownloader.js';
import { RecordingAgentSdkDownloader } from '../testAgentSdkDownloader.js';
import { IAgentHostCheckpointService, NULL_CHECKPOINT_SERVICE } from '../../../common/agentHostCheckpointService.js';
import { AGENT_SDK_SETUP_DOWNLOAD_REQUEST_KEY, AGENT_SDK_SETUP_RELOAD_REQUEST_KEY, agentSdkSetupStatusKey, readAgentSdkSetupInfos, type AgentSdkDownloadStatus } from '../../../common/agentSdkSetup.js';
import { AgentChatMigrationDeferred, AgentSession, fixedChatOwnerRef } from '../../../common/agent.js';
import { ActionType } from '../../../common/state/sessionActions.js';
import { buildDefaultChatUri } from '../../../common/state/sessionState.js';
import { CodexAgent, toCodexModelSelectionId } from '../../../node/codex/codexAgent.js';
import { ICodexProxyService } from '../../../node/codex/codexProxyService.js';
import { ISessionDataService } from '../../../common/sessionDataService.js';
import { AgentHostFileEditCoordinator, IAgentHostFileEditCoordinator } from '../../../node/agentHostFileEditCoordinator.js';
import { createTestGitHubEndpointService } from '../testGitHubEndpointService.js';
import { IAgentHostOTelService } from '../../../common/otel/agentHostOTelService.js';
import { createNoopCustomizationEnablementService } from '../testCustomizationEnablementService.js';
import { createTestAgentHostProxyResolver } from '../agentServiceTestUtils.js';
import { createNullSessionDataService } from '../../common/sessionTestHelpers.js';
import { IModelCatalogService, type IModelCatalogEntry } from '../../../node/localModels/modelCatalog.js';

interface ITestAgentContext {
	readonly agent: CodexAgent;
	readonly stateManager: AgentHostStateManager;
	readonly configurationService: AgentConfigurationService;
	readonly sdkDownloader: RecordingAgentSdkDownloader;
}

/**
 * The downloader defaults to "SDK already on disk", which is what makes these
 * tests deterministic — otherwise the answer depends on whether the machine
 * running the suite has `@openai/codex` in `node_modules`. Tests wanting the
 * cold case override `_isSdkResolvableWithoutDownload` directly.
 */
function createAgentContext(disposables: Pick<DisposableStore, 'add'>, sdkDownloader = new RecordingAgentSdkDownloader(), catalog: readonly IModelCatalogEntry[] = []): ITestAgentContext {
	const instantiationService = new TestInstantiationService();
	const logService = new NullLogService();
	const stateManager = disposables.add(new AgentHostStateManager(logService));
	const configurationService = disposables.add(new AgentConfigurationService(stateManager, logService));
	instantiationService.stub(ISessionDataService, createNullSessionDataService());
	instantiationService.stub(IAgentHostFileEditCoordinator, disposables.add(new AgentHostFileEditCoordinator()));
	instantiationService.stub(ICodexProxyService, { _serviceBrand: undefined });
	instantiationService.stub(IAgentConfigurationService, configurationService);
	instantiationService.stub(IAgentHostWorktreeIsolation, new NullAgentHostWorktreeIsolation());
	instantiationService.stub(IAgentHostStartupPerformance, NullAgentHostStartupPerformance);
	instantiationService.stub(IAgentHostCustomizationEnablementService, createNoopCustomizationEnablementService());
	instantiationService.stub(IAgentHostGitHubEndpointService, createTestGitHubEndpointService());
	instantiationService.stub(IAgentHostProxyResolver, createTestAgentHostProxyResolver());
	instantiationService.stub(IAgentSdkDownloader, sdkDownloader);
	instantiationService.stub(IAgentHostCheckpointService, NULL_CHECKPOINT_SERVICE);
	instantiationService.stub(IAgentHostOTelService, { _serviceBrand: undefined, getNativeSdkTelemetryConfig: async () => undefined });
	instantiationService.stub(IAgentHostSessionTitleSignal, { _serviceBrand: undefined, onDidChangeSessionTitle: Event.None });
	instantiationService.stub(IProductService, { _serviceBrand: undefined, version: '1.0.0-test' } as IProductService);
	instantiationService.stub(INativeEnvironmentService, { userHome: URI.file('/tmp') });
	instantiationService.stub(ILogService, logService);
	instantiationService.stub(IModelCatalogService, { _serviceBrand: undefined, getAvailableModelCatalog: () => constObservable<readonly IModelCatalogEntry[]>(catalog) });
	instantiationService.stub(ITelemetryService, NullTelemetryService);
	const agent = disposables.add(instantiationService.createInstance(CodexAgent));
	return { agent, stateManager, configurationService, sdkDownloader };
}

function createAgent(disposables: Pick<DisposableStore, 'add'>, sdkDownloader = new RecordingAgentSdkDownloader(), catalog: readonly IModelCatalogEntry[] = []): CodexAgent {
	return createAgentContext(disposables, sdkDownloader, catalog).agent;
}

/**
 * @param requests records every method the agent asks for, so a test can assert
 * on enumeration specifically — `config/read` shares this connection once the
 * SDK is local, so a raw "did we connect" count conflates callers.
 */
function createAppServerConnection(requests: string[] = []) {
	return {
		kind: 'ready',
		client: {
			request: async (method: string) => {
				requests.push(method);
				if (method === 'config/read') {
					return { config: { model_provider: 'openai' } };
				}
				if (method === 'thread/list') {
					return { data: [], nextCursor: null };
				}
				throw new Error(`Unexpected request: ${method}`);
			},
		},
		proxyHandle: { dispose() { } },
		child: { kill: () => true },
	};
}

suite('CodexAgent model refresh', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('keeps the persistent app-server stopped for ambient paths and catalog refreshes', async () => {
		const agent = createAgent(disposables);
		const requests: string[] = [];
		const connection = createAppServerConnection(requests);
		let connectionRequested = false;
		let rawConnectionRequests = 0;
		agent['_startRawConnection'] = async () => {
			rawConnectionRequests++;
			throw new Error('ambient startup must not start an app-server');
		};
		agent['_ensureConnection'] = async () => {
			connectionRequested = true;
			agent['_connection'] = connection as never;
			return connection as never;
		};
		await new Promise<void>(resolve => setImmediate(resolve));

		// These are all ambient registration/startup paths in AgentService. None is
		// an affirmative choice to use Codex.
		const discoveryListener = agent.onDidDiscoverChats(() => { });
		const migrated = await agent.listChatsToMigrate();
		const session = AgentSession.uri('codex', 'existing-session');
		const metadata = await agent.getChatMetadata(URI.parse(buildDefaultChatUri(session)), session);
		await agent.authenticate(agent.getProtectedResources()[0].resource, 'token-replayed-at-registration');
		await new Promise<void>(resolve => setTimeout(resolve, 0));
		discoveryListener.dispose();
		assert.deepStrictEqual({
			connectionRequested,
			rawConnectionRequests,
			metadata,
			migrated,
			models: agent.models.get(),
		}, {
			connectionRequested: false,
			rawConnectionRequests: 0,
			metadata: undefined,
			migrated: AgentChatMigrationDeferred,
			models: [],
		});

		// Even an ambient catalog refresh must not cross the session boundary.
		await agent.refreshModels();
		assert.strictEqual(connectionRequested, false);

		// Activation does not cross it either: the picker is served from the
		// unified catalog, with no `model/list` enumeration. The provider-config
		// read is stubbed because it has its own suite and would otherwise start
		// the app-server for a reason unrelated to model refresh.
		agent['_refreshProviderConfiguration'] = async () => { };
		agent['_activate']();
		await agent.refreshModels();

		assert.deepStrictEqual({
			connectionRequested,
			rawConnectionRequests,
			enumerations: requests.filter(method => method === 'model/list').length,
			models: agent.models.get(),
		}, {
			connectionRequested: false,
			rawConnectionRequests: 0,
			enumerations: 0,
			models: [],
		});
	});

	test('restored model waits for an authentication refresh queued behind activation', async () => {
		const firstRefreshStarted = new DeferredPromise<void>();
		const releaseFirstRefresh = new DeferredPromise<void>();
		const agent = createAgent(disposables);
		agent['_refreshProviderConfiguration'] = async () => { };
		let codexRefreshes = 0;
		agent['_refreshModels'] = async () => {
			codexRefreshes++;
			if (codexRefreshes === 1) {
				await firstRefreshStarted.complete();
				await releaseFirstRefresh.p;
			}
		};

		agent['_activate']();
		await firstRefreshStarted.p;
		const selectedModel = { id: toCodexModelSelectionId('vscode-proxy', 'my-model') };
		const session = { model: selectedModel };
		const resolution = agent['_resolveModel'](session as never).then(
			model => ({ model, error: undefined }),
			error => ({ model: undefined, error: error instanceof Error ? error.message : String(error) }),
		);

		await agent.authenticate(agent.getProtectedResources()[0].resource, 'token');
		await releaseFirstRefresh.complete();

		assert.deepStrictEqual({
			resolution: await resolution,
			sessionModel: session.model,
			codexRefreshes,
		}, {
			resolution: { model: selectedModel, error: undefined },
			sessionModel: selectedModel,
			codexRefreshes: 2,
		});
	});

	test('model resolution starts discovery when the catalog is empty', async () => {
		const agent = createAgent(disposables);
		agent['_githubToken'] = 'token';
		agent['_isSdkResolvableWithoutDownload'] = async () => false;
		const selectedModel = { id: toCodexModelSelectionId('vscode-proxy', 'my-model') };
		const session = { model: selectedModel };

		const resolved = await agent['_resolveModel'](session as never);

		assert.deepStrictEqual({ resolved, sessionModel: session.model }, {
			resolved: selectedModel,
			sessionModel: selectedModel,
		});
	});

	test('restores an unlisted model when no models from its provider are available', async () => {
		const agent = createAgent(disposables);
		agent['_githubToken'] = 'token';
		agent['_isSdkResolvableWithoutDownload'] = async () => false;
		await agent.refreshModels();
		const selectedModel = { id: toCodexModelSelectionId('openai', 'other-client-model') };
		const session = { model: selectedModel };

		const resolved = await agent['_resolveModel'](session as never);

		assert.deepStrictEqual({ resolved, sessionModel: session.model }, {
			resolved: selectedModel,
			sessionModel: selectedModel,
		});
	});

	test('restores an unavailable model using its provider default instead of the global default', async () => {
		const catalog: IModelCatalogEntry[] = [{
			selectionId: toCodexModelSelectionId('openai', 'cloud-model'),
			label: 'Cloud Model',
			source: 'byok',
			maxContextWindow: undefined,
			maxPromptTokens: undefined,
			maxOutputTokens: undefined,
			supportsVision: false,
		}, {
			selectionId: toCodexModelSelectionId('vscode-proxy', 'my-model'),
			label: 'My Model',
			source: 'byok',
			maxContextWindow: undefined,
			maxPromptTokens: undefined,
			maxOutputTokens: undefined,
			supportsVision: false,
		}];
		const agent = createAgent(disposables, undefined, catalog);
		const session = { model: { id: toCodexModelSelectionId('vscode-proxy', 'other-client-model'), config: { thinkingLevel: 'high' } } };

		const resolved = await agent['_resolveModel'](session as never);

		assert.deepStrictEqual({ resolved, sessionModel: session.model, globalDefault: agent.models.get()[0].id }, {
			resolved: { id: toCodexModelSelectionId('vscode-proxy', 'my-model') },
			sessionModel: { id: toCodexModelSelectionId('vscode-proxy', 'my-model') },
			globalDefault: toCodexModelSelectionId('openai', 'cloud-model'),
		});
	});

	test('restores a saved model even when discovery returns an empty catalog', async () => {
		const agent = createAgent(disposables);
		agent['_isSdkResolvableWithoutDownload'] = async () => false;
		const selectedModel = { id: toCodexModelSelectionId('openai', 'other-client-model'), config: { reasoningEffort: 'high' } };
		const session = { model: selectedModel };

		const resolved = await agent['_resolveModel'](session as never);

		assert.deepStrictEqual({ resolved, sessionModel: session.model }, {
			resolved: selectedModel,
			sessionModel: selectedModel,
		});
	});

	test('model resolution still rejects an empty catalog without a saved model', async () => {
		const agent = createAgent(disposables);
		agent['_isSdkResolvableWithoutDownload'] = async () => false;

		await assert.rejects(agent['_resolveModel']({ model: undefined } as never), /Codex has no available models/);
	});

	test('starts host-requested chat discovery when Codex activates', async () => {
		const agent = createAgent(disposables);
		const requests: string[] = [];
		const connection = createAppServerConnection(requests);
		agent['_ensureConnection'] = async () => {
			agent['_connection'] = connection as never;
			return connection as never;
		};

		await agent.startChatDiscovery();
		const discoveriesBeforeActivation = requests.filter(method => method === 'thread/list').length;
		agent['_activate']();
		await agent.startChatDiscovery();

		assert.deepStrictEqual({
			discoveriesBeforeActivation,
			discoveriesAfterActivation: requests.filter(method => method === 'thread/list').length,
		}, {
			discoveriesBeforeActivation: 0,
			discoveriesAfterActivation: 1,
		});
	});

	test('queues a fresh model refresh when Codex activates during an ambient refresh', async () => {
		const ambientRefreshStarted = new DeferredPromise<void>();
		const releaseAmbientRefresh = new DeferredPromise<void>();
		const agent = createAgent(disposables);
		agent['_githubToken'] = 'token';
		agent['_refreshProviderConfiguration'] = async () => { };
		let codexRefreshes = 0;
		agent['_refreshModels'] = async () => {
			codexRefreshes++;
			if (codexRefreshes === 1) {
				await ambientRefreshStarted.complete();
				await releaseAmbientRefresh.p;
			}
		};

		const ambientRefresh = agent.refreshModels();
		await ambientRefreshStarted.p;
		agent['_activate']();
		const activatedRefresh = agent.refreshModels();
		await releaseAmbientRefresh.complete();
		await Promise.all([ambientRefresh, activatedRefresh]);

		// The activation refresh queued behind the ambient one and still ran: the
		// catalog an activated provider publishes must reflect the activation.
		assert.strictEqual(codexRefreshes, 2);
	});

	test('an explicit session restore activates metadata reads while ambient listing stays passive', async () => {
		const ctx = createAgentContext(disposables);
		const session = AgentSession.uri('codex', 'restore-activation');
		const chat = URI.parse(buildDefaultChatUri(session));
		let reads = 0;
		ctx.agent['_refreshProviderConfiguration'] = async () => { };
		ctx.agent['_readSession'] = async () => {
			reads++;
			return undefined;
		};

		const ambient = await ctx.agent.getChatMetadata(chat, session);
		const activatedAfterAmbient = ctx.agent['_activated'];
		const fallback = await ctx.agent.getChatMetadata(chat, session, undefined, { registryFallback: { startTime: 1, modifiedTime: 2 } });
		const restored = await ctx.agent.getChatMetadata(chat, session, undefined, { activation: 'restore' });

		assert.deepStrictEqual({
			ambient,
			activatedAfterAmbient,
			fallback,
			restored,
			activatedAfterRestore: ctx.agent['_activated'],
			reads,
		}, {
			ambient: undefined,
			activatedAfterAmbient: false,
			fallback: { chat, startTime: 1, modifiedTime: 2 },
			restored: undefined,
			activatedAfterRestore: true,
			reads: 1,
		});
	});

	test('shutdown suppresses chat discovery whose SDK check was already in flight', async () => {
		const agent = createAgent(disposables);
		agent['_activated'] = true;
		const sdkCheckStarted = new DeferredPromise<void>();
		const releaseSdkCheck = new DeferredPromise<void>();
		let catalogueReads = 0;
		agent['_isSdkResolvableWithoutDownload'] = async () => {
			await sdkCheckStarted.complete(undefined);
			await releaseSdkCheck.p;
			return true;
		};
		agent['_emitCodexChats'] = async () => {
			catalogueReads++;
			return true;
		};

		const discovery = agent['_startCodexChatDiscovery']();
		await sdkCheckStarted.p;
		await agent.shutdown();
		await releaseSdkCheck.complete(undefined);
		await discovery;

		assert.strictEqual(catalogueReads, 0);
	});

	test('reports an empty catalog rather than downloading the SDK to enumerate', async () => {
		const sdkDownloader = new RecordingAgentSdkDownloader(false);
		const agent = createAgent(disposables, sdkDownloader);
		let ensureConnectionCalls = 0;
		agent['_isSdkResolvableWithoutDownload'] = async () => false;
		agent['_ensureConnection'] = async () => {
			ensureConnectionCalls++;
			return createAppServerConnection() as never;
		};

		await agent.refreshModels();

		// The download is an explicit gesture now, so a refresh that finds no local
		// SDK reports the honest empty catalog and leaves the offer to the banner.
		assert.deepStrictEqual({
			ensureConnectionCalls,
			models: agent.models.get(),
			downloads: sdkDownloader.progressInterests,
		}, {
			ensureConnectionCalls: 0,
			models: [],
			downloads: [],
		});
	});

	test('never requires Copilot regardless of connection state', async () => {
		const copilotRequired = (agent: CodexAgent) => agent.getProtectedResources()[0].required;
		const withoutSdk = createAgent(disposables);
		withoutSdk['_isSdkResolvableWithoutDownload'] = async () => false;
		const withoutConnection = createAgent(disposables);
		const withConnection = createAgent(disposables);
		withConnection['_connection'] = createAppServerConnection() as never;
		await Promise.all([withoutConnection.refreshModels(), withConnection.refreshModels()]);

		// `required: false` is unconditional: a `true` here from any of these
		// combinations puts the whole Agents window behind a GitHub sign-in wall,
		// because `resolveSignedOutWindowGate` forces sign-in only when *every*
		// session type requires GitHub.
		assert.deepStrictEqual({
			noLocalSdk: copilotRequired(withoutSdk),
			noConnection: copilotRequired(withoutConnection),
			connected: copilotRequired(withConnection),
		}, {
			noLocalSdk: false,
			noConnection: false,
			connected: false,
		});
	});

	test('applies authentication received while the connection is starting to the proxy', async () => {
		const agent = createAgent(disposables);
		agent['_queueModelRefresh'] = async () => { };
		agent['_refreshProviderConfiguration'] = async () => { };

		const appliedTokens: string[] = [];
		const ready = {
			client: { dispose() { } },
			proxyHandle: {
				setToken: (token: string) => appliedTokens.push(token),
				dispose() { },
			},
			child: { kill: () => true },
		};
		let resolveStart!: (value: typeof ready) => void;
		agent['_startConnection'] = () => new Promise<typeof ready>(resolve => resolveStart = resolve) as never;

		const connection = agent['_ensureConnection']();
		await agent.authenticate(agent.getProtectedResources()[0].resource, 'token-arriving-during-start');
		resolveStart(ready);
		await connection;

		assert.deepStrictEqual(appliedTokens, ['token-arriving-during-start']);
	});

	test('cancels an app-server that is still starting when shutdown begins', async () => {
		const agent = createAgent(disposables);
		const started = new DeferredPromise<void>();
		const release = new DeferredPromise<void>();
		const cancelled = new DeferredPromise<void>();
		const disposed: string[] = [];
		const ready = {
			client: { dispose: () => disposed.push('client') },
			proxyHandle: { dispose: () => disposed.push('proxy') },
			child: { kill: () => { disposed.push('child'); return true; } },
		};
		agent['_startConnection'] = (async (_generation: number, token?: CancellationToken) => {
			const cancellationListener = token?.onCancellationRequested(() => {
				ready.client.dispose();
				ready.proxyHandle.dispose();
				ready.child.kill();
				void cancelled.complete();
			});
			await started.complete();
			await (token ? Promise.race([release.p, cancelled.p]) : release.p);
			cancellationListener?.dispose();
			if (token?.isCancellationRequested) {
				throw new Error('start cancelled');
			}
			return ready;
		}) as never;

		const connecting = agent['_ensureConnection']();
		await started.p;
		await agent.shutdown();
		const disposedAtShutdown = [...disposed];
		await release.complete();
		await assert.rejects(connecting);

		assert.deepStrictEqual(disposedAtShutdown, ['client', 'proxy', 'child']);
	});

	test('ignores a delayed connection-loss event from a replaced client', () => {
		const agent = createAgent(disposables);
		const disposed: string[] = [];
		const stale = {
			client: { dispose: () => disposed.push('stale-client') },
			proxyHandle: { dispose: () => disposed.push('stale-proxy') },
			child: { kill: () => { disposed.push('stale-child'); return true; } },
		};
		const current = {
			client: { dispose: () => disposed.push('current-client') },
			proxyHandle: { dispose: () => disposed.push('current-proxy') },
			child: { kill: () => { disposed.push('current-child'); return true; } },
		};
		agent['_connectionGeneration'] = 4;
		agent['_connection'] = { kind: 'ready', ...current } as never;

		// Both the generation and client identity protect the replacement: the
		// first models a queued event from the prior generation; the second guards
		// against a callback whose bookkeeping was stale but generation was not.
		agent['_handleConnectionLost'](stale as never, 3);
		agent['_handleConnectionLost'](stale as never, 4);

		assert.deepStrictEqual({
			isCurrentClient: agent['_isCurrentConnection'](current as never),
			disposed,
		}, {
			isCurrentClient: true,
			disposed: [],
		});
	});

	test('does not promote a connection that dies while startup is completing', async () => {
		const agent = createAgent(disposables);
		const disposed: string[] = [];
		agent['_startConnection'] = async generation => {
			// Let `_ensureConnection` publish its `starting` state before simulating
			// an exit in the narrow window before this promise resolves.
			await Promise.resolve();
			const ready = {
				client: { dispose: () => disposed.push('client') },
				proxyHandle: { dispose: () => disposed.push('proxy') },
				child: { kill: () => { disposed.push('child'); return true; } },
				subscriptions: { dispose: () => disposed.push('subscriptions') },
			};
			agent['_handleConnectionLost'](ready as never, generation);
			return ready as never;
		};

		await assert.rejects(agent['_ensureConnection'](), /replaced while starting/);

		assert.strictEqual(agent['_connection'].kind, 'idle');
		assert.deepStrictEqual(disposed, ['subscriptions', 'client', 'proxy', 'child']);
	});

	test('rejects an app-server that exited before persistent listeners were attached', async () => {
		const agent = createAgent(disposables);
		const disposed: string[] = [];
		const registration = () => ({ dispose() { } });
		agent['_startRawConnection'] = async () => ({
			client: {
				onExit: Event.None,
				onTransportError: Event.None,
				onNotification: registration,
				onRequest: registration,
				dispose: () => { disposed.push('client'); },
			},
			proxyHandle: { dispose: () => { disposed.push('proxy'); } },
			child: {
				exitCode: 1,
				signalCode: null,
				kill: () => { disposed.push('child'); return false; },
			},
		}) as never;

		await assert.rejects(agent['_startConnection'](0, CancellationToken.None), /exited before persistent startup completed/);

		assert.deepStrictEqual(disposed, ['client', 'proxy', 'child']);
	});

	test('drops provider configuration returned by a replaced app-server', async () => {
		const ctx = createAgentContext(disposables);
		ctx.agent['_activated'] = true;
		const configReadStarted = new DeferredPromise<void>();
		const releaseConfigRead = new DeferredPromise<void>();
		ctx.agent['_connection'] = {
			kind: 'ready',
			client: {
				request: async (method: string) => {
					assert.strictEqual(method, 'config/read');
					await configReadStarted.complete();
					await releaseConfigRead.p;
					return {
						config: {},
						layers: [{ name: { type: 'user', profile: null }, config: { personality: 'friendly', auto_review: { policy: 'always' } } }],
					};
				},
			},
			proxyHandle: { dispose() { } },
			child: { kill: () => true },
		} as never;

		const refreshing = ctx.agent['_refreshProviderConfiguration']();
		await configReadStarted.p;
		ctx.agent['_connection'] = createAppServerConnection() as never;
		await releaseConfigRead.complete();
		await refreshing;

		assert.deepStrictEqual({
			ready: ctx.agent['_providerConfigurationReady'],
			values: ctx.agent['_providerConfigurationValues'],
		}, {
			ready: false,
			values: {},
		});
	});

	test('drops a thread catalog returned by a replaced app-server', async () => {
		const agent = createAgent(disposables);
		const listStarted = new DeferredPromise<void>();
		const releaseList = new DeferredPromise<void>();
		const staleConnection = {
			kind: 'ready',
			client: {
				request: async (method: string) => {
					assert.strictEqual(method, 'thread/list');
					await listStarted.complete();
					await releaseList.p;
					return { data: [], nextCursor: null };
				},
			},
			proxyHandle: { dispose() { } },
			child: { kill: () => true },
		};
		agent['_connection'] = staleConnection as never;

		const listing = agent['_listCodexChats']('discovery');
		await listStarted.p;
		agent['_connection'] = createAppServerConnection() as never;
		await releaseList.complete();

		assert.strictEqual(await listing, undefined);
	});

	test('clears proxy credentials and models when authentication is removed', async () => {
		const agent = createAgent(disposables);
		const appliedTokens: string[] = [];
		agent['_githubToken'] = 'stale-token';
		agent['_models'].set([{
			provider: 'codex',
			id: toCodexModelSelectionId('openai', 'gpt-5.6-sol'),
			name: 'GPT-5.6-Sol',
			supportsVision: false,
		}], undefined);
		agent['_refreshProviderConfiguration'] = async () => { };
		agent['_connection'] = {
			kind: 'ready',
			client: {
				request: async (method: string) => {
					throw new Error(`Unexpected request: ${method}`);
				},
			},
			proxyHandle: {
				setToken: (token: string) => appliedTokens.push(token),
				dispose() { },
			},
			child: { kill: () => true },
		} as never;

		await agent.authenticate(agent.getProtectedResources()[0].resource, '');
		await agent.refreshModels();

		assert.deepStrictEqual({
			githubToken: agent['_githubToken'],
			appliedTokens,
			models: agent.models.get(),
		}, {
			githubToken: undefined,
			appliedTokens: [''],
			models: [],
		});
	});

	test('advertises multiple working directories by default', () => {
		const agent = createAgent(disposables);
		assert.deepStrictEqual(agent.getDescriptor().capabilities?.multipleWorkingDirectories, { immutablePrimary: true });
	});
});

suite('CodexAgent — agent SDK setup channel', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	/** What the workbench would read off root state right now. */
	function readSetup(ctx: ITestAgentContext) {
		return readAgentSdkSetupInfos(ctx.stateManager.rootState).find(setup => setup.agent === 'codex');
	}

	/** Addresses a download request at an agent the way `IAgentSdkSetupService` does. */
	function dispatchDownload(ctx: ITestAgentContext, agent = 'codex', request = 'req-1'): void {
		ctx.configurationService.updateRootConfig({ [AGENT_SDK_SETUP_DOWNLOAD_REQUEST_KEY]: { agent, request } });
	}

	/** Addresses a reload request the same way, as the banner's link does. */
	function dispatchReload(ctx: ITestAgentContext, agent = 'codex', request = 'req-1'): void {
		ctx.configurationService.updateRootConfig({ [AGENT_SDK_SETUP_RELOAD_REQUEST_KEY]: { agent, request } });
	}

	/** Resolves once the constructor's queued SDK setup status has been published. */
	async function whenSetupPublished(ctx: ITestAgentContext): Promise<void> {
		if (!readSetup(ctx)) {
			await Event.toPromise(Event.filter(ctx.stateManager.onDidEmitEnvelope, () => readSetup(ctx) !== undefined));
		}
	}

	/**
	 * Resolves on the next SDK setup status the agent publishes with `download`
	 * set to `status`. Subscribe before the request whose outcome it awaits.
	 */
	function nextPublishedDownload(ctx: ITestAgentContext, status: AgentSdkDownloadStatus): Promise<unknown> {
		return Event.toPromise(Event.filter(ctx.stateManager.onDidEmitEnvelope, ({ action }) =>
			action.type === ActionType.RootConfigChanged && Object.hasOwn(action.config, agentSdkSetupStatusKey('codex')) && readSetup(ctx)?.download === status));
	}

	/**
	 * A build that knows where to fetch the SDK from but has not yet — the state
	 * the banner's offer exists for. Both flags are set explicitly because
	 * `isAvailable` false would fall through to `resolveCodexDevSdkRoot()`.
	 */
	function createNotDownloaded(): RecordingAgentSdkDownloader {
		const sdkDownloader = new RecordingAgentSdkDownloader();
		sdkDownloader.resolvableWithoutDownload = false;
		return sdkDownloader;
	}

	test('an SDK already on disk publishes `ready` and nothing else', async () => {
		const ctx = createAgentContext(disposables);
		await whenSetupPublished(ctx);

		// The channel carries download state only: the workbench derives any
		// account affordance from the model list already flowing over AHP.
		assert.deepStrictEqual(readSetup(ctx), {
			agent: 'codex',
			download: 'ready',
			setupDocsUrl: undefined,
		});
	});

	test('a cold cache publishes `notDownloaded`, which is what turns the banner into an offer', async () => {
		const ctx = createAgentContext(disposables, createNotDownloaded());
		await whenSetupPublished(ctx);

		assert.strictEqual(readSetup(ctx)?.download, 'notDownloaded');
	});

	test('observing a fresh chat does not download the SDK', () => runWithFakedTimers({}, async () => {
		const store = disposables.add(new DisposableStore());
		const sdkDownloader = createNotDownloaded();
		let downloads = 0;
		sdkDownloader.loadSdkRootResult = async () => {
			downloads++;
			throw new Error('Unexpected SDK download');
		};
		const { agent } = createAgentContext(store, sdkDownloader);
		try {
			await agent.authenticate(agent.getProtectedResources()[0].resource, 'token');
			const session = AgentSession.uri('codex', 'fresh-chat');
			const chat = URI.parse(buildDefaultChatUri(session));
			await agent.chats.createChat(chat, { resource: session, sessionSettings: undefined, launchWorkingDirectories: undefined, workspaceless: false, owner: fixedChatOwnerRef(session) }, {
				workingDirectories: [URI.file('/workspace')],
				deferBacking: true,
			});
			store.add(agent.watchChatHistory(chat));
			await timeout(6000);

			assert.strictEqual(downloads, 0);
		} finally {
			store.dispose();
		}
	}));

	test('an explicit download fetches the SDK, holds progress interest for the fetch, and ends at `ready`', async () => {
		const sdkDownloader = createNotDownloaded();
		const downloadStarted = new DeferredPromise<void>();
		let releaseDownload = () => { };
		const downloaded = new Promise<void>(resolve => {
			// Releasing the gate is the moment the SDK lands on disk.
			releaseDownload = () => { sdkDownloader.resolvableWithoutDownload = true; resolve(); };
		});
		sdkDownloader.loadSdkRootResult = async () => { downloadStarted.complete(); await downloaded; return '/tmp/codex-sdk'; };
		const ctx = createAgentContext(disposables, sdkDownloader);
		// The refresh the download chains must not spawn a real app server.
		ctx.agent['_ensureConnection'] = async () => { throw new Error('offline'); };
		await whenSetupPublished(ctx);

		dispatchDownload(ctx);
		// The progress interest is taken before the fetch starts.
		await downloadStarted.p;
		const inFlight = {
			download: readSetup(ctx)?.download,
			interests: [...sdkDownloader.progressInterests],
			held: sdkDownloader.heldProgressInterests,
		};

		const ready = nextPublishedDownload(ctx, 'ready');
		releaseDownload();
		await ready;

		assert.deepStrictEqual({ inFlight, after: readSetup(ctx)?.download, held: sdkDownloader.heldProgressInterests }, {
			inFlight: { download: 'downloading', interests: ['codex'], held: 1 },
			after: 'ready',
			held: 0,
		});
	});

	test('a download that lands publishes ready without starting a persistent catalog connection', async () => {
		const sdkDownloader = createNotDownloaded();
		sdkDownloader.loadSdkRootResult = async () => { sdkDownloader.resolvableWithoutDownload = true; return '/tmp/codex-sdk'; };
		const ctx = createAgentContext(disposables, sdkDownloader);
		let connectionRequests = 0;
		ctx.agent['_ensureConnection'] = async () => {
			connectionRequests++;
			throw new Error('persistent connection should remain stopped');
		};
		await whenSetupPublished(ctx);

		const ready = nextPublishedDownload(ctx, 'ready');
		dispatchDownload(ctx);
		await ready;

		assert.deepStrictEqual({ download: readSetup(ctx)?.download, models: ctx.agent.models.get().length, connectionRequests }, {
			download: 'ready',
			models: 0,
			connectionRequests: 0,
		});
	});

	test('the request key is cleared as it is consumed, so an identical later press still lands', async () => {
		const sdkDownloader = createNotDownloaded();
		let downloads = 0;
		sdkDownloader.loadSdkRootResult = async () => { downloads++; return '/tmp/codex-sdk'; };
		const ctx = createAgentContext(disposables, sdkDownloader);
		ctx.agent['_ensureConnection'] = async () => { throw new Error('offline'); };
		await whenSetupPublished(ctx);

		const firstDownload = nextPublishedDownload(ctx, 'ready');
		dispatchDownload(ctx, 'codex', 'press-1');
		await firstDownload;
		const consumed = ctx.configurationService.getRootConfigValues()[AGENT_SDK_SETUP_DOWNLOAD_REQUEST_KEY];

		const secondDownload = nextPublishedDownload(ctx, 'ready');
		dispatchDownload(ctx, 'codex', 'press-2');
		await secondDownload;

		assert.deepStrictEqual({ consumed, downloads }, { consumed: undefined, downloads: 2 });
	});

	test('a request addressed to another agent is ignored', async () => {
		const sdkDownloader = createNotDownloaded();
		const ctx = createAgentContext(disposables, sdkDownloader);
		await whenSetupPublished(ctx);

		// A request is claimed, and its key cleared, synchronously as the root config changes.
		dispatchDownload(ctx, 'claude');

		assert.deepStrictEqual({
			downloads: sdkDownloader.progressInterests,
			// Left in place for the agent it names, rather than consumed by this one.
			key: ctx.configurationService.getRootConfigValues()[AGENT_SDK_SETUP_DOWNLOAD_REQUEST_KEY],
		}, {
			downloads: [],
			key: { agent: 'claude', request: 'req-1' },
		});
	});

	test('a failed download releases the progress interest and stops claiming to be downloading', async () => {
		const sdkDownloader = createNotDownloaded();
		sdkDownloader.loadSdkRootResult = async () => { throw new Error('CDN unreachable'); };
		const ctx = createAgentContext(disposables, sdkDownloader);
		await whenSetupPublished(ctx);

		const failed = nextPublishedDownload(ctx, 'notDownloaded');
		dispatchDownload(ctx);
		await failed;

		assert.deepStrictEqual({
			download: readSetup(ctx)?.download,
			held: sdkDownloader.heldProgressInterests,
		}, {
			download: 'notDownloaded',
			held: 0,
		});
	});

	test('a reload is claimed here too, since the request handling is the shared channel and not per-agent code', async () => {
		const ctx = createAgentContext(disposables);
		ctx.agent['_ensureConnection'] = async () => { throw new Error('offline'); };
		await whenSetupPublished(ctx);

		// The reload ends by re-reading the models, which replaces the model list.
		const modelsReread = Event.toPromise(Event.fromObservableLight(ctx.agent.models));
		dispatchReload(ctx);
		await modelsReread;

		assert.deepStrictEqual({
			key: ctx.configurationService.getRootConfigValues()[AGENT_SDK_SETUP_RELOAD_REQUEST_KEY],
			// Reload only re-reads what is already there; nothing is ever fetched.
			interests: ctx.sdkDownloader.progressInterests,
		}, {
			key: undefined,
			interests: [],
		});
	});
});
