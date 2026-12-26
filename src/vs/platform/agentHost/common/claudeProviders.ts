/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Provider-grouping tokens for the Claude agent host's model catalog. Each
 * token is the value the chat model picker buckets a model's group under — so
 * the frontend vendor descriptor it registers for a group MUST use the same
 * token. Keeping the token here (a `common` module importable from both the
 * node backend that parses it and the browser contribution that names the
 * group) makes that group ↔ vendor link a single, compile-checked source of
 * truth rather than two literals that can drift apart.
 */

/**
 * Provider token for proxy routing (the loopback proxy's local/BYOK branches).
 * This is the grouping/default provider: a bare, un-prefixed model-selection id
 * decodes to it, and legacy provider-qualified rows stamped with it group under
 * the global `copilot` picker vendor. Every Claude session runs through the
 * proxy, so this token only names the *provider* a bare id falls back to for
 * grouping and parsing — never a transport choice.
 */
export const CLAUDE_PROVIDER_COPILOT = 'copilot';
