import fs from 'fs';
import path from 'path';
import dayjs from 'dayjs';
import { CWD } from './constant.ts';
import type { MessageItem, ToolResultItem } from './types.ts';
import { closeReadline, getReadline } from './instance/rl.ts';
import { registerAllHook, triggerHooks } from './hooks/index.ts';
import { listSkills, scanSkills } from './tools/skills.ts';
import { consolidateMemories, extractMemories, loadMemories, readMemoryIndex } from './memory/index.ts';
import { compactHistory, microCompact, reactiveCompact, snipCompact, toolResultBudget } from './contextCompact/index.ts';
import { getllmClient } from './instance/llmClient.ts';
import { assembleToolPool } from './tools/index.ts';
import { getSystemPrompt, updateContext } from './systemPrompt/index.ts';
import { isPromptTooLongError, recoveryState, withRetry } from './errorRecovery/index.ts';
import type { Message } from '@anthropic-ai/sdk/resources';
import { collectBackgroundResults, shouldRunBackground, startBackgroundTask } from './tools/backgroundTasks.ts';
import { consumeCronQueue, cronSchedulerLoop, hasCronQueue, loadDurableJobs, stopCronScheduler } from './tools/crons.ts';
import { Mutex } from 'async-mutex';
import { consumeLeadInbox } from './tools/agentTeams.ts';

function buildSystem(): string {
  const catalog = listSkills();
  const index = readMemoryIndex();
  const memoriesSection = index ? `\nMemories available:\n${index}` : '';
  return `
    You are a coding agent at ${CWD}. 
    Skills available:\n${catalog}
    Use load_skill to get full details when needed.
    ${memoriesSection}
    Relevant memories are injected below. Respect user preferences from memory.
    When the user says 'remember' or expresses a clear preference, extract it as a memory.
  `
}

function estimateSize(msgs: any) {
  return JSON.stringify(msgs).length;
}

const MAX_REACTIVE_RETRIES = 1;
const CONTEXT_LIMIT = 50000;
const client = getllmClient();
const ESCALATED_MAX_TOKENS = 64000
const DEFAULT_MAX_TOKENS = 8000
const MAX_RECOVERY_RETRIES = 3
const CONTINUATION_PROMPT = `
  Output token limit hit. Resume directly — no apology, no recap. Pick up mid-thought.
`

async function agentLoop(messages: MessageItem[], context: Record<string, any>) {
  let roundsSinceTodo = 0;
  const memoriesContent = await loadMemories(messages);
  const memoryTurn = messages && typeof messages[messages.length - 1]!.content === 'string' ? messages.length - 1 : null;
  // const SYSTEM = buildSystem();
  let [tools, handlers] = assembleToolPool();
  let SYSTEM = getSystemPrompt(context);
  let max_tokens = DEFAULT_MAX_TOKENS;
  const state = recoveryState;
  while(true) {
    fs.writeFileSync(path.join(CWD, 'logs', `messages-${dayjs().format('YYYY-MM-DD_HH-mm-ss')}.json`), JSON.stringify(messages, null, 2), 'utf-8');

    const preCompress = [...messages];

    toolResultBudget(messages);
    const newMessages = snipCompact(messages);
    messages.splice(0, messages.length, ...newMessages);
    microCompact(messages);

    if (estimateSize(messages) > CONTEXT_LIMIT) {
      console.log("[auto compact]");
      messages.splice(0, messages.length, ...(await compactHistory(messages)));
    }

    const fired = await consumeCronQueue();
    for (const job of fired) {
      messages.push({ role: 'user', content: `[Scheduled] ${job.prompt}` });
      console.log(`  \x1b[35m[inject cron] ${job.prompt.slice(0, 50)}\x1b[0m`)
    }

    // writeTodos
    if (roundsSinceTodo >= 3 && messages) {
      messages.push({
        role: 'user',
        content: '<reminder>Update your todos.</reminder>'
      });
      roundsSinceTodo = 0;
    }
    let _response;
    try {
      let requestMessages = messages;
      if (memoriesContent && memoryTurn !== null && memoryTurn < messages.length) {
        requestMessages = [...messages];
        requestMessages[memoryTurn] = {
          ...messages[memoryTurn],
          content: memoriesContent + '\n\n' + messages[memoryTurn]?.content
        } as MessageItem;
      }
      _response = await withRetry(() => (
        client.messages.create({
          model: state.currentModel!,
          system: SYSTEM,
          messages: requestMessages,
          tools,
          max_tokens,
        })
      ), state)
    } catch (err) {
      const error = err as Error;
      // 检查是否为 token 相关错误
      if (isPromptTooLongError(error)) {
        if (!state.hasAttemptedReactiveCompact) {
          console.log('[reactive compact]');
          messages.splice(0, messages.length, ...(await reactiveCompact(messages)));
          continue; // 重试
        }
        console.log(`  \x1b[31m[unrecoverable] still too long after compact\x1b[0m`)
        messages.push({
          role: "assistant",
          content: [{
            type: "text",
            text: "[Error] Context too large, cannot continue."
          }]
        })
        return;
      }

      const name = error.name;
      console.log(`"  \x1b[31m[unrecoverable] ${name}: ${error.message.slice(0, 100)}\x1b[0m"`)
      messages.push({
        role: 'assistant',
        content: [{
          type: 'text',
          text: `[Error] ${name}: ${error.message.slice(0, 200)}}`
        }]
      })
      
      return;
    }
    
    const response = _response as Message;

    if (response.stop_reason === 'max_tokens') {
      if (!state.hasEscalated) {
        max_tokens = ESCALATED_MAX_TOKENS;
        state.hasEscalated = true;
        console.log(`  \x1b[33m[max_tokens] escalating ${DEFAULT_MAX_TOKENS} -> ${ESCALATED_MAX_TOKENS}\x1b[0m`)
        continue;
      }
      messages.push({ role: 'assistant', content: response.content });
      if (state.recoveryCount < MAX_REACTIVE_RETRIES) {
        messages.push({ role: 'user', content: CONTINUATION_PROMPT });
        state.recoveryCount += 1;
        console.log(`  \x1b[33m[max_tokens] continuation ${state.recoveryCount}/${MAX_RECOVERY_RETRIES}\x1b[0m`)
        continue;
      }
      console.log(`  \x1b[31m[max_tokens] recovery limit reached\x1b[0m`);
      return;
    }
    
    messages.push({ role: 'assistant', content: response.content });

    if (response.stop_reason !== 'tool_use') {
      await extractMemories(preCompress);
      await consolidateMemories();
      const force = await triggerHooks('Stop', messages);
      if (force) {
        messages.push({ role: 'user', content: force });
        continue;
      }
      return
    }

    roundsSinceTodo += 1;

    const results: ToolResultItem[] = [];
    for (const block of response.content) {
      if (block.type === 'tool_use') {
        const input = block.input as any;
        console.log(`\x1b[33m$ ${block.name}\x1b[0m`);
        console.log(input)

        if (block.name === 'compact') {
          messages.splice(0, messages.length, ...(await compactHistory(messages)));
          results.push({
            type: 'tool_result',
            tool_use_id: block.id,
            content: "[Compacted. Conversation history has been summarized.]",
          });
          break;
        }

        const blocked = await triggerHooks('PreToolUse', block);
        if (blocked) {
          results.push({
            type: 'tool_result',
            tool_use_id: block.id,
            content: blocked,
          });
          continue;
        }

        if (shouldRunBackground(block.name, input)) {
          const bgId = startBackgroundTask(block);
          results.push({
            type: 'tool_result',
            tool_use_id: block.id,
            content: `
              [Background task ${bgId} started] 
              Command: ${input.command || ''}. 
              Result will be available when complete.
            `
          })
        } else {
          const handler = handlers[block.name];
          let output;
          if (handler) {
            const result = handler(input);
            if (result instanceof Promise) {
              output = await result;
            } else {
              output = result;
            }
          } else {
            output = `Unknown: ${block.name}`;
          }
          triggerHooks('PostToolUse', block, output);
          console.log(output.slice(0, 200));
          if (block.name === 'todo_write') {
            roundsSinceTodo = 0;
          }

          results.push({
            type: 'tool_result',
            tool_use_id: block.id,
            content: output,
          })
        }
      }
    }

    const userContent = [...results];
    const bgNotifications = collectBackgroundResults();
    if (bgNotifications.length) {
      bgNotifications.forEach(notif => {
        userContent.push({ type: 'text', text: notif });
      })
      console.log(`  \x1b[32m[inject] ${bgNotifications.length} background notification(s)\x1b[0m`)
    }

    messages.push({ role: 'user', content: userContent });

    [tools, handlers] = assembleToolPool();
    context = updateContext(context, messages);
    SYSTEM = getSystemPrompt(context);
  }
}

const rl = getReadline();
let sessionHistory: MessageItem[] = [];
let sessionContext = updateContext({}, []);
const agentLock = new Mutex();

function printLatestAssistantText(messages: any[]): void {
  if (messages.length === 0) {
    return;
  }
  
  const msg = messages[messages.length - 1];
  if (typeof msg !== 'object' || msg === null || msg.role !== 'assistant') {
    return;
  }
  
  const content = msg.content;
  if (typeof content === 'string') {
    console.log(content);
    return;
  }
  
  if (Array.isArray(content)) {
    for (const block of content) {
      if (block.type === 'text') {
        console.log(block.text || '');
      }
    }
  }
}

async function runAgentTurnLocked(userQuery: string | null = null) {
  if (userQuery !== null) {
    sessionHistory.push({ role: 'user', content: userQuery })
  }
  await agentLoop(sessionHistory, sessionContext);
  sessionContext = updateContext(sessionContext, sessionHistory);
  printLatestAssistantText(sessionHistory);

  const inboxMsgs = consumeLeadInbox();
  if (inboxMsgs.length) {
    const inboxText = inboxMsgs.map(m => `From ${m['from']}: ${m['content'].slice(0, 200)}`).join('\n')
    sessionHistory.push({ role: 'user', content: `[Inbox]\n${inboxText}` })
    console.log(`\n\x1b[33m[Inbox: ${inboxText.length} messages injected]\x1b[0m`)
  }

  console.log();
}

let queueTimer: NodeJS.Timeout;

async function queueProcessorLoop() {
  async function tick() {
    if (await hasCronQueue()) {
      const release = await agentLock.acquire();
      try {
        if (await hasCronQueue()) {
          console.log(`\n  \x1b[35m[queue processor] delivering scheduled work\x1b[0m`)
          await runAgentTurnLocked();
        }
      } finally {
        release();
      }
    }

    queueTimer = setTimeout(tick, 200);
  }
  
  await tick();
}

function stopQueueProcessor() {
  clearTimeout(queueTimer);
}

async function main() {
  console.log('输入问题，回车发送。输入 q 退出。\n');

  // 注册hooks
  registerAllHook();

  scanSkills();

  const cleanup = () => {
    fs.writeFileSync(path.join(CWD, 'logs', `messages-${dayjs().format('YYYY-MM-DD_HH-mm-ss')}.json`), JSON.stringify(sessionHistory, null, 2), 'utf-8');
    console.log('\nExiting...');
    stopCronScheduler();
    stopQueueProcessor();
    closeReadline();
    process.exit(0);
  }

  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);

  const promptUser = () => {
    rl.question('\x1b[36ms01 >> \x1b[0m', async (query) => {
      const trimmed = query.trim().toLowerCase();

      if (['q', 'exit', ''].includes(trimmed)) {
        cleanup();
        return;
      }
      triggerHooks('UserPromptSubmit', query);

      const release = await agentLock.acquire();
      try {
        await runAgentTurnLocked(query);
      } catch (error) {
        console.error('Error:', error);
      } finally {
        release();
      }

      promptUser();
    });
  }

  const logsFilePath = path.join(CWD, 'logs');
  if (!fs.existsSync(logsFilePath)) {
    fs.mkdirSync(logsFilePath, {recursive: true});
  }

  loadDurableJobs();
  cronSchedulerLoop().catch(err => 
    console.error(`  \x1b[31m[cron] scheduler crashed:\x1b[0m`, err)
  );;
  console.log(`  \x1b[35m[cron] scheduler thread started\x1b[0m`);

  queueProcessorLoop().catch(err => 
    console.error(`  \x1b[31m[queue processor] crashed:\x1b[0m`, err)
  );;

  promptUser();
}


main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});

