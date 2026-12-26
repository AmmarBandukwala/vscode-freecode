/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IPolicyData, type IDefaultAccount } from '../../../../../../base/common/defaultAccount.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { constObservable } from '../../../../../../base/common/observable.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAgentHostEnablementService } from '../../../../../../platform/agentHost/common/agentHostEnablementService.js';
import { IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
import { AgentHostDefaultUrlAllowRulesConfigKey, AgentHostTerminalIgnoreDefaultAutoApproveRulesConfigKey, TERMINAL_AUTO_APPROVE_SETTING_ID, TERMINAL_IGNORE_DEFAULT_AUTO_APPROVE_RULES_SETTING_ID, URL_AUTO_APPROVE_SETTING_ID } from '../../../../../../platform/agentHost/common/agentHostSchema.js';
import { SessionConfigKey } from '../../../../../../platform/agentHost/common/sessionConfigKeys.js';
import { AgentHostShellToolInitScriptEnabledSettingId, CopilotCliConfigKey } from '../../../../../../platform/agentHost/common/copilotCliConfig.js';
import { IAgentSubscription } from '../../../../../../platform/agentHost/common/state/agentSubscription.js';
import type { ClientAnnotationsAction, INotification, IRootConfigChangedAction, SessionAction, TerminalAction } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import type { ConfigPropertySchema, RootState } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { ConfigurationTarget, IConfigurationService, IConfigurationValue } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ContextKeyService } from '../../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../../platform/contextkey/common/contextkey.js';
import { IDefaultAccountService } from '../../../../../../platform/defaultAccount/common/defaultAccount.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { LocalModelEnabledSettingId, LocalModelLlamaServerPathSettingId } from '../../../../../../platform/agentHost/common/localModel.js';
import { AgentHostCopilotCliSettingsContribution } from '../../../browser/agentSessions/agentHost/agentHostCopilotCliSettingsContribution.js';
import { ChatContextKeys } from '../../../common/actions/chatContextKeys.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';

class MockAgentHostService extends mock<IAgentHostService>() {
	declare readonly _serviceBrand: undefined;

	private readonly _onAgentHostStart = new Emitter<void>();
	override readonly onAgentHostStart = this._onAgentHostStart.event;
	override readonly onAgentHostExit = Event.None;
	override readonly onDidAction = Event.None;
	override readonly onDidNotification: Event<INotification> = Event.None;

	public dispatchedActions: { channel: string; action: SessionAction | TerminalAction | ClientAnnotationsAction | IRootConfigChangedAction }[] = [];

	override dispatch(channel: string, action: SessionAction | TerminalAction | ClientAnnotationsAction | IRootConfigChangedAction): void {
		this.dispatchedActions.push({ channel, action });
	}

	private _rootStateValue: RootState | undefined = undefined;
	private readonly _rootStateOnDidChange = new Emitter<RootState>();
	override readonly rootState: IAgentSubscription<RootState> = (() => {
		const self = this;
		return {
			get value() { return self._rootStateValue; },
			get verifiedValue() { return self._rootStateValue; },
			onDidChange: this._rootStateOnDidChange.event,
			onWillApplyAction: Event.None,
			onDidApplyAction: Event.None,
		};
	})();

	fireAgentHostStart(): void {
		this._onAgentHostStart.fire();
	}

	setRootState(state: RootState): void {
		this._rootStateValue = state;
		this._rootStateOnDidChange.fire(state);
	}

	dispose(): void {
		this._onAgentHostStart.dispose();
		this._rootStateOnDidChange.dispose();
	}
}

class MockDefaultAccountService extends mock<IDefaultAccountService>() {
	private readonly _onDidChangePolicyData = new Emitter<IPolicyData | null>();
	override readonly onDidChangePolicyData = this._onDidChangePolicyData.event;
	private readonly _onDidChangeDefaultAccount = new Emitter<IDefaultAccount | null>();
	override readonly onDidChangeDefaultAccount = this._onDidChangeDefaultAccount.event;
	override currentDefaultAccount: IDefaultAccount | null = null;

	constructor(override policyData: IPolicyData | null) {
		super();
	}

	setPreviewFeaturesEnabled(enabled: boolean): void {
		this.policyData = { chat_preview_features_enabled: enabled };
		this._onDidChangePolicyData.fire(this.policyData);
	}

	setDefaultAccount(account: IDefaultAccount | null): void {
		this.currentDefaultAccount = account;
		this._onDidChangeDefaultAccount.fire(account);
	}

	dispose(): void {
		this._onDidChangePolicyData.dispose();
		this._onDidChangeDefaultAccount.dispose();
	}
}

function makeRootStateWithSchema(properties: Record<string, ConfigPropertySchema>, values: Record<string, unknown> = {}): RootState {
	return {
		agents: [],
		config: {
			schema: { type: 'object', properties },
			values,
		},
	};
}

/** The full schema an up-to-date host advertises for the forwarded keys. */
const fullSchema: Record<string, ConfigPropertySchema> = {
	[CopilotCliConfigKey.EnableShellInitScript]: { type: 'boolean', title: 'Shell Init Script' },
	[CopilotCliConfigKey.LocalModelEnabled]: { type: 'boolean', title: 'On-Device Models' },
	[CopilotCliConfigKey.LocalModelUseInAuto]: { type: 'boolean', title: 'Use On-Device Model in Auto' },
	[CopilotCliConfigKey.LocalModelLlamaServerPath]: { type: 'string', title: 'llama-server Path' },
	[CopilotCliConfigKey.LocalModelAccountGate]: { type: 'boolean', title: 'On-Device Models Allowed for Account' },
};

/** Two microtask hops: one for the await on computeValue, one for the dispatch. */
async function flush(): Promise<void> {
	await Promise.resolve();
	await Promise.resolve();
}

function setup(disposables: DisposableStore, settings: Record<string, unknown>, policyData: IPolicyData | null = null, configurationService = new TestConfigurationService(settings), remoteAuthority?: string) {
	const instantiationService = disposables.add(new TestInstantiationService());
	const agentHostService = new MockAgentHostService();
	const defaultAccountService = new MockDefaultAccountService(policyData);
	disposables.add({ dispose: () => agentHostService.dispose() });
	disposables.add({ dispose: () => defaultAccountService.dispose() });
	disposables.add(configurationService.onDidChangeConfigurationEmitter);
	const contextKeyService = disposables.add(new ContextKeyService(configurationService));
	instantiationService.stub(IAgentHostService, agentHostService);
	instantiationService.stub(IConfigurationService, configurationService);
	instantiationService.stub(IAgentHostEnablementService, { _serviceBrand: undefined, enabled: constObservable(true), managedSandboxEnforced: constObservable(false) });
	instantiationService.stub(IDefaultAccountService, defaultAccountService);
	instantiationService.stub(IContextKeyService, contextKeyService);
	instantiationService.stub(IWorkbenchEnvironmentService, { remoteAuthority });
	disposables.add(instantiationService.createInstance(AgentHostCopilotCliSettingsContribution));
	return { agentHostService, defaultAccountService, configurationService, contextKeyService };
}

suite('AgentHostCopilotCliSettingsContribution', () => {

	const disposables = new DisposableStore();

	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	test('replaces host WebFetch and Shell allow and ask rules while preserving other rules and deny', async () => {
		const results = [];
		for (const approvals of [{ 'https://new.test': true, 'https://ask.test': false }, {}]) {
			const { agentHostService } = setup(disposables, { [URL_AUTO_APPROVE_SETTING_ID]: approvals });
			agentHostService.setRootState(makeRootStateWithSchema({
				[SessionConfigKey.Permissions]: { type: 'object', title: 'Permissions' },
			}, {
				[SessionConfigKey.Permissions]: {
					allow: ['Shell(npm *)', 'WebFetch', 'WebFetch(*)', 'WebFetch(old.test)', 'WebFetch(https://old.test/docs/*)', 'WebFetch(unsupported)', 'Edit(./docs/**)'],
					ask: ['Shell(rm *)', 'WebFetch(old-ask.test)', 'Read'],
					deny: ['WebFetch(blocked.test)', 'Shell(rm *)'],
				},
			}));
			await flush();
			results.push(agentHostService.dispatchedActions.map(({ action }) => (action as IRootConfigChangedAction).config));
		}
		assert.deepStrictEqual(results, [
			[{ [SessionConfigKey.Permissions]: { allow: ['Edit(./docs/**)', 'WebFetch(new.test)'], ask: ['Read', 'WebFetch(ask.test)'], deny: ['WebFetch(blocked.test)', 'Shell(rm *)'] } }],
			[{ [SessionConfigKey.Permissions]: { allow: ['Edit(./docs/**)'], ask: ['Read'], deny: ['WebFetch(blocked.test)', 'Shell(rm *)'] } }],
		]);
	});

	test('waits for root state and the permissions schema to hydrate before syncing URL approvals', async () => {
		const { agentHostService } = setup(disposables, { [URL_AUTO_APPROVE_SETTING_ID]: { 'https://example.com': true } });
		agentHostService.fireAgentHostStart();
		await flush();
		const unhydrated = [...agentHostService.dispatchedActions];
		agentHostService.setRootState({ agents: [] });
		await flush();
		const withoutConfig = [...agentHostService.dispatchedActions];
		agentHostService.setRootState(makeRootStateWithSchema({}));
		await flush();
		const withoutSchema = [...agentHostService.dispatchedActions];
		agentHostService.setRootState(makeRootStateWithSchema({
			[SessionConfigKey.Permissions]: { type: 'object', title: 'Permissions' },
		}));
		await flush();
		assert.deepStrictEqual({ unhydrated, withoutConfig, withoutSchema, hydrated: agentHostService.dispatchedActions.map(({ action }) => (action as IRootConfigChangedAction).config) }, {
			unhydrated: [], withoutConfig: [], withoutSchema: [],
			hydrated: [{ [SessionConfigKey.Permissions]: { allow: ['WebFetch(example.com)'], ask: [], deny: [] } }],
		});
	});

	test('does not dispatch structurally equal URL permissions', async () => {
		const { agentHostService } = setup(disposables, { [URL_AUTO_APPROVE_SETTING_ID]: { 'https://example.com': true } });
		agentHostService.setRootState(makeRootStateWithSchema({
			[SessionConfigKey.Permissions]: { type: 'object', title: 'Permissions' },
		}, {
			[SessionConfigKey.Permissions]: { allow: ['Read', 'WebFetch(example.com)'], ask: [], deny: ['WebFetch(blocked.test)'] },
		}));
		await flush();
		agentHostService.fireAgentHostStart();
		await flush();
		assert.deepStrictEqual(agentHostService.dispatchedActions, []);
	});

	test('syncs URL approvals on user setting changes and restart, but not on host root value changes', async () => {
		const { agentHostService, configurationService } = setup(disposables, { [URL_AUTO_APPROVE_SETTING_ID]: { 'https://initial.test': true } });
		const schema = { [SessionConfigKey.Permissions]: { type: 'object' as const, title: 'Permissions' } };
		agentHostService.setRootState(makeRootStateWithSchema(schema, {
			[SessionConfigKey.Permissions]: { allow: ['WebFetch(initial.test)'], ask: [], deny: [] },
		}));
		await flush();
		const dispatched = () => agentHostService.dispatchedActions.splice(0).map(({ action }) => (action as IRootConfigChangedAction).config);
		await configurationService.setUserConfiguration(URL_AUTO_APPROVE_SETTING_ID, { 'https://updated.test/docs/*': true });
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([URL_AUTO_APPROVE_SETTING_ID]),
			change: { keys: [URL_AUTO_APPROVE_SETTING_ID], overrides: [] },
			affectsConfiguration: key => key === URL_AUTO_APPROVE_SETTING_ID,
		});
		await flush();
		const afterSettingChange = dispatched();
		agentHostService.setRootState(makeRootStateWithSchema(schema, {
			[SessionConfigKey.Permissions]: { allow: ['Shell(git *)', 'WebFetch(host-grant.test)'], deny: ['WebFetch(blocked.test)'] },
		}));
		await flush();
		const afterRootChange = dispatched();
		agentHostService.fireAgentHostStart();
		await flush();
		assert.deepStrictEqual({ afterSettingChange, afterRootChange, restarted: dispatched() }, {
			afterSettingChange: [{ [SessionConfigKey.Permissions]: { allow: ['WebFetch(updated.test/docs/*)'], ask: [], deny: [] } }],
			afterRootChange: [],
			restarted: [{ [SessionConfigKey.Permissions]: { allow: ['WebFetch(updated.test/docs/*)'], ask: [], deny: ['WebFetch(blocked.test)'] } }],
		});
	});

	test('syncs global URL approvals without leaking workspace approvals', async () => {
		const globalApprovals = { 'https://global.test': true };
		const configurationService = new class extends TestConfigurationService {
			override inspect<T>(key: string): IConfigurationValue<T> {
				const inspected = super.inspect<T>(key);
				return key === URL_AUTO_APPROVE_SETTING_ID ? { ...inspected, userValue: globalApprovals as T, workspaceValue: inspected.value } : inspected;
			}
		}({ [URL_AUTO_APPROVE_SETTING_ID]: { 'https://workspace.test': true } });
		const { agentHostService } = setup(disposables, {}, null, configurationService);
		agentHostService.setRootState(makeRootStateWithSchema({
			[SessionConfigKey.Permissions]: { type: 'object', title: 'Permissions' },
		}));
		await flush();
		assert.deepStrictEqual(agentHostService.dispatchedActions.map(({ action }) => (action as IRootConfigChangedAction).config), [
			{ [SessionConfigKey.Permissions]: { allow: ['WebFetch(global.test)'], ask: [], deny: [] } },
		]);
	});

	test('names the URL allow rules that come from registered defaults rather than the user', async () => {
		const results = [];
		const configured = { 'https://user.test': true };
		// The last case changes the setting while the push is in flight: both values must come from the same reading.
		for (const [initial, duringPush] of [[undefined, undefined], [configured, configured], [undefined, configured]]) {
			let userValue = initial;
			const configurationService = new class extends TestConfigurationService {
				override inspect<T>(key: string): IConfigurationValue<T> {
					const inspected = super.inspect<T>(key);
					return key === URL_AUTO_APPROVE_SETTING_ID ? { ...inspected, defaultValue: { 'https://default.test': true } as T, userValue: userValue as T | undefined } : inspected;
				}
			}();
			const { agentHostService } = setup(disposables, {}, null, configurationService);
			agentHostService.setRootState(makeRootStateWithSchema({
				[AgentHostDefaultUrlAllowRulesConfigKey]: { type: 'array', title: 'Default URL Allow Rules' },
				[SessionConfigKey.Permissions]: { type: 'object', title: 'Permissions' },
			}));
			userValue = duringPush;
			await flush();
			results.push(agentHostService.dispatchedActions.map(({ action }) => (action as IRootConfigChangedAction).config));
		}
		const fromDefaults = [{ [SessionConfigKey.Permissions]: { allow: ['WebFetch(default.test)'], ask: [], deny: [] }, [AgentHostDefaultUrlAllowRulesConfigKey]: ['WebFetch(default.test)'] }];
		assert.deepStrictEqual(results, [
			fromDefaults,
			[{ [SessionConfigKey.Permissions]: { allow: ['WebFetch(user.test)'], ask: [], deny: [] }, [AgentHostDefaultUrlAllowRulesConfigKey]: [] }],
			fromDefaults,
		]);
	});

	test('syncs only configured global terminal rules, excluding defaults and workspace rules', async () => {
		const results = [];
		for (const globalRules of [undefined, { git: true, rm: false, echo: null, '/^npm test$/': { approve: true, matchCommandLine: true } }]) {
			const configurationService = new class extends TestConfigurationService {
				override inspect<T>(key: string): IConfigurationValue<T> {
					const inspected = super.inspect<T>(key);
					return key === TERMINAL_AUTO_APPROVE_SETTING_ID ? {
						...inspected,
						defaultValue: { defaultOnly: true } as T,
						userValue: globalRules as T | undefined,
						workspaceValue: inspected.value,
					} : inspected;
				}
			}({ [TERMINAL_AUTO_APPROVE_SETTING_ID]: { workspaceOnly: true } });
			const { agentHostService } = setup(disposables, {}, null, configurationService);
			agentHostService.setRootState(makeRootStateWithSchema({
				[SessionConfigKey.Permissions]: { type: 'object', title: 'Permissions' },
			}, {
				[SessionConfigKey.Permissions]: {
					allow: ['Read', 'Shell(old *)'],
					ask: ['Shell(old-ask *)', 'Edit'],
					deny: ['Shell(blocked *)'],
				},
			}));
			await flush();
			results.push(agentHostService.dispatchedActions.map(({ action }) => (action as IRootConfigChangedAction).config));
		}
		assert.deepStrictEqual(results, [
			[{ [SessionConfigKey.Permissions]: { allow: ['Read'], ask: ['Edit'], deny: ['Shell(blocked *)'] } }],
			[{
				[SessionConfigKey.Permissions]: {
					allow: ['Read', 'Shell(commandLine:/^npm test$/)', 'Shell(git *)'],
					ask: ['Edit', 'Shell(/^echo\\b/)', 'Shell(/^rm\\b/)'],
					deny: ['Shell(blocked *)'],
				}
			}],
		]);
	});

	test('syncs terminal permissions and ignored defaults on user setting changes and restart', async () => {
		const configurationService = new class extends TestConfigurationService {
			override inspect<T>(key: string): IConfigurationValue<T> {
				const inspected = super.inspect<T>(key);
				return key === TERMINAL_IGNORE_DEFAULT_AUTO_APPROVE_RULES_SETTING_ID
					? { ...inspected, workspaceValue: true as T }
					: inspected;
			}
		}({ [TERMINAL_AUTO_APPROVE_SETTING_ID]: { git: true }, [TERMINAL_IGNORE_DEFAULT_AUTO_APPROVE_RULES_SETTING_ID]: false });
		const { agentHostService } = setup(disposables, {}, null, configurationService);
		const schema = {
			[SessionConfigKey.Permissions]: { type: 'object' as const, title: 'Permissions' },
			[AgentHostTerminalIgnoreDefaultAutoApproveRulesConfigKey]: { type: 'boolean' as const, title: 'Ignore Default Terminal Rules' },
		};
		agentHostService.setRootState(makeRootStateWithSchema(schema));
		await flush();
		const initial = agentHostService.dispatchedActions.map(({ action }) => (action as IRootConfigChangedAction).config);
		agentHostService.dispatchedActions.length = 0;
		await configurationService.setUserConfiguration(TERMINAL_AUTO_APPROVE_SETTING_ID, { python: true });
		await configurationService.setUserConfiguration(TERMINAL_IGNORE_DEFAULT_AUTO_APPROVE_RULES_SETTING_ID, true);
		configurationService.onDidChangeConfigurationEmitter.fire({
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([TERMINAL_AUTO_APPROVE_SETTING_ID, TERMINAL_IGNORE_DEFAULT_AUTO_APPROVE_RULES_SETTING_ID]),
			change: { keys: [TERMINAL_AUTO_APPROVE_SETTING_ID, TERMINAL_IGNORE_DEFAULT_AUTO_APPROVE_RULES_SETTING_ID], overrides: [] },
			affectsConfiguration: key => key === TERMINAL_AUTO_APPROVE_SETTING_ID || key === TERMINAL_IGNORE_DEFAULT_AUTO_APPROVE_RULES_SETTING_ID,
		});
		await flush();
		const afterSettingsChange = agentHostService.dispatchedActions.splice(0).map(({ action }) => (action as IRootConfigChangedAction).config);
		agentHostService.fireAgentHostStart();
		await flush();
		assert.deepStrictEqual({ initial, afterSettingsChange, restarted: agentHostService.dispatchedActions.map(({ action }) => (action as IRootConfigChangedAction).config) }, {
			initial: [
				{ [SessionConfigKey.Permissions]: { allow: ['Shell(git *)'], ask: [], deny: [] } },
				{ [AgentHostTerminalIgnoreDefaultAutoApproveRulesConfigKey]: false },
			],
			afterSettingsChange: [
				{ [SessionConfigKey.Permissions]: { allow: ['Shell(python *)'], ask: [], deny: [] } },
				{ [AgentHostTerminalIgnoreDefaultAutoApproveRulesConfigKey]: true },
			],
			restarted: [
				{ [SessionConfigKey.Permissions]: { allow: ['Shell(python *)'], ask: [], deny: [] } },
				{ [AgentHostTerminalIgnoreDefaultAutoApproveRulesConfigKey]: true },
			],
		});
	});

	test('does not mirror permissions or terminal default opt-outs in remote windows', async () => {
		const results = [];
		for (const remoteAuthority of ['ssh-remote+host', 'dev-container+container']) {
			const { agentHostService, configurationService } = setup(disposables, {
				[URL_AUTO_APPROVE_SETTING_ID]: { 'https://client.test': true },
				[TERMINAL_AUTO_APPROVE_SETTING_ID]: { echo: true },
				[TERMINAL_IGNORE_DEFAULT_AUTO_APPROVE_RULES_SETTING_ID]: false,
				[AgentHostShellToolInitScriptEnabledSettingId]: true,
			}, null, undefined, remoteAuthority);
			agentHostService.setRootState(makeRootStateWithSchema({
				[SessionConfigKey.Permissions]: { type: 'object', title: 'Permissions' },
				[AgentHostTerminalIgnoreDefaultAutoApproveRulesConfigKey]: { type: 'boolean', title: 'Ignore Default Terminal Rules' },
				[CopilotCliConfigKey.EnableShellInitScript]: fullSchema[CopilotCliConfigKey.EnableShellInitScript],
			}, {
				[SessionConfigKey.Permissions]: { allow: ['Shell(remote *)', 'WebFetch(remote.test)'], ask: ['Shell(echo *)'] },
				[AgentHostTerminalIgnoreDefaultAutoApproveRulesConfigKey]: true,
			}));
			await flush();
			const initial = agentHostService.dispatchedActions.splice(0).map(({ action }) => (action as IRootConfigChangedAction).config);
			const settingIds = [URL_AUTO_APPROVE_SETTING_ID, TERMINAL_AUTO_APPROVE_SETTING_ID, TERMINAL_IGNORE_DEFAULT_AUTO_APPROVE_RULES_SETTING_ID];
			configurationService.onDidChangeConfigurationEmitter.fire({
				source: ConfigurationTarget.USER,
				affectedKeys: new Set(settingIds),
				change: { keys: settingIds, overrides: [] },
				affectsConfiguration: key => settingIds.includes(key),
			});
			await flush();
			const afterSettingsChange = agentHostService.dispatchedActions.splice(0);
			agentHostService.fireAgentHostStart();
			await flush();
			results.push({ initial, afterSettingsChange, restarted: agentHostService.dispatchedActions.map(({ action }) => (action as IRootConfigChangedAction).config) });
		}
		assert.deepStrictEqual(results, ['ssh-remote+host', 'dev-container+container'].map(() => ({
			initial: [{ [CopilotCliConfigKey.EnableShellInitScript]: true }],
			afterSettingsChange: [],
			restarted: [{ [CopilotCliConfigKey.EnableShellInitScript]: true }],
		})));
	});

	test('forwards the shell init and on-device model settings once the schema advertises them', async () => {
		const { agentHostService } = setup(disposables, {
			[AgentHostShellToolInitScriptEnabledSettingId]: true,
			[LocalModelEnabledSettingId]: true,
			[LocalModelLlamaServerPathSettingId]: ' /opt/llama/llama-server ',
		});
		agentHostService.setRootState(makeRootStateWithSchema(fullSchema));
		await flush();

		// The shared forwarder dispatches one RootConfigChanged per key; merge them
		// and assert the full forwarded set (order-independent).
		assert.strictEqual(agentHostService.dispatchedActions.length, 5);
		const merged = Object.assign({}, ...agentHostService.dispatchedActions.map(a => (a.action as IRootConfigChangedAction).config));
		assert.deepStrictEqual(merged, {
			[CopilotCliConfigKey.EnableShellInitScript]: true,
			[CopilotCliConfigKey.LocalModelEnabled]: true,
			[CopilotCliConfigKey.LocalModelUseInAuto]: false,
			[CopilotCliConfigKey.LocalModelLlamaServerPath]: '/opt/llama/llama-server',
			[CopilotCliConfigKey.LocalModelAccountGate]: false,
		});
	});

	test('forwards only the keys an older host advertises', async () => {
		const { agentHostService } = setup(disposables, {
			[AgentHostShellToolInitScriptEnabledSettingId]: true,
		});
		agentHostService.setRootState(makeRootStateWithSchema({
			[CopilotCliConfigKey.LocalModelEnabled]: fullSchema[CopilotCliConfigKey.LocalModelEnabled],
		}));
		await flush();

		assert.strictEqual(agentHostService.dispatchedActions.length, 1);
		assert.deepStrictEqual((agentHostService.dispatchedActions[0].action as IRootConfigChangedAction).config, {
			[CopilotCliConfigKey.LocalModelEnabled]: false,
		});
	});

	test('forwards the on-device model settings and recomputes the account gate', async () => {
		const localModelSchema: Record<string, ConfigPropertySchema> = {
			[CopilotCliConfigKey.LocalModelEnabled]: { type: 'boolean', title: 'On-Device Models' },
			[CopilotCliConfigKey.LocalModelUseInAuto]: { type: 'boolean', title: 'Use On-Device Model in Auto' },
			[CopilotCliConfigKey.LocalModelLlamaServerPath]: { type: 'string', title: 'llama-server Path' },
			[CopilotCliConfigKey.LocalModelAccountGate]: { type: 'boolean', title: 'On-Device Models Allowed for Account' },
		};
		const mergedConfig = (service: MockAgentHostService) => Object.assign({}, ...service.dispatchedActions.map(a => (a.action as IRootConfigChangedAction).config));
		const { agentHostService, defaultAccountService, contextKeyService } = setup(disposables, {
			// Use in Auto is not set: it is forwarded as off.
			[LocalModelEnabledSettingId]: true,
			[LocalModelLlamaServerPathSettingId]: '  /opt/llama/llama-server ',
		});
		agentHostService.setRootState(makeRootStateWithSchema(localModelSchema));
		await flush();
		const signedOut = mergedConfig(agentHostService);

		agentHostService.dispatchedActions.length = 0;
		defaultAccountService.setDefaultAccount({ authenticationProvider: { id: 'github', name: 'GitHub', enterprise: false }, accountName: 'octocat', sessionId: 's1', enterprise: false });
		ChatContextKeys.enabled.bindTo(contextKeyService).set(true);
		await flush();
		const signedIn = mergedConfig(agentHostService);

		agentHostService.dispatchedActions.length = 0;
		defaultAccountService.setPreviewFeaturesEnabled(false);
		await flush();

		assert.deepStrictEqual({ signedOut, signedIn, previewDisabled: mergedConfig(agentHostService) }, {
			signedOut: {
				[CopilotCliConfigKey.LocalModelEnabled]: true,
				[CopilotCliConfigKey.LocalModelUseInAuto]: false,
				[CopilotCliConfigKey.LocalModelLlamaServerPath]: '/opt/llama/llama-server',
				[CopilotCliConfigKey.LocalModelAccountGate]: false,
			},
			signedIn: {
				[CopilotCliConfigKey.LocalModelAccountGate]: true,
			},
			previewDisabled: {
				[CopilotCliConfigKey.LocalModelAccountGate]: false,
			},
		});
	});

	test('does not dispatch to a host whose schema does not advertise any key', async () => {
		const { agentHostService } = setup(disposables, {
			[AgentHostShellToolInitScriptEnabledSettingId]: true,
		});
		agentHostService.setRootState(makeRootStateWithSchema({}));
		await flush();

		assert.deepStrictEqual(agentHostService.dispatchedActions as readonly unknown[], []);
	});

	test('does not forward the removed tgrep setting to a legacy host', async () => {
		const { agentHostService } = setup(disposables, {
			'chat.copilot.tgrep.enabled': false,
		});
		agentHostService.setRootState(makeRootStateWithSchema({
			tgrep: { type: 'boolean', title: 'Indexed Search (tgrep)' },
		}));
		await flush();

		assert.deepStrictEqual(agentHostService.dispatchedActions, []);
	});

	test('does not re-dispatch when the root config already carries structurally equal values', async () => {
		const { agentHostService } = setup(disposables, {
			[AgentHostShellToolInitScriptEnabledSettingId]: false,
			[LocalModelEnabledSettingId]: true,
			[LocalModelLlamaServerPathSettingId]: '/opt/llama/llama-server',
		});
		agentHostService.setRootState(makeRootStateWithSchema(fullSchema, {
			[CopilotCliConfigKey.EnableShellInitScript]: false,
			[CopilotCliConfigKey.LocalModelEnabled]: true,
			[CopilotCliConfigKey.LocalModelUseInAuto]: false,
			[CopilotCliConfigKey.LocalModelLlamaServerPath]: '/opt/llama/llama-server',
			[CopilotCliConfigKey.LocalModelAccountGate]: false,
		}));
		await flush();

		assert.deepStrictEqual(agentHostService.dispatchedActions as readonly unknown[], []);
	});
});
