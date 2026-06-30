/**
 * search_nodes / get_node_types / get_resource_locator_options.
 *
 * These reuse the existing `nodeService` (node catalog + live resource lookups)
 * and `nodeTypesProvider` (parameter metadata) rather than introducing new
 * ports. get_resource_locator_options performs the dynamic-selector detection
 * itself so the agent only passes a `parameterPath`, then delegates the live
 * lookup to `nodeService.exploreResources`.
 */
import { Tool } from '@n8n/agents';
import {
	collectDynamicNodeParameterPaths,
	detectAuthenticationParameterValue,
	findNodeParameterProperty,
	getDynamicNodeParameterLookup,
	getRequiredNodeCredentialSlots,
	normalizeParameterPath,
	toResourceLocatorParameterValue,
} from '@n8n/ai-utilities/node-catalog';
import { z } from 'zod';

import type { InstanceAiContext } from '../../types';
import { NodeSearchEngine } from '../nodes/node-search-engine';
import { AGENT_BUILDER_TOOL_IDS } from '../tool-ids';

export function createSearchNodesTool(context: InstanceAiContext) {
	return new Tool(AGENT_BUILDER_TOOL_IDS.SEARCH_NODES)
		.description(
			'Search the n8n node catalog by name or service (e.g. "slack", "gmail", "http") to find ' +
				'node tools to add to the agent. Use short service names, not full task phrases. ' +
				'Returns matching node types with their display names and versions.',
		)
		.input(
			z.object({
				query: z.string().min(1).describe('Service or node name to search for'),
				limit: z.number().optional().default(10).describe('Maximum results (default 10)'),
			}),
		)
		.handler(async ({ query, limit }) => {
			const nodeTypes = await context.nodeService.listSearchable();
			const engine = new NodeSearchEngine(nodeTypes);
			const results = engine.searchByName(query, limit);
			return { results, totalResults: results.length };
		})
		.build();
}

const nodeTypeRequestSchema = z.union([
	z.string().describe('Node type ID, e.g. "n8n-nodes-base.httpRequest"'),
	z.object({
		nodeType: z.string(),
		version: z.string().optional(),
		resource: z.string().optional(),
		operation: z.string().optional(),
		mode: z.string().optional(),
	}),
]);

export function createGetNodeTypesTool(context: InstanceAiContext) {
	return new Tool(AGENT_BUILDER_TOOL_IDS.GET_NODE_TYPES)
		.description(
			'Get TypeScript type definitions for node types — exact parameter names, enum values, ' +
				'credential types, display conditions, and `@searchListMethod` / `@loadOptionsMethod` / ' +
				'`@builderHint` annotations. Call before configuring a node tool in the agent config.',
		)
		.input(z.object({ nodeTypes: z.array(nodeTypeRequestSchema).min(1).max(5) }))
		.handler(async ({ nodeTypes }) => {
			if (!context.nodeService.getNodeTypeDefinition) {
				return {
					definitions: nodeTypes.map((req) => ({
						nodeType: typeof req === 'string' ? req : req.nodeType,
						content: '',
						error: 'Node type definitions are not available.',
					})),
				};
			}

			const definitions = await Promise.all(
				nodeTypes.map(async (req) => {
					const nodeType = typeof req === 'string' ? req : req.nodeType;
					const options = typeof req === 'string' ? undefined : req;
					const result = await context.nodeService.getNodeTypeDefinition!(nodeType, options);
					if (!result) {
						return { nodeType, content: '', error: `No type definition found for '${nodeType}'.` };
					}
					if (result.error) return { nodeType, content: '', error: result.error };
					return {
						nodeType,
						version: result.version,
						content: result.content,
						...(result.builderHint ? { builderHint: result.builderHint } : {}),
					};
				}),
			);
			return { definitions };
		})
		.build();
}

const nodeCredentialSchema = z.object({ id: z.string(), name: z.string() });

export function createGetResourceLocatorOptionsTool(context: InstanceAiContext) {
	return new Tool(AGENT_BUILDER_TOOL_IDS.GET_RESOURCE_LOCATOR_OPTIONS)
		.description(
			'Fetch live options for a node parameter configured through a resourceLocator or ' +
				'loadOptionsMethod (stable IDs such as Linear teamId, Slack channel, calendar, project, ' +
				'model, database, or table selectors). Call ask_credential first when the node needs ' +
				'credentials, then pass the returned credentials map. Write the returned parameterValue ' +
				'into nodeParameters instead of using $fromAI for stable resource IDs.',
		)
		.input(
			z.object({
				nodeType: z.string().describe('Tool node type identifier from search_nodes'),
				nodeTypeVersion: z.number().describe('Tool node type version from search_nodes'),
				parameterPath: z
					.string()
					.describe('Parameter path to resolve, e.g. "teamId" or "additionalFields.teamId"'),
				nodeParameters: z
					.record(z.unknown())
					.optional()
					.describe('Current static nodeParameters (resource/operation/mode and resolved deps)'),
				credentials: z
					.record(nodeCredentialSchema)
					.optional()
					.describe('Node credentials map returned by ask_credential'),
				filter: z.string().optional().describe('Optional search string to narrow options'),
				paginationToken: z.string().optional().describe('Pagination token from a previous lookup'),
			}),
		)
		.handler(async (input) => {
			const provider = context.nodeTypesProvider;
			if (!provider) {
				return {
					ok: false as const,
					code: 'not_available',
					message: 'Node metadata is not available.',
				};
			}
			if (!context.nodeService.exploreResources) {
				return {
					ok: false as const,
					code: 'not_available',
					message: 'Resource locator lookups are not available.',
				};
			}

			let description;
			try {
				description = provider.getByNameAndVersion(
					input.nodeType,
					input.nodeTypeVersion,
				).description;
			} catch (error) {
				return {
					ok: false as const,
					code: 'node_type_not_found',
					message:
						error instanceof Error ? error.message : `Node type "${input.nodeType}" not found`,
				};
			}

			const property = findNodeParameterProperty(description.properties, input.parameterPath);
			if (!property) {
				return {
					ok: false as const,
					code: 'parameter_not_found',
					message: `Parameter "${input.parameterPath}" was not found on ${input.nodeType}.`,
					dynamicParameters: collectDynamicNodeParameterPaths(description.properties),
				};
			}

			const lookup = getDynamicNodeParameterLookup(property);
			if (!lookup) {
				return {
					ok: false as const,
					code: 'not_dynamic_selector',
					message: `Parameter "${input.parameterPath}" does not expose a resource locator or load-options lookup.`,
					dynamicParameters: collectDynamicNodeParameterPaths(description.properties),
				};
			}

			if (lookup.kind === 'loadOptionsRouting') {
				return {
					ok: false as const,
					code: 'lookup_unsupported',
					message:
						`Parameter "${input.parameterPath}" uses declarative loadOptions routing, which is not ` +
						'resolvable here. Configure it from the node type definition instead.',
				};
			}

			const credentialSlots = getRequiredNodeCredentialSlots(description);
			const credentials = input.credentials ?? {};
			const hasCredentials = Object.keys(credentials).length > 0;
			if (credentialSlots.length > 0 && !lookup.skipCredentialsCheck && !hasCredentials) {
				return {
					ok: false as const,
					code: 'missing_credentials',
					message:
						'This parameter needs node credentials before live options can be fetched. Call ' +
						'ask_credential for one of the returned credential slots, then retry with the credentials map.',
					credentialSlots,
				};
			}

			// Pick a credential: prefer one matching a required slot, else the first provided.
			const slotMatch = credentialSlots.find((slot) => credentials[slot.credentialType]);
			const chosenType = slotMatch?.credentialType ?? Object.keys(credentials)[0];
			const chosen = chosenType ? credentials[chosenType] : undefined;

			const currentNodeParameters: Record<string, unknown> = { ...(input.nodeParameters ?? {}) };
			if (!currentNodeParameters.authentication && chosenType) {
				const authValue = detectAuthenticationParameterValue(description, chosenType);
				if (authValue !== undefined) currentNodeParameters.authentication = authValue;
			}

			const methodType = lookup.kind === 'resourceLocator' ? 'listSearch' : 'loadOptions';
			try {
				const result = await context.nodeService.exploreResources({
					nodeType: input.nodeType,
					version: input.nodeTypeVersion,
					methodName: lookup.methodName,
					methodType,
					credentialType: chosenType ?? '',
					credentialId: chosen?.id ?? '',
					filter: input.filter,
					paginationToken: input.paginationToken,
					currentNodeParameters,
				});

				const mode = lookup.kind === 'resourceLocator' ? lookup.mode : undefined;
				const results = result.results.map((option) => {
					const value = typeof option.value === 'boolean' ? String(option.value) : option.value;
					const parameterValue =
						lookup.kind === 'resourceLocator'
							? toResourceLocatorParameterValue(
									{ name: option.name, value, url: option.url },
									lookup.mode,
								)
							: value;
					return {
						name: option.name,
						value,
						...(option.url ? { url: option.url } : {}),
						...(option.description ? { description: option.description } : {}),
						parameterValue,
					};
				});

				return {
					ok: true as const,
					kind: lookup.kind,
					parameterPath: normalizeParameterPath(input.parameterPath),
					methodName: lookup.methodName,
					...(mode ? { mode } : {}),
					results,
					...(result.paginationToken ? { paginationToken: result.paginationToken } : {}),
					...(result.builderHint ? { builderHint: result.builderHint } : {}),
				};
			} catch (error) {
				return {
					ok: false as const,
					code: 'lookup_failed',
					message: error instanceof Error ? error.message : 'Failed to fetch parameter options',
				};
			}
		})
		.build();
}
