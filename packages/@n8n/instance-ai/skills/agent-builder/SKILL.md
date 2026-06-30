---
name: agent-builder
description: >-
  Use when creating, configuring, or editing a target n8n agent's build
  configuration — chat integrations/triggers, MCP servers, node-tool resource
  locators, sub-agent delegation, reusable target-agent skills, or recurring
  scheduled tasks. Not for building n8n workflows or for built-in Build/Preview
  chat.
---

# Agent Builder

Guidance for configuring a target n8n agent's build configuration. Each area
below has a dedicated reference file with the full operating procedure. Match
the user's request to the area, then load that reference with
`load_skill({ skillId: "agent-builder", filePath: "references/<file>.md" })`
before acting — do not act on an area from memory.

## First: make sure an agent is being built

Every tool below operates on a single target agent. If no agent is targeted yet
(a fresh request to build an agent, or `read_config` / `write_config` /
`patch_config` reports that no agent is being built), call `create_agent` once
with a short, human-readable name to create it. That binds the rest of the
conversation to the new agent; then call `read_config` and proceed. Do not call
`create_agent` again if an agent is already being built or edited.

## Routing

- **Integrations** — Use when deciding whether Slack, Linear, Telegram, or another external platform should be a target-agent chat integration/trigger versus a node tool, and when adding or changing chat integrations; not for built-in Build chat or Preview chat behavior. Load [references/integrations.md](references/integrations.md).

- **MCP servers** — Use when adding, removing, or updating MCP (Model Context Protocol) servers on the target agent. Load [references/mcp.md](references/mcp.md).

- **Resource locators** — Use when adding or changing node tools with stable dynamic selector fields: resourceLocator, loadOptionsMethod, loadOptions routing, "Name or ID" parameters, teamId, channelId, projectId, calendarId, databaseId, tableId, model selectors, or when write_config/patch_config rejects $fromAI on a dynamic selector. Load [references/resource-locators.md](references/resource-locators.md).

- **Sub-agents** — Use when configuring inline or saved sub-agent delegation for the target agent, selecting published same-project sub-agents, or changing subAgents.maxChildren. Load [references/sub-agents.md](references/sub-agents.md).

- **Target skills** — Use when creating reusable target-agent skills, playbooks, policies, style guides, or domain instructions with create_skill that should load only for relevant future requests; not for builder guidance or one-off instructions. Load [references/target-skills.md](references/target-skills.md).

- **Target tasks** — Use when the user wants the target agent to run something on a recurring schedule (a "task"): a daily/weekly/hourly objective the agent carries out on its own with create_task. Not for one-off requests, chat/event triggers, or config/tool/skill/model edits. Load [references/target-tasks.md](references/target-tasks.md).
