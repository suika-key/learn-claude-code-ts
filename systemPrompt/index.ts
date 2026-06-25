import dayjs from "dayjs";
import { CWD } from "../constant.ts";
import { MEMORY_INDEX } from "../memory/index.ts";
import { TOOL_HANDLERS } from "../tools/index.ts";
import type { MessageItem } from "../types.ts";
import fs from 'fs';
import { listSkills } from "../tools/skills.ts";
import { mcpClients } from "../tools/mcpSystem.ts";

type Context = Record<string, any>;

const PROMPT_SECTIONS = {
  "identity": "You are a coding agent. Act, don't explain.",
  "tools": `Available tools: ${Object.keys(TOOL_HANDLERS).join(', ')}. MCP tools are prefixed mcp__{server}__{tool}.`,
  "workspace": `Working directory: ${CWD}`,
  "memory": "Relevant memories are injected below when available.",
}

function assembleSystemPrompt(context: Context): string {
  const sections = [];

  sections.push(PROMPT_SECTIONS.identity);
  sections.push(PROMPT_SECTIONS.tools);
  sections.push(PROMPT_SECTIONS.workspace);

  sections.push(`Current time: ${dayjs().format('YYYY-MM-DDTHH:mm:ss')}`);
  sections.push("Skills catalog:\n" + listSkills() + "\nUse load_skill(name) when a skill is relevant.")

  const memories = context.memories || '';
  if (memories) sections.push(`Relevant memories:\n${memories}`);
  const mcpNames = Array.from(Object.keys(mcpClients));
  if (mcpNames.length) {
    sections.push(`Connected MCP servers: ${mcpNames.join(', ')}`)
  }

  return sections.join('\n\n');
}

let lastContextKey: string, lastPrompt: string;

export function getSystemPrompt(context: Context): string {
  const key = JSON.stringify(context, (key, value) => {
    if (value === undefined) return null;
    if (typeof value === 'function' || typeof value === 'symbol') {
      return String(value);
    }
    if (typeof value === 'bigint') return String(value);
    return value;
  });
  if (key === lastContextKey && lastPrompt) {
    console.log("  \x1b[90m[cache hit] system prompt unchanged\x1b[0m");
    return lastPrompt;
  }
  lastContextKey = key;
  lastPrompt = assembleSystemPrompt(context);

  const loaded = ["identity", "tools", "workspace"];
  if (context.memories) {
    loaded.push("memory");
  }
  console.log(`  \x1b[32m[assembled] sections: ${loaded.join(', ')}\x1b[0m`)
  return lastPrompt;
}

export function updateContext(context?: Context, messages?: MessageItem[]): Context {
  let memories = '';
  if (fs.existsSync(MEMORY_INDEX)) {
    const content = fs.readFileSync(MEMORY_INDEX, 'utf-8').trim();
    if (content) memories = content;
  }
  return {
    "enabled_tools": Object.keys(TOOL_HANDLERS),
    "workspace": CWD,
    "memories": memories,
  }
}