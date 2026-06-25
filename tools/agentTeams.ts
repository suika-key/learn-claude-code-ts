import path from "path"
import { CWD } from "../constant.ts"
import fs from 'fs';
import { runBash, runRead, runWrite } from "./base.ts";
import { getllmClient } from "../instance/llmClient.ts";
import { MODEL } from "../config.ts";
import type { MessageItem, ToolResultItem } from "../types.ts";
import { TOOLS } from "./toolDefinitions.ts";
import type Anthropic from "@anthropic-ai/sdk";
import type { Message } from "@anthropic-ai/sdk/resources";
import dayjs from "dayjs";
import { randomInt } from "crypto";
import { claimTask, completeTask, listOwnedTasks, listTasks, loadTask, runListTasks, scanUnclaimedTasks } from "./tasks.ts";
import { WORKTREES_DIR } from "./worktreeSystem.ts";

const MAILBOX_DIR = path.join(CWD, ".mailboxes");
if (!fs.existsSync(MAILBOX_DIR)) {
  fs.mkdirSync(MAILBOX_DIR, { recursive: true });
}

class MessageBus {
  send(fromAgent: string, toAgent: string, content: string, msgType: string = 'message', metadata?: Record<string, any>) {
    const msg = {
      from: fromAgent,
      to: toAgent,
      content,
      type: msgType,
      ts: Math.floor(Date.now() / 1000),
      metadata: metadata || {},
    }
    const inbox = path.join(MAILBOX_DIR, `${toAgent}.jsonl`);
    fs.appendFileSync(inbox, JSON.stringify(msg) + '\n');
    
    console.log(`  \x1b[33m[bus] ${fromAgent} → ${toAgent}: ${content.slice(0, 50)}\x1b[0m`)
  }

  readInbox(agent: string): any[] {
    const inbox = path.join(MAILBOX_DIR, `${agent}.jsonl`);
    if (!fs.existsSync(inbox)) return [];
    const content = fs.readFileSync(inbox, 'utf-8');
    const msgs = content
      .split('\n')
      .filter(line => line.trim())
      .map(line => JSON.parse(line));
    fs.unlinkSync(inbox);
    return msgs;
  }
}

const BUS = new MessageBus();

const activeTeammates: Record<string, boolean> = {};

interface ProtocolState {
  requestId: string;
  type: string;
  sender: string;
  target: string;
  status: string;
  payload: string;
  createdAt: number;
}

const pendingRequests: Map<string, ProtocolState> = new Map();
const IDLE_POLL_INTERVAL = 5;
const IDLE_TIMEOUT = 60;

function newRequestId(): string {
  return `req_${String(randomInt(0, 1000000)).padStart(6, '0')}`;
}

function matchResponse(responseType: string, requestId: string, approve: boolean) {
  const state = pendingRequests.get(requestId);
  if (!state) {
    console.log(`  \x1b[31m[protocol] unknown request_id: ${requestId}\x1b[0m`)
    return;
  }
  if (state.type === 'shutdown' && responseType !== 'shutdown_response') {
    console.log(`  \x1b[31m[protocol] type mismatch: expected shutdown_response, got ${responseType}\x1b[0m`)
    return;
  }
  if (state.type === 'plan_approval' && responseType !== 'plan_approval_response') {
    console.log(`  \x1b[31m[protocol] type mismatch: expected plan_approval_response, got ${responseType}\x1b[0m`)
    return;
  }
  if (state.status !== 'pending') {
    console.log(`  \x1b[33m[protocol] ${requestId} already ${state.status}, ignoring duplicate\x1b[0m`)
    return;
  }
  state.status = approve ? 'approved' : 'rejected';
  const icon = approve ? '✓' : '✗';
  const color = approve ? '32' : '31';
  console.log(`  \x1b[${color}m[protocol] ${state.type} ${icon} (${requestId}: ${state.status})\x1b[0m`)
}

export function consumeLeadInbox(routeProtocol: boolean = true): any[] {
  const msgs = BUS.readInbox('lead');
  if (!msgs.length) {
    return []
  }
  if (routeProtocol) {
    for (const msg of msgs) {
      const meta = msg.metadata || {};
      const reqId = meta.requestId || '';
      const msgType = msg.type || '';
      if (reqId && msgType.endsWith('_response')) {
        const approve = meta.approve || false;
        matchResponse(msgType, reqId, approve);
      }
    }
  }
  return msgs;
}

function teammateSubmitPlan(fromName: string, plan: string): string {
  const reqId = newRequestId();
  pendingRequests.set(reqId, {
    requestId: reqId,
    type: 'plan_approval',
    sender: fromName,
    target: 'lead',
    status: 'pending',
    payload: plan,
    createdAt: Date.now() / 1000
  });
  BUS.send(fromName, 'lead', plan, 'plan_approval_request', { requestId: reqId, });
  return `Plan submitted (${reqId}). Waiting for approval...`
}

export async function sleep(s: number) {
  return new Promise(resolve => {
    setTimeout(resolve, s * 1000);
  })
}

async function spawnTeammateThread(name: string, role: string, prompt: string): Promise<string> {
  if (name in activeTeammates) {
    return `Teammate '${name}' already exists`
  }

  const system = `
    You are '${name}', a ${role}. 
    Use tools to complete tasks. 
    You can list and claim tasks from the board. 
    If a task has a worktree, work in that directory.
  `;

  function handleInboxMessage(name: string, msg: Record<string, any>, messages: MessageItem[]): boolean {
    const msgType = msg.type || 'message';
    const meta = msg.metadata || {};
    const reqId = meta.requestId || '';

    if (msgType === 'shutdown_request') {
      BUS.send(name, 'lead', 'Shutting down gracefully.', 'shutdown_response', {
        requestId: reqId, approve: true
      });
      console.log(`  \x1b[35m[protocol] ${name} approved shutdown (${reqId})\x1b[0m`)
      return true;
    }
    if (msgType === 'plan_approval_response') {
      const approve = meta.approve || false;
      if (approve) {
        messages.push({ role: 'user', content: `[Plan approved] Proceed with the task.` })
      } else {
        messages.push({ role: 'user', content: `[Plan rejected] Feedback: ${msg['content']}` })
      }
    }
    return false;
  }

  async function run() {
    let wtCtx = { path: '' };

    function _wtCwd(): string | null {
      const p = wtCtx.path;
      return p ? p : null;
    }

    function _runClaimTask(input: { taskId: string }) {
      const { taskId } = input;
      const result = claimTask(taskId, name);
      if (result.includes('Claimed')) {
        const task = loadTask(taskId);
        if (task.worktree) {
          wtCtx.path = path.join(WORKTREES_DIR, task.worktree);
        } else {
          wtCtx.path = '';
        }
      }
      return result;
    }

    function _runCompleteTask(input: { taskId: string }) {
      const { taskId } = input;
      const result = completeTask(taskId);
      wtCtx.path = '';
      return result;
    }

    const messages: MessageItem[] = [{ role: 'user', content: prompt }];
    const subTools: Anthropic.Tool[] = [
      ...(TOOLS.slice(0, 3)),
      {
        name: 'send_message',
        description: 'Send message to another agent.',
        input_schema: {
          type: 'object',
          properties: {
            to: { type: 'string' },
            content: { type: 'string' }
          },
          required: ["to", "content"]
        }
      },
      {
        name: 'submit_plan',
        description: 'Submit a plan for Lead approval.',
        input_schema: {
          type: 'object',
          properties: {
            plan: { type: 'string' },
          },
          required: ["plan"]
        }
      },
      {
        name: 'list_tasks',
        description: 'List all tasks on the board.',
        input_schema: {
          type: 'object',
          properties: {
          },
          required: []
        }
      },
      {
        name: 'claim_task',
        description: 'Claim a pending task.',
        input_schema: {
          type: 'object',
          properties: {
            taskId: { type: 'string' },
            owner: { type: 'string' },
          },
          required: ["taskId", "owner"]
        }
      },
      {
        name: 'complete_task',
        description: 'Mark an in-progress task as completed.',
        input_schema: {
          type: 'object',
          properties: {
            taskId: { type: 'string' },
          },
          required: ["taskId"]
        }
      },
    ];
    const subHandlers: Record<string, Function> = {
      "bash": async (input: any) => await runBash({ ...input, cwd: _wtCwd() }),
      "read_file": (input: any) => runRead({ ...input, cwd: _wtCwd() }),
      "write_file": (input: any) => runWrite({ ...input, cwd: _wtCwd() }),
      send_message: (input: { to: string, content: string }) => {
        const { to, content } = input;
        BUS.send(name, to, content);
        return 'Sent';
      },
      submit_plan: (input: { plan: string }) => {
        const { plan } = input;
        return teammateSubmitPlan(name, plan)
      },
      list_tasks: runListTasks,
      claim_task: _runClaimTask,
      complete_task: _runCompleteTask,
    }

    while (true) {
      if (messages.length <= 3) {
        messages.unshift({ role: 'user', content: `<identity>You are '${name}', role: ${role}. Continue your work.</identity>` });
      }

      let shouldShutdown = false;
      for (let i = 0; i < 10; i++) {
        let inbox = BUS.readInbox(name);
        for (const msg of inbox) {
          const stopped = handleInboxMessage(name, msg, messages);
          if (stopped) {
            shouldShutdown = true;
            break;
          }
        }
        if (shouldShutdown) break;
        if (inbox.length && !shouldShutdown) {
          const nonProtocol = inbox.filter(m => m.type === 'message');
          if (nonProtocol.length) {
            messages.push({ role: 'user', content: `<inbox>${JSON.stringify(nonProtocol)}</inbox>` })
          }
        }

        let response;
        try {
          const client = getllmClient();
          response = await client.messages.create({
            model: MODEL!,
            system,
            messages: messages.slice(-20),
            tools: subTools,
            max_tokens: 8000
          })
        } catch (err) {
          break;
        }
        const response_ = response as Message;
        messages.push({ role: 'assistant', content: response_.content });
        if (response?.stop_reason !== 'tool_use') break;

        const results: ToolResultItem[] = [];
        for (const block of response_.content) {
          if (block.type === 'tool_use') {
            const input = block.input
            const handler = subHandlers[block.name];
            let output;
            if (handler) {
              const result = handler(input);
              if (result instanceof Promise) {
                output = await result;
              } else {
                output = result;
              }
            } else {
              output = `Unknown`;
            }
            results.push({
              type: 'tool_result',
              tool_use_id: block.id,
              content: output,
            })
          }
        }
        messages.push({ role: 'user', content: results })
      }

      if (shouldShutdown) break;
      const idleResult = await idlePoll(name, messages, name, role);
      if (idleResult === 'shutdown') break;
      if (idleResult === 'timeout') break;
    }

    fs.writeFileSync(path.join(CWD, 'logs', `teamMessages-${dayjs().format('YYYY-MM-DD_HH-mm-ss')}.json`), JSON.stringify(messages, null, 2), 'utf-8');

    let summary = 'Done.';
    for (const msg of [...messages].reverse()) {
      if (msg.role === 'assistant' && Array.isArray(msg.content)) {
        let foundText = false;
        for (const b of msg.content) {
          if (b !== null && typeof b === 'object' && 'type' in b && b.type === 'text') {
            summary = b.text;
            foundText = true;
            break;
          }
        }
        if (foundText) {
          break;
        }
      }
    }
    BUS.send(name, 'lead', summary, 'result');
    delete activeTeammates[name];
    console.log(`  \x1b[32m[teammate] ${name} finished\x1b[0m`);
  }

  activeTeammates[name] = true;
  run().catch(err => console.error(err));
  console.log(`  \x1b[36m[teammate] ${name} spawned as ${role}\x1b[0m`);
  return `Teammate '${name}' spawned as ${role} (autonomous)`
}

async function idlePoll(agentName: string, messages: MessageItem[], name: string, role?: string): Promise<string> {
  // 进入 idle 前先自检：内层 10 轮可能根本没把活做完，自己手里还有
  // in_progress 任务时，必须立刻回去继续，而不是干等 inbox / unclaimed。
  const mineBefore = listOwnedTasks(agentName);
  if (mineBefore.length) {
    const subjects = mineBefore.map(t => `${t.id} (${t.subject})`).join(', ');
    messages.push({
      role: 'user',
      content: `<resume>You still have ${mineBefore.length} in_progress task(s): ${subjects}. Continue working on them. Call complete_task when each is done.</resume>`
    });
    console.log(`  \x1b[36m[idle] ${name} resumes own in_progress: ${subjects}\x1b[0m`);
    return 'work';
  }

  for (let i = 0; i < Math.floor(IDLE_TIMEOUT / IDLE_POLL_INTERVAL); i++) {
    await sleep(IDLE_POLL_INTERVAL);

    const inbox = BUS.readInbox(agentName);
    if (inbox.length) {
      for (const msg of inbox) {
        if (msg.type === 'shutdown_request') {
          const reqId = (msg.metadata || {}).requestId || '';
          BUS.send(name, 'lead', 'Shutting down gracefully.', 'shutdown_response', { requestId: reqId, approve: true });
          console.log(`  \x1b[35m[protocol] ${name} approved shutdown in idle (${reqId})\x1b[0m`)
          return 'shutdown';
        }
      }

      messages.push({ role: 'user', content: `<inbox>${JSON.stringify(inbox)}</inbox>` });
      console.log(`  \x1b[36m[idle] ${name} found inbox messages\x1b[0m`)
      return 'work';
    }

    // 轮询期间也要再查一次：避免在循环内由于其他逻辑（如外部 LLM 错误回滚）
    // 又冒出 in_progress 任务时被错过。
    const mine = listOwnedTasks(agentName);
    if (mine.length) {
      const subjects = mine.map(t => `${t.id} (${t.subject})`).join(', ');
      messages.push({
        role: 'user',
        content: `<resume>You still have ${mine.length} in_progress task(s): ${subjects}. Continue.</resume>`
      });
      console.log(`  \x1b[36m[idle] ${name} resumes own in_progress: ${subjects}\x1b[0m`);
      return 'work';
    }

    // 只有当自己手上没活时，才考虑认领新的 unclaimed 任务，避免一个 agent
    // 把所有任务都包揽却做不完。
    const unclaimed = scanUnclaimedTasks();
    if (unclaimed.length) {
      const task = unclaimed[0]!;
      const result = claimTask(task.id, agentName);
      if (result.includes('Claimed')) {
        let wtInfo = "";
        if (task.worktree) {
          const wtPath = path.join(WORKTREES_DIR, task.worktree);
          wtInfo = `\nWork directory: ${wtPath}`
        }
        messages.push({ role: 'user', content: `<auto-claimed>Task ${task.id}: ${task.subject}${wtInfo}</auto-claimed>` });
        console.log(`  \x1b[32m[idle] ${name} auto-claimed: ${task['subject']}\x1b[0m`)
        return 'work';
      }
      console.log(`  \x1b[33m[idle] ${name} claim failed: ${result}\x1b[0m`)
    }
  }

  console.log(`  \x1b[31m[idle] ${name} timeout (${IDLE_TIMEOUT}s)\x1b[0m`);
  return "timeout";
}

export async function runSpawnTeammate(input: { name: string, role: string, prompt: string }): Promise<string> {
  const { name, role, prompt } = input;
  return await spawnTeammateThread(name, role, prompt);
}

export function runSendMessage(input: { to: string, content: string }): string {
  const { to, content } = input;
  BUS.send('lead', to, content);
  return `Sent to ${to}`;
}

export function runCheckInbox(): string {
  const msgs = consumeLeadInbox();
  if (!msgs.length) return "(inbox empty)";
  const lines = [];
  for (const m of msgs) {
    const meta = m.metadata || {};
    const reqId = meta.requestId || '';
    const tag = reqId ? ` [${m['type']} req:${reqId}]` : ` [${m['type']}]`
    lines.push(`  [${m['from']}]${tag} ${m['content'].slice(0, 200)}`)
  }
  return lines.join('\n');
}

export function runRequestShutdown(input: { teammate: string }): string {
  const { teammate } = input;
  const reqId = newRequestId();
  pendingRequests.set(reqId, {
    requestId: reqId,
    type: 'shutdown',
    sender: 'lead',
    target: teammate,
    status: 'pending',
    payload: '',
    createdAt: Date.now() / 1000
  });
  BUS.send("lead", teammate, 'Please shut down gracefully.', "shutdown_request", { requestId: reqId })
  console.log(`  \x1b[35m[protocol] shutdown_request → ${teammate} (${reqId})\x1b[0m`)
  return `Shutdown request sent to ${teammate} (req: ${reqId})`
}

export function runRequestPlan(input: { teammate: string, task: string }): string {
  const { teammate, task } = input;
  BUS.send('lead', teammate, `Please submit a plan for: ${task}`, 'message');
  return `Asked ${teammate} to submit a plan`
}

export function runReviewPlan(input: { requestId: string, approve: boolean, feedback: string }): string {
  const { requestId, approve, feedback = '' } = input;
  const state = pendingRequests.get(requestId);
  if (!state) {
    return `Request ${requestId} not found`;
  }
  if (state.status !== 'pending') {
    return `Request ${requestId} already ${state.status}`;
  }
  state.status = approve ? 'approved' : 'rejected';
  BUS.send('lead', state.sender, feedback || (approve ? 'Approved' : 'Rejected'), 'plan_approval_response', { requestId, approve })
  const icon = approve ? '✓' : '✗';
  console.log(`  \x1b[32m[protocol] plan ${icon} (${requestId})\x1b[0m`)
  return `Plan ${state.status} (${requestId})`;
}