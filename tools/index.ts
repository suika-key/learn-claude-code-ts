import { loadSkill } from "./skills.ts";
import { runClaimTask, runCompleteTask, runCreateTask, runGetTask, runListTasks } from "./tasks.ts";
import { runCancelCron, runListCrons, runScheduleCron } from "./crons.ts";
import { runBash, runEdit, runGlob, runRead, runTodoWrite, runWrite, spawnSubagent } from "./base.ts";
import { runCheckInbox, runRequestPlan, runRequestShutdown, runReviewPlan, runSendMessage, runSpawnTeammate, sleep } from "./agentTeams.ts";
import { runCreateWorktree, runKeepWorktree, runRemoveWorktree } from "./worktreeSystem.ts";
import { TOOLS } from "./toolDefinitions.ts";
import { mcpClients, normalizeMcpName, runConnectMcp } from "./mcpSystem.ts";
import type Anthropic from "@anthropic-ai/sdk";

export { TOOLS };

export const TOOL_HANDLERS: Record<string, Function> = {
  "bash": runBash,
  "read_file": runRead,
  "write_file": runWrite,
  "edit_file": runEdit,
  "glob": runGlob,
  "todo_write": runTodoWrite,
  "load_skill": loadSkill,
  "task": spawnSubagent,
  "create_task": runCreateTask,
  "list_tasks": runListTasks,
  "get_task": runGetTask, 
  "claim_task": runClaimTask,
  "complete_task": runCompleteTask,
  "schedule_cron": runScheduleCron,
  "list_crons": runListCrons,
  "cancel_cron": runCancelCron,
  "spawn_teammate": runSpawnTeammate,
  "send_message": runSendMessage,
  "check_inbox": runCheckInbox,
  "request_shutdown": runRequestShutdown,
  "request_plan": runRequestPlan,
  "review_plan": runReviewPlan,
  "sleep": async (input: { s: number }) => {
    const { s } = input;
    await sleep(s);
    return `已挂起 ${s}秒`;
  },
  "create_worktree": runCreateWorktree,
  "remove_worktree": runRemoveWorktree,
  "keep_worktree": runKeepWorktree,
  "connect_mcp": runConnectMcp,
}

export function assembleToolPool(): [Anthropic.Tool[], Record<string, any>] {
  const tools = [...TOOLS];
  const handlers = { ...TOOL_HANDLERS };
  for (const [serverName, mcpClient] of Object.entries(mcpClients)) {
    const safeServer = normalizeMcpName(serverName);
    for (const toolDef of mcpClient.tools) {
      const safeTool = normalizeMcpName(toolDef.name);
      const prefixed = `mcp__${safeServer}__${safeTool}`;
      tools.push({
        name: prefixed,
        description: toolDef.description || '',
        input_schema: toolDef.inputSchema || {},
      });
      handlers[prefixed] = (input: any) => mcpClient.callTool(toolDef.name, input); 
    }
  }
  return [tools, handlers];
}