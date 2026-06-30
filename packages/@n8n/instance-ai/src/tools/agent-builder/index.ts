/**
 * Agent-builder tools — give the instance AI the ability to create and
 * configure n8n *Agents* (the `AgentJsonConfig` artifact). Registered as
 * deferred tools and loaded on demand by the agent-builder skill. Only created
 * when the host provides `agentBuilderService` + `agentBuilderTarget`.
 */
import type { BuiltTool } from '@n8n/agents';
import {
	ASK_CREDENTIAL_TOOL_NAME,
	ASK_LLM_TOOL_NAME,
	ASK_QUESTION_TOOL_NAME,
} from '@n8n/api-types';

import { createPatchConfigTool, createReadConfigTool, createWriteConfigTool } from './config-tools';
import { createCreateAgentTool } from './create-agent.tool';
import {
	createBuildCustomToolTool,
	createCreateSkillTool,
	createCreateTaskTool,
	createListCredentialsTool,
	createListIntegrationTypesTool,
	createListSubAgentsTool,
} from './creation-tools';
import {
	createAskCredentialTool,
	createAskLlmTool,
	createAskQuestionTool,
	createResolveLlmTool,
} from './interactive-tools';
import { createSearchMcpServersTool, createVerifyMcpServerTool } from './mcp-tools';
import {
	createGetNodeTypesTool,
	createGetResourceLocatorOptionsTool,
	createSearchNodesTool,
} from './node-tools';
import { createToolRegistry } from '../../tool-registry';
import type { InstanceAiContext, InstanceAiToolRegistry } from '../../types';
import { AGENT_BUILDER_TOOL_IDS } from '../tool-ids';

/**
 * True when the context can back the agent-builder tools. Requires only the
 * service — not a target — so `create_agent` is available before any agent
 * exists. Tools that mutate a specific agent re-guard per handler and stay inert
 * (structured `{ ok: false }`) until `agentBuilderTarget` is set (by create_agent
 * or a pre-bound thread).
 */
export function hasAgentBuilderSupport(context: InstanceAiContext): boolean {
	return Boolean(context.agentBuilderService);
}

/**
 * Build the agent-builder tool registry. Returns an empty registry when the
 * context lacks agent-builder support, so callers can register unconditionally.
 */
export function createAgentBuilderTools(context: InstanceAiContext): InstanceAiToolRegistry {
	if (!hasAgentBuilderSupport(context)) return createToolRegistry();

	const tools: Array<[string, BuiltTool]> = [
		// Agent creation (target-less — binds the run to the new agent)
		[AGENT_BUILDER_TOOL_IDS.CREATE_AGENT, createCreateAgentTool(context)],
		// Config mutation
		[AGENT_BUILDER_TOOL_IDS.READ_CONFIG, createReadConfigTool(context)],
		[AGENT_BUILDER_TOOL_IDS.WRITE_CONFIG, createWriteConfigTool(context)],
		[AGENT_BUILDER_TOOL_IDS.PATCH_CONFIG, createPatchConfigTool(context)],
		// Node discovery + resource locators
		[AGENT_BUILDER_TOOL_IDS.SEARCH_NODES, createSearchNodesTool(context)],
		[AGENT_BUILDER_TOOL_IDS.GET_NODE_TYPES, createGetNodeTypesTool(context)],
		[
			AGENT_BUILDER_TOOL_IDS.GET_RESOURCE_LOCATOR_OPTIONS,
			createGetResourceLocatorOptionsTool(context),
		],
		// Interactive (suspend/resume)
		[ASK_CREDENTIAL_TOOL_NAME, createAskCredentialTool(context)],
		[ASK_QUESTION_TOOL_NAME, createAskQuestionTool()],
		[ASK_LLM_TOOL_NAME, createAskLlmTool()],
		[AGENT_BUILDER_TOOL_IDS.RESOLVE_LLM, createResolveLlmTool(context)],
		// Creation + listing
		[AGENT_BUILDER_TOOL_IDS.CREATE_SKILL, createCreateSkillTool(context)],
		[AGENT_BUILDER_TOOL_IDS.CREATE_TASK, createCreateTaskTool(context)],
		[AGENT_BUILDER_TOOL_IDS.BUILD_CUSTOM_TOOL, createBuildCustomToolTool(context)],
		[AGENT_BUILDER_TOOL_IDS.LIST_INTEGRATION_TYPES, createListIntegrationTypesTool(context)],
		[AGENT_BUILDER_TOOL_IDS.LIST_SUB_AGENTS, createListSubAgentsTool(context)],
		[AGENT_BUILDER_TOOL_IDS.LIST_CREDENTIALS, createListCredentialsTool(context)],
		// MCP
		[AGENT_BUILDER_TOOL_IDS.SEARCH_MCP_SERVERS, createSearchMcpServersTool(context)],
		[AGENT_BUILDER_TOOL_IDS.VERIFY_MCP_SERVER, createVerifyMcpServerTool(context)],
	];

	return createToolRegistry(tools);
}
