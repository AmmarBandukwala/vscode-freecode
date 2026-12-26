/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { tmpdir } from 'os';
import { join } from '../../../../../../base/common/path.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ChatProvidersConfigKey } from '../../../../common/agentHostChatProviders.js';
import { ActionType, type StateAction } from '../../../../common/state/sessionActions.js';
import { type InitializeResult, type SubscribeResult } from '../../../../common/state/protocol/commands.js';
import { PROTOCOL_VERSION } from '../../../../common/state/protocol/version/registry.js';
import { ROOT_STATE_URI, type ChatState, type RootState, type SessionState } from '../../../../common/state/sessionState.js';
import { JsonRpcErrorCodes, ProtocolError } from '../../../../common/state/sessionProtocol.js';
import { newTestChatUri } from '../../hostDefaultChats.js';
import { getActionEnvelope, isActionNotification } from '../../serverIntegrationTestHelpers.js';
import { createRealSession } from '../harness/agentHostE2ETestHarness.js';
import { createTestDirectory, ownCodexProtectedDirectories } from '../harness/testDirectories.js';
import { conformanceTest, type IAgentHostE2ETestContext } from './e2eTestContext.js';

const SECOND_AGENT = 'codex';

/**
 * Chats of one session backed by different agents (`multipleChatProviders`).
 *
 * The advertisement and the rejections that need no second agent are
 * conformance scenarios against the reference host. The scenarios that ran a
 * turn in chats of two agents were parity scenarios of the Claude run with a
 * second live agent; they were removed with the Copilot agent because their
 * captures hold one wire dialect recorded against that pairing and re-recording
 * them needs real provider traffic.
 */
export function defineMultipleChatProvidersTests(context: IAgentHostE2ETestContext): void {
	const { config, createdSessions, tempDirs } = context;
	let nextClientSeq = 30_000;

	function workspace(prefix: string): URI {
		const directory = createTestDirectory(join(tmpdir(), `ahp-chat-providers-${prefix}-`));
		tempDirs.push(directory);
		ownCodexProtectedDirectories(directory, config.provider, context.isLinux);
		return URI.file(directory);
	}

	async function dispatchAndWait(channel: string, action: StateAction): Promise<void> {
		const clientSeq = nextClientSeq++;
		context.client.dispatch({ channel, clientSeq, action });
		await context.client.waitForNotification(n =>
			isActionNotification(n, action.type)
			&& getActionEnvelope(n).channel === channel
			&& getActionEnvelope(n).origin?.clientSeq === clientSeq,
			30_000,
		);
	}

	async function setGate(enabled: boolean): Promise<void> {
		const root = await context.client.call<SubscribeResult>('subscribe', { channel: ROOT_STATE_URI });
		if ((root.snapshot!.state as RootState).config?.values?.[ChatProvidersConfigKey.Enabled] === enabled) {
			return;
		}
		await dispatchAndWait(ROOT_STATE_URI, { type: ActionType.RootConfigChanged, config: { [ChatProvidersConfigKey.Enabled]: enabled } });
	}

	/** Runs `run` with the gate on; the shared host is left with it off again. */
	async function withGate(run: () => Promise<void>): Promise<void> {
		await setGate(true);
		try {
			await run();
		} finally {
			await setGate(false);
		}
	}

	async function initializeResult(clientId: string): Promise<InitializeResult> {
		const client = await context.connectClient();
		try {
			return await client.call<InitializeResult>('initialize', { channel: ROOT_STATE_URI, protocolVersions: [PROTOCOL_VERSION], clientId });
		} finally {
			client.close();
		}
	}

	async function createSession(prefix: string): Promise<string> {
		return createRealSession(context.client, config, `${prefix}-${config.provider}`, createdSessions, workspace(prefix));
	}

	async function sessionState(sessionUri: string): Promise<SessionState> {
		const result = await context.client.call<SubscribeResult>('subscribe', { channel: sessionUri });
		return result.snapshot!.state as SessionState;
	}

	async function chatState(chatUri: string): Promise<ChatState> {
		const result = await context.client.call<SubscribeResult>('subscribe', { channel: chatUri });
		return result.snapshot!.state as ChatState;
	}

	async function createChat(sessionUri: string, extra: Record<string, unknown>): Promise<string> {
		const chat = newTestChatUri();
		await context.client.call('createChat', { channel: sessionUri, chat, ...extra }, 30_000);
		return chat;
	}

	async function rejection(run: () => Promise<unknown>): Promise<{ readonly code: number | undefined; readonly message: string }> {
		try {
			await run();
		} catch (error) {
			return { code: error instanceof ProtocolError ? error.code : undefined, message: error instanceof Error ? error.message : String(error) };
		}
		return { code: undefined, message: 'accepted' };
	}

	conformanceTest(context, 'initialize advertises multipleChatProviders only behind the setting', async function () {
		await createSession('providers-advertise');
		const off = await initializeResult('chat-providers-off');
		await setGate(true);
		let on: InitializeResult;
		try {
			on = await initializeResult('chat-providers-on');
		} finally {
			await setGate(false);
		}
		assert.deepStrictEqual({
			version: PROTOCOL_VERSION,
			off: Object.hasOwn(off, 'multipleChatProviders'),
			on: on.multipleChatProviders,
		}, { version: PROTOCOL_VERSION, off: false, on: {} });
	});

	conformanceTest(context, 'createChat rejects a provider while the setting is off', async function () {
		const sessionUri = await createSession('providers-off');
		const result = await rejection(() => createChat(sessionUri, { provider: SECOND_AGENT }));
		const state = await sessionState(sessionUri);
		assert.deepStrictEqual({ code: result.code, chats: state.chats.length }, { code: JsonRpcErrorCodes.InvalidParams, chats: 1 });
	});

	conformanceTest(context, 'createChat rejects an unknown provider', async function () {
		const sessionUri = await createSession('providers-unknown');
		await withGate(async () => {
			const result = await rejection(() => createChat(sessionUri, { provider: 'no-such-agent' }));
			assert.deepStrictEqual({ code: result.code, message: result.message }, { code: JsonRpcErrorCodes.InvalidParams, message: 'Agent no-such-agent is unknown or disabled.' });
		});
	});

	conformanceTest(context, 'createChat with the session\'s own provider has no chat config schema of its own', async function () {
		const sessionUri = await createSession('providers-same');
		await withGate(async () => {
			const chat = await createChat(sessionUri, { provider: config.provider });
			const state = await chatState(chat);
			// Only a chat on another agent than its session's carries a schema of its own.
			assert.strictEqual(Object.hasOwn(state.config ?? {}, 'schema'), false);
		});
	});

}
