import path from "path";
import type { MessageItem } from "../types.ts";
import { CWD } from "../constant.ts";
import fs from 'fs';
import { MODEL } from "../config.ts";
import { getllmClient } from "../instance/llmClient.ts";

// 上下文压缩
const KEEP_RECENT = 3;
const PERSIST_THRESHOLD = 30000;
const TRANSCRIPT_DIR = path.resolve(CWD, '.transcripts');
const TOOL_RESULTS_DIR = path.resolve(CWD, '.task_outputs', 'tool-results');
const client = getllmClient();

function blockType(block: any) {
  if (block && typeof block === 'object' && !Array.isArray(block)) {
    if ('type' in block) {
      return block.type || null;
    }
  }
  return null;
}

function messageHasToolUse(msg: MessageItem) {
  if (msg.role !== 'assistant') {
    return false;
  }
  const content = msg.content;
  if (!Array.isArray(content)) {
    return false;
  }
  return content.some(block => blockType(block) === 'tool_use');
}

function isToolResultMessage(msg: MessageItem) {
  if (msg.role !== 'user') {
    return false;
  }
  const content = msg.content;
  if (!Array.isArray(content)) {
    return false;
  }
  return content.some(block => blockType(block) === 'tool_result');
}

// 中间压缩 
export function snipCompact(messages: MessageItem[], maxMessages: number = 50) {
  if (messages.length <= maxMessages) {
    return messages;
  }
  const keepHead = 3, keepTail = maxMessages - 3;
  let headEnd = keepHead, tailStart = messages.length - keepTail;
  if (headEnd > 0 && messageHasToolUse(messages[headEnd - 1]!)) {
    while (headEnd < messages.length && isToolResultMessage(messages[headEnd]!)) {
      headEnd += 1;
    }
  }
  if (tailStart > 0 && tailStart < messages.length
    && isToolResultMessage(messages[tailStart]!)
    && messageHasToolUse(messages[tailStart - 1]!)
  ) {
    tailStart -= 1;
  }
  if (headEnd >= tailStart) {
    return messages;
  }
  const snipped = tailStart - headEnd;
  return messages.splice(0, headEnd).concat([
    { role: 'user', content: `[snipped ${snipped} messages]` }
  ]).concat(messages.slice(tailStart));
}

function collectToolResults(messages: MessageItem[]) {
  const blocks = [];
  for (const [mi, msg] of Object.entries(messages)) {
    if (msg.role !== 'user' || !Array.isArray(msg.content)) {
      continue;
    }
    for (const [bi, block] of Object.entries(msg.content)) {
      if (blockType(block) === 'tool_result') {
        blocks.push([mi, bi, block]);
      }
    }
  }
  return blocks;
}

export function microCompact(messages: MessageItem[]) {
  const toolResults = collectToolResults(messages);
  if (toolResults.length <= KEEP_RECENT) {
    return messages;
  }
  for (const [,, block] of toolResults.slice(0, toolResults.length - KEEP_RECENT)) {
    const block_ = (block as Record<string, any>);
    const content = block_.content || '';
    if (content.length > 120) {
      block_.content = "[Earlier tool result compacted. Re-run if needed.]";
    }
  }
  return messages;
}

function persistLargeOutput(toolUseId: string, output: string) {
  if (output.length <= PERSIST_THRESHOLD) return output;
  if (!fs.existsSync(TOOL_RESULTS_DIR)) {
    fs.mkdirSync(TOOL_RESULTS_DIR, { recursive: true });
  }
  const filePath = path.join(TOOL_RESULTS_DIR, `${toolUseId}.txt`);
  if (!fs.existsSync(filePath)) {
    fs.writeFileSync(filePath, output, 'utf-8');
  }
  return `<persisted-output>\nFull output: ${filePath}\nPreview:\n${output.slice(0, 2000)}\n</persisted-output>`
}

export function toolResultBudget(messages: MessageItem[], maxBytes: number = 200000) {
  const last = messages ? messages[messages.length - 1] : null;
  if (!last || last.role !== 'user' || !Array.isArray(last.content)) {
    return messages;
  }
  const blocks: [number, Record<string, any>][] = [];
  for (let i = 0; i < last.content.length; i++) {
    const b = last.content[i];
    if (blockType(b) === 'tool_result') {
      blocks.push([i, b!]);
    }
  }
  let total = blocks.reduce((sum, [, b]) => {
    return sum + b.content.length;
  }, 0);
  if (total <= maxBytes) {
    return messages;
  }
  const ranked = [...blocks].sort((a, b) => {
    const lenA = String(a[1].content ?? '').length;
    const lenB = String(b[1].content ?? '').length;
    return lenB - lenA; // 降序排列
  });
  for (const [, block] of ranked) {
    if (total <= maxBytes) break;
    const bContent = block.content;
    if (bContent.length <= PERSIST_THRESHOLD) continue;
    const tid = block.tool_use_id || 'unknown';
    block.content = persistLargeOutput(tid, bContent);
    total = total - bContent.length + block.content.length;
  }
  return messages;
}

function writeTranscript(messages: MessageItem[]) {
  if (!fs.existsSync(TRANSCRIPT_DIR)) {
    fs.mkdirSync(TRANSCRIPT_DIR, { recursive: true });
  }
  const filePath = path.join(TRANSCRIPT_DIR, `transcript_${Math.floor(Date.now() / 1000)}.jsonl`)
  const lines = messages.map(msg => JSON.stringify(msg) + '\n');
  fs.writeFileSync(filePath, lines.join(''));

  return filePath;
}

async function summarizeHistory(messages: MessageItem[]) {
  const conversation = JSON.stringify(messages).slice(0, 80000);
  const prompt = `
    Summarize this coding-agent conversation so work can continue.
    Preserve: 1. current goal, 2. key findings/decisions, 3. files read/changed, 4. remaining work, 5. user constraints.
    Be compact but concrete. 
    ${conversation}
  `;
  const response = await client.messages.create({
    model: MODEL!,
    messages: [{ role: 'user', content: prompt }],
    max_tokens: 2000
  });
  const summary = response.content.map(block => {
    if (block.type === 'text' && 'text' in block) {
      return block.text;
    }
    return '';
  }).filter(text => text.trim())
  .join('\n').trim();
  return summary || '(empty summary)';
}

export async function compactHistory(messages: MessageItem[]) {
  const transcriptPath = writeTranscript(messages);
  console.log(`[transcript saved: ${transcriptPath}]`);
  const summary = await summarizeHistory(messages);
  return [{ role: 'user', content: `[Compacted]\n\n${summary}` }] as MessageItem[];
}

export async function reactiveCompact(messages: MessageItem[]) {
  writeTranscript(messages);
  const summary = await summarizeHistory(messages);
  let tailStart = Math.max(0, messages.length - 5);
  if (tailStart > 0 && tailStart < messages.length &&
    isToolResultMessage(messages[tailStart]!) &&
    messageHasToolUse(messages[tailStart - 1]!)
  ) {
    tailStart -= 1;
  }
  return [{ role: 'user', content: `[Reactive compact]\n\n${summary}` }, ...messages.slice(tailStart)] as MessageItem[];
}