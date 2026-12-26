/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CLAUDE_PROVIDER_COPILOT } from '../../common/claudeProviders.js';
import { parseProviderQualifiedModelId, toProviderQualifiedModelId } from '../../common/providerQualifiedModelId.js';
import type { ModelSelection } from '../../common/state/protocol/state.js';
import { toSdkModelId } from './claudeModelId.js';

/**
 * Encodes a provider + model id into a single opaque {@link ModelSelection.id}
 * string of the form `@provider=<provider>:<modelId>`, the same convention Codex
 * uses (see {@link toProviderQualifiedModelId}).
 */
export function toClaudeModelSelectionId(provider: string, modelId: string): string {
	return toProviderQualifiedModelId(provider, modelId);
}

/**
 * Splits a {@link ModelSelection} back into its provider and model id. A bare
 * id (no prefix), a prefixed id with no `:` separator, or an id whose halves
 * fail to url-decode all fall back to the default {@link CLAUDE_PROVIDER_COPILOT}
 * provider with the original id as the model — so a malformed or legacy value
 * routes through the proxy rather than throwing.
 */
export function parseClaudeModelSelection(selection: ModelSelection): { readonly provider: string; readonly modelId: string } {
	const parsed = parseProviderQualifiedModelId(selection.id);
	return parsed
		? { provider: parsed.provider, modelId: parsed.modelId }
		: { provider: CLAUDE_PROVIDER_COPILOT, modelId: selection.id };
}

/**
 * Resolves the SDK-canonical model id for a selection, peeling off any provider
 * qualification first. A persisted selection id may be provider-qualified
 * (`@provider=anthropic:claude-sonnet-4-5`); neither the Claude Agent SDK nor
 * the proxy understands that wrapper, so it must be stripped back to the bare
 * model id before {@link toSdkModelId} normalizes the version separators —
 * otherwise the SDK receives `@provider=…` verbatim (it is unparseable, so
 * {@link toSdkModelId} passes it through untouched) and the model 400s. A bare
 * id round-trips exactly. `undefined` passes through so callers can convert an
 * optional selection in one step.
 */
export function toClaudeSdkModelId(model: ModelSelection): string;
export function toClaudeSdkModelId(model: ModelSelection | undefined): string | undefined;
export function toClaudeSdkModelId(model: ModelSelection | undefined): string | undefined {
	if (!model) {
		return undefined;
	}
	return toSdkModelId(parseClaudeModelSelection(model).modelId);
}
