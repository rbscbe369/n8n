/**
 * Interactive (suspend/resume) agent-builder tools: ask_credential, ask_question,
 * ask_llm, resolve_llm. Ported from the CLI agent builder, reusing the shared
 * `@n8n/api-types` interactive schemas. Credential listing comes from
 * `credentialService`; model lookups from `agentBuilderService.listModels`.
 */
import { Tool } from '@n8n/agents';
import type { InterruptibleToolContext } from '@n8n/agents';
import {
	ASK_CREDENTIAL_TOOL_NAME,
	ASK_LLM_TOOL_NAME,
	ASK_QUESTION_TOOL_NAME,
	askCredentialInputSchema,
	askCredentialResumeSchema,
	askLlmInputSchema,
	askLlmResumeSchema,
	askQuestionInputSchema,
	askQuestionResumeSchema,
	type AskCredentialInput,
	type AskCredentialResume,
	type AskLlmInput,
	type AskLlmResume,
	type AskQuestionInput,
	type AskQuestionResume,
} from '@n8n/api-types';
import { z } from 'zod';

import { LLM_PROVIDER_DEFAULTS, type LlmProviderDefault } from './llm-provider-defaults';
import type { InstanceAiAgentBuilderService, InstanceAiContext } from '../../types';
import { AGENT_BUILDER_TOOL_IDS } from '../tool-ids';

type AskCredentialResult =
	| { skipped: true }
	| {
			credentialId: string;
			credentialName: string;
			credentials: Record<string, { id: string; name: string }>;
	  };

function withNodeCredentialMap(
	input: AskCredentialInput,
	resume: AskCredentialResume,
): AskCredentialResult {
	if ('skipped' in resume) return resume;
	const credentialSlot = input.credentialSlot ?? input.credentialType;
	return {
		credentialId: resume.credentialId,
		credentialName: resume.credentialName,
		credentials: { [credentialSlot]: { id: resume.credentialId, name: resume.credentialName } },
	};
}

export function createAskCredentialTool(context: InstanceAiContext) {
	return new Tool(ASK_CREDENTIAL_TOOL_NAME)
		.description(
			'Show a credential picker card in the chat UI and suspend until the user selects a ' +
				'credential. Call ONCE per credential slot, BEFORE the write_config / patch_config that ' +
				'introduces the node tool. Returns { credentialId, credentialName, credentials } on success ' +
				'or { skipped: true } if the user skips. For node tools, copy the returned `credentials` ' +
				'object into `node.credentials`. Auto-resolves without a card when the user has exactly one ' +
				'credential of the requested type.',
		)
		.input(askCredentialInputSchema)
		.suspend(askCredentialInputSchema)
		.resume(askCredentialResumeSchema)
		.handler(
			async (
				input: AskCredentialInput,
				ctx: InterruptibleToolContext<AskCredentialInput, AskCredentialResume>,
			): Promise<AskCredentialResult> => {
				if (ctx.resumeData !== undefined) return withNodeCredentialMap(input, ctx.resumeData);

				if (context.agentBuilderService?.isCredentialTypeKnown(input.credentialType) === false) {
					throw new Error(
						`Unknown credential type "${input.credentialType}". Use an exact n8n credential type name.`,
					);
				}

				// Exactly one credential of this type → nothing to ask, auto-resolve.
				const matching = await context.credentialService.list({ type: input.credentialType });
				if (matching.length === 1) {
					return withNodeCredentialMap(input, {
						credentialId: matching[0].id,
						credentialName: matching[0].name,
					});
				}
				return withNodeCredentialMap(input, await ctx.suspend(input));
			},
		)
		.build();
}

export function createAskQuestionTool() {
	return new Tool(ASK_QUESTION_TOOL_NAME)
		.description(
			'Show a question card in the chat UI and suspend until the user answers. Use when the ' +
				'request is ambiguous. Pass `options` as the known choices; for an open-ended question ' +
				'pass an empty `options` array (the card shows only a freeform input). Do NOT add your own ' +
				'"Other" option — the card always includes a freeform field. Returns { values: string[] }.',
		)
		.input(askQuestionInputSchema)
		.suspend(askQuestionInputSchema)
		.resume(askQuestionResumeSchema)
		.handler(
			async (
				input: AskQuestionInput,
				ctx: InterruptibleToolContext<AskQuestionInput, AskQuestionResume>,
			) => {
				if (ctx.resumeData !== undefined) return ctx.resumeData;
				// A single single-select option has no real choice — auto-pick it.
				if (input.options.length === 1 && input.allowMultiple !== true) {
					return { values: [input.options[0].value] };
				}
				return await ctx.suspend(input);
			},
		)
		.build();
}

export function createAskLlmTool() {
	return new Tool(ASK_LLM_TOOL_NAME)
		.description(
			'Show a model + credential picker card in the chat UI and suspend until the user selects a ' +
				'provider, model and credential. After resume: set model = "{provider}/{model}" and ' +
				'credential = credentialId via write_config or patch_config.',
		)
		.systemInstruction(
			'Never ask the user in plain text to choose, confirm, configure, or change the agent main ' +
				'LLM, provider, model, or main LLM credential. If the user needs to make that choice, call ' +
				'ask_llm so the picker card is shown.',
		)
		.input(askLlmInputSchema)
		.suspend(askLlmInputSchema)
		.resume(askLlmResumeSchema)
		.handler(
			async (input: AskLlmInput, ctx: InterruptibleToolContext<AskLlmInput, AskLlmResume>) => {
				if (ctx.resumeData !== undefined) return ctx.resumeData;
				return await ctx.suspend(input);
			},
		)
		.build();
}

// ── resolve_llm ───────────────────────────────────────────────────────────────

function findProviderDefault(provider: string): [string, LlmProviderDefault] | undefined {
	const requested = provider.trim();
	return Object.entries(LLM_PROVIDER_DEFAULTS).find(([, d]) => d.provider === requested);
}

function toLlmResolution(
	credential: { id: string; name: string },
	defaults: LlmProviderDefault,
	model?: string,
) {
	const trimmed = model?.trim();
	return {
		ok: true as const,
		provider: defaults.provider,
		model: trimmed && trimmed.length > 0 ? trimmed : defaults.defaultModel,
		credentialId: credential.id,
		credentialName: credential.name,
	};
}

async function resolveModelAgainstLookup(
	service: InstanceAiAgentBuilderService,
	credential: { id: string; name: string; type: string },
	defaults: LlmProviderDefault,
	requestedModel: string,
) {
	const trimmed = requestedModel.trim();
	if (!defaults.modelLookup || !trimmed)
		return toLlmResolution(credential, defaults, requestedModel);

	let availableModels;
	try {
		availableModels = await service.listModels(
			credential.id,
			credential.type,
			defaults.modelLookup,
		);
	} catch (error) {
		return {
			ok: false as const,
			reason: 'model_lookup_failed' as const,
			provider: defaults.provider,
			requestedModel: trimmed,
			error: error instanceof Error ? error.message : String(error),
		};
	}

	const hint = trimmed.toLowerCase();
	const exact = availableModels.find((m) => m.value.toLowerCase() === hint);
	if (exact) return toLlmResolution(credential, defaults, exact.value);

	const candidates = availableModels.filter(
		(m) => m.value.toLowerCase().includes(hint) || m.name.toLowerCase().includes(hint),
	);
	if (candidates.length === 1) return toLlmResolution(credential, defaults, candidates[0].value);

	return {
		ok: false as const,
		reason: 'unknown_model' as const,
		provider: defaults.provider,
		requestedModel: trimmed,
		availableModels: candidates.length > 0 ? candidates : availableModels,
	};
}

export function createResolveLlmTool(context: InstanceAiContext) {
	return new Tool(AGENT_BUILDER_TOOL_IDS.RESOLVE_LLM)
		.description(
			'Resolve the agent main LLM without showing a picker. Only call this when the user explicitly ' +
				'names a provider or model — do NOT call it proactively for fresh agents. If model is ' +
				'omitted, uses the provider default. Returns ok=false when credentials are missing, ' +
				'unsupported, or ambiguous; use ask_llm only when the user must choose.',
		)
		.input(
			z.object({
				provider: z.string().optional().describe('Requested provider, e.g. "anthropic", "openai".'),
				model: z.string().optional().describe('Requested model id without the provider prefix.'),
			}),
		)
		.handler(async ({ provider, model }) => {
			const service = context.agentBuilderService;
			if (!service) {
				return { ok: false as const, reason: 'not_available' as const };
			}
			const all = await context.credentialService.list();
			const llmCredentials = all.filter((c) => LLM_PROVIDER_DEFAULTS[c.type]);

			if (provider) {
				const providerEntry = findProviderDefault(provider);
				if (!providerEntry) {
					return {
						ok: false as const,
						reason: 'unsupported_provider' as const,
						provider,
						supportedProviders: Object.values(LLM_PROVIDER_DEFAULTS).map((d) => d.provider),
					};
				}
				const [credentialType, defaults] = providerEntry;
				const matching = llmCredentials.filter((c) => c.type === credentialType);
				if (matching.length === 1) {
					return model?.trim()
						? await resolveModelAgainstLookup(service, matching[0], defaults, model)
						: toLlmResolution(matching[0], defaults);
				}
				return {
					ok: false as const,
					reason:
						matching.length === 0
							? ('missing_credential' as const)
							: ('ambiguous_credential' as const),
					provider: defaults.provider,
					credentialType,
					credentials: matching.map((c) => ({ id: c.id, name: c.name })),
				};
			}

			if (llmCredentials.length === 1) {
				const credential = llmCredentials[0];
				const defaults = LLM_PROVIDER_DEFAULTS[credential.type];
				return model?.trim()
					? await resolveModelAgainstLookup(service, credential, defaults, model)
					: toLlmResolution(credential, defaults);
			}

			return {
				ok: false as const,
				reason:
					llmCredentials.length === 0
						? ('missing_credential' as const)
						: ('ambiguous_provider_or_credential' as const),
				credentials: llmCredentials.map((c) => ({
					id: c.id,
					name: c.name,
					type: c.type,
					provider: LLM_PROVIDER_DEFAULTS[c.type].provider,
				})),
			};
		})
		.build();
}
