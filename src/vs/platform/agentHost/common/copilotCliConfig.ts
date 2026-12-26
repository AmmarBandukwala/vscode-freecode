/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../nls.js';
import { createSchema, schemaProperty } from './agentHostSchema.js';
import { getLocalModelSafetyDisclosure } from './localModel.js';

export const COPILOT_HYDRA_FUSION_MODEL_ID = 'hydrafusion';
/** The runtime's HydraFusion Max model, which it only offers with HydraFusion v2 (`HYDRAFUSION_PLAN_V2`). */
export const COPILOT_HYDRA_FUSION_MAX_MODEL_ID = 'hydrafusion-max';

/** The runtime's HydraFusion routing models, which users see as Copilot Fusion's High and Max effort levels, in that order. */
export const COPILOT_HYDRA_FUSION_MODEL_IDS: readonly string[] = [COPILOT_HYDRA_FUSION_MODEL_ID, COPILOT_HYDRA_FUSION_MAX_MODEL_ID];

/** Whether the model id names one of the runtime's HydraFusion routing models. */
export function isCopilotHydraFusionModelId(modelId: string | undefined): boolean {
	return modelId !== undefined && COPILOT_HYDRA_FUSION_MODEL_IDS.includes(modelId);
}

/**
 * Root-config keys mirrored from workbench settings or read directly by the
 * agent host — kept out of the provider-agnostic
 * `agentHostCustomizationConfigSchema`.
 */
export const enum CopilotCliConfigKey {
	/** Use Agent Host's custom terminal tool instead of the harness default. Off by default. */
	EnableCustomTerminalTool = 'enableCustomTerminalTool',
	/** Apply the shell init script a client published for a session to harness shell commands. Off by default. */
	EnableShellInitScript = 'enableShellInitScript',
	/** Enable runtime image generation and editing. The workbench mirrors it from the selected image model. */
	ImageGeneration = 'imageGeneration',
	/** Request a visible AI label on generated and edited images. */
	ImageGenerationWatermark = 'imageGenerationWatermark',
	/** Requested M365 account-choice rollout value, not the startup-effective account/service mode. */
	M365Enabled = 'm365Enabled',
	SessionSyncEnabled = 'sessionSyncEnabled',
	SessionSyncPolicy = 'sessionSyncPolicy',
	SessionSyncExcludeRepositories = 'sessionSyncExcludeRepositories',
	/** Opt-in for on-device models (`chat.copilot.localModel.enabled`). Startup key; off by default. */
	LocalModelEnabled = 'localModelEnabled',
	/** Whether Auto may route to the active on-device model. Read live at dispatch. */
	LocalModelUseInAuto = 'localModelUseInAuto',
	/** Absolute path to the user's `llama-server`; empty means there is no llama.cpp to run. */
	LocalModelLlamaServerPath = 'localModelLlamaServerPath',
	/** Account-dependent part of the on-device gate, computed by the workbench: preview features allowed, signed in, AI features enabled. */
	LocalModelAccountGate = 'localModelAccountGate',
}

export const CopilotCliVSCodeAssignmentContextKey = 'copilotCliVSCodeAssignmentContext';

// Client setting IDs forwarded into the matching provider-owned root-config keys.

export const AgentHostCustomTerminalToolEnabledSettingId = 'chat.agentHost.customTerminalTool.enabled';

/** Enable VS Code's generated init script for the built-in shell tool. */
export const AgentHostShellToolInitScriptEnabledSettingId = 'chat.agentHost.shellTool.initScript.enabled';

/** Selects the image model offered to agent sessions, or turns image generation off. */
export const CopilotImageGenerationModelSettingId = 'chat.copilot.imageGeneration.model';
/** Legacy boolean setting, migrated to {@link CopilotImageGenerationModelSettingId}. */
export const CopilotImageGenerationEnabledSettingId = 'chat.copilot.imageGeneration.enabled';
export const CopilotImageGenerationWatermarkSettingId = 'chat.copilot.imageGeneration.watermark';

/**
 * Root config key that hosts before Auto's tiers always came from the Copilot service read to launch the runtime
 * with `DYNAMIC_AUTO_TIERS`. Current hosts always do; clients keep sending `true` so older hosts present Auto the same way.
 */
export const LegacyDynamicAutoTiersConfigKey = 'dynamicAutoTiers';

export const copilotCliConfigSchema = createSchema({
	[CopilotCliConfigKey.ImageGeneration]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.imageGenerationEnabled.title', "Image Generation"),
		description: localize('agentHost.config.imageGenerationEnabled.description', "Enable image generation and editing when the runtime's image model is available to your account. Prompts and selected images are sent to that model, and its charges are in addition to the conversation model. Account access and tool permissions still apply. Disabling this setting prevents future image tool calls."),
	}),
	[CopilotCliConfigKey.ImageGenerationWatermark]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.imageGenerationWatermark.title', "Image Watermark"),
		description: localize('agentHost.config.imageGenerationWatermark.description', "Request a visible \"Made with AI\" label on generated or edited images. Applies to new and existing sessions without enabling image generation. Labels are generated by the image model and are not guaranteed. Turning this off does not remove existing labels from input images."),
		default: false,
	}),
	[CopilotCliConfigKey.EnableCustomTerminalTool]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.enableCustomTerminalTool.title', "Use Agent Host Terminal Tool"),
		description: localize('agentHost.config.enableCustomTerminalTool.description', "When enabled, agent sessions use Agent Host's terminal tool override instead of the harness default terminal behavior. Not supported on Windows, where sessions use the harness terminal and sandbox runtime."),
		default: false,
	}),
	[CopilotCliConfigKey.EnableShellInitScript]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.enableShellInitScript.title', "Shell Init Script"),
		description: localize('agentHost.config.enableShellInitScript.description', "When enabled, agent sessions apply the shell init script published by the client before each shell command."),
		default: false,
	}),
	[CopilotCliConfigKey.M365Enabled]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.m365Enabled.title', "Microsoft 365 Copilot"),
		description: localize('agentHost.config.m365Enabled.description', "Requested enablement of Microsoft 365 Copilot access and account choice for Agent Host sessions. Requires restarting VS Code; changing this value must not switch an active account or service."),
		default: false,
	}),
	[CopilotCliConfigKey.SessionSyncEnabled]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.sessionSync.title', "Session Sync"),
		description: localize('agentHost.config.sessionSync.description', "Sync eligible agent conversations to GitHub for read-only access."),
		default: false,
	}),
	[CopilotCliConfigKey.SessionSyncPolicy]: schemaProperty<'enabled' | 'disabled' | 'unmanaged'>({
		type: 'string',
		enum: ['enabled', 'disabled', 'unmanaged'],
		title: localize('agentHost.config.sessionSyncPolicy.title', "Session Sync Policy"),
		readOnly: true,
	}),
	[CopilotCliConfigKey.SessionSyncExcludeRepositories]: schemaProperty<string[]>({
		type: 'array',
		items: { type: 'string', title: localize('agentHost.config.sessionSyncExclusions.item', "Repository Pattern") },
		title: localize('agentHost.config.sessionSyncExclusions.title', "Session Sync Repository Exclusions"),
		description: localize('agentHost.config.sessionSyncExclusions.description', "Repositories excluded from agent session sync."),
		default: [],
	}),
	[CopilotCliConfigKey.LocalModelEnabled]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.localModelEnabled.title', "On-Device Models"),
		description: localize('agentHost.config.localModelEnabled.description', "When enabled, agent sessions can download and run on-device models. Changing this setting restarts the local model runtime after active turns finish."),
		default: false,
	}),
	[CopilotCliConfigKey.LocalModelUseInAuto]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.localModelUseInAuto.title', "Use On-Device Model in Auto"),
		description: localize('agentHost.config.localModelUseInAuto.description', "When enabled, Auto can route turns to the active on-device model, with cloud fallback. {0}", getLocalModelSafetyDisclosure()),
		default: false,
	}),
	[CopilotCliConfigKey.LocalModelLlamaServerPath]: schemaProperty<string>({
		type: 'string',
		title: localize('agentHost.config.localModelLlamaServerPath.title', "llama-server Path"),
		description: localize('agentHost.config.localModelLlamaServerPath.description', "Absolute path to the llama-server executable that serves on-device models. VS Code doesn't install llama.cpp."),
		default: '',
	}),
	[CopilotCliConfigKey.LocalModelAccountGate]: schemaProperty<boolean>({
		type: 'boolean',
		title: localize('agentHost.config.localModelAccountGate.title', "On-Device Models Allowed for Account"),
		description: localize('agentHost.config.localModelAccountGate.description', "Whether the signed-in account allows on-device models. Set by the client."),
		default: false,
	}),
});
