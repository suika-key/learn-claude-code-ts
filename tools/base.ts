import { extractText, isPathInside } from "../utils/index.ts";
import { triggerHooks } from "../hooks/index.ts";
import type { MessageItem, ToolResultItem } from "../types.ts";
import { CWD } from "../constant.ts";
import { getllmClient } from "../instance/llmClient.ts";
import { MODEL } from "../config.ts";
import { exec } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from "path";
import { globSync } from 'glob';
import { TOOLS } from "./toolDefinitions.ts";

const SUB_TOOLS = TOOLS.slice(0, 5);

const SUB_HANDLERS: Record<string, Function> = {
  "bash": runBash,
  "read_file": runRead,
  "write_file": runWrite,
  "edit_file": runEdit,
  "glob": runGlob,
}

const SUB_SYSTEM = `
  You are a coding subagent at ${CWD}. 
  Complete the task, then return a concise final summary.  
  Do not spawn more agents.
`

const client = getllmClient();
const execAsync = promisify(exec);

export async function runBash(input: { command: string, cwd: string }): Promise<string> {
  const { command, cwd = null } = input;
  try {
    const { stderr, stdout } = await execAsync(command, {
      cwd: cwd || CWD,
      timeout: 120000,
      maxBuffer: 1024 * 1024 * 10,
    });
    const out = (stdout + stderr).trim();
    return out.slice(0, 50000) || "(no output)";
  } catch (error: any) {
    if (error.killed && error.signal === 'SIGTERM') {
      return 'Error: Timeout (120s)';
    }
    if (error.code === 'ENOENT') {
      return `Error: Command not found: ${error.path}`;
    }
    return `Error: ${error.message || String(error)}`;
  }
}

export function safePath(p: string, cwd: string | null = null): string {
  const base = cwd || CWD;
  const resolvedPath = path.resolve(base, p);
  // 检查路径是否在工作目录内（防止路径遍历）
  // 在 Windows 上，路径比较需要统一大小写
  const isInside = isPathInside(resolvedPath, base);
  if (!isInside) {
    throw new Error(`Path escapes workspace: ${p}`);
  }
  
  return resolvedPath;
}

export function runRead(input: { filePath: string, limit: number | null, cwd: string }): string {
  const { filePath, limit = null, cwd = null } = input;
  try {
    const safePathStr = safePath(filePath, cwd);
    const content = fs.readFileSync(safePathStr, 'utf-8');
    const lines = content.split(/\r?\n/);

    if (limit !== undefined && limit !== null && limit < lines.length) {
      const truncated = lines.slice(0, limit);
      truncated.push(`... (${lines.length - limit} more lines)`);
      return truncated.join('\n');
    }

    return lines.join('\n');
  } catch (error: any) {
    return `Error: ${error.message || String(error)}`;
  }
}

export function runWrite(input: { filePath: string, content: string, cwd: string }): string {
  const { filePath, content, cwd = null } = input;
  try {
    const safePathStr = safePath(filePath, cwd);
    const parentDir = path.dirname(safePathStr);

    if (!fs.existsSync(parentDir)) {
      fs.mkdirSync(parentDir, { recursive: true })
    }

    fs.writeFileSync(safePathStr, content, 'utf-8');

    const byteLength = Buffer.byteLength(content, 'utf-8');

    return `Wrote ${byteLength} bytes to ${filePath}`;
  } catch (error: any) {
    return `Error: ${error.message || String(error)}`;
  }
}

export function runEdit(input: { filePath: string, oldText: string, newText: string }): string {
  const { filePath, oldText, newText } = input;
  try {
    const safePathStr = safePath(filePath);
    const text = fs.readFileSync(safePathStr, 'utf-8');
    if (!text.includes(oldText)) {
      return `Error: text not found in ${filePath}`;
    }
    fs.writeFileSync(safePathStr, text.replace(oldText, newText), 'utf-8');
    return `Edited ${filePath}`;
  } catch (error: any) {
    return `Error: ${error}`;
  }
}

export function runGlob(input: { pattern: string }): string {
  const { pattern } = input;
  try {
    const matches = globSync(pattern, {
      cwd: CWD,
    });
    if (matches.length === 0) return '(no matches)';

    const safeMatches: string[] = [];
    for(const match of matches) {
      const resolvedPath = path.resolve(CWD, match);
      if (isPathInside(resolvedPath, CWD)) {
        safeMatches.push(match);
      }
    }

    // 如果安全检查后没有结果
    if (safeMatches.length === 0) {
      return '(no matches)';
    }

    return safeMatches.join('\n');
  } catch (error: any) {
    return `Error: ${error.message || String(error)}`;
  }
}

export function normalizeTodos(todos: string | any[]) {
  if (typeof todos === 'string') {
    try {
      todos = JSON.parse(todos);
    } catch (err) {
      return [null, "Error: todos must be a list or JSON array string"];
    }
  }
  if (!Array.isArray(todos)) {
    return [null, "Error: todos must be a list"];
  }
  for (const [i, t] of Object.entries(todos)) {
    if (typeof t !== 'object' || t === null || Array.isArray(t)) {
      return [null, `Error: todos[${i}] must be an object`]
    }
    if (!('content' in t) || !('status' in t)) {
      return [null, `Error: todos[${i}] missing 'content' or 'status'`]
    }
    if (!['pending', 'in_progress', 'completed'].includes(t.status)) {
      return [null, `Error: todos[${i}] has invalid status '${t['status']}'`]
    }
  }
  return [todos, null];
}

export function runTodoWrite(input: { todos: any[] }): string {
  const { todos } = input;
  let CURRENT_TODOS: Array<Record<string, any>> = [];
  const [todos_, error] = normalizeTodos(todos);
  if (error) return error as string;
  CURRENT_TODOS = todos_ as any[];
  const lines = ["\n\x1b[33m## Current Tasks\x1b[0m"];
  for (const t of CURRENT_TODOS) {
    const statusMap = {"pending": " ", "in_progress": "\x1b[36m▸\x1b[0m", "completed": "\x1b[32m✓\x1b[0m"};
    const status = t.status as keyof typeof statusMap;
    const icon = statusMap[status];
    lines.push(`  [${icon}] ${t.content}`);
  }
  console.log(lines.join('\n'));
  return `Updated ${CURRENT_TODOS.length} tasks`;
}

export async function spawnSubagent(input: { description: string }): Promise<string> {
  const { description } = input;
  console.log(`\n\x1b[35m[Subagent spawned]\x1b[0m`);
  const messages = [{ role: 'user', content: description }] as MessageItem[];

  for (let i = 0; i < 30; i++) {
    const response = await client.messages.create({
      model: MODEL!,
      system: SUB_SYSTEM,
      messages,
      tools: SUB_TOOLS,
      max_tokens: 8000
    });
    messages.push({ role: 'assistant', content: response.content });

    if (response.stop_reason !== 'tool_use') break;

    const results: ToolResultItem[] = [];
    for (const block of response.content) {
      if (block.type === 'tool_use') {
        const blocked = await triggerHooks('PreToolUse', block);
        if (blocked) {
          results.push({
            type: 'tool_result',
            tool_use_id: block.id,
            content: blocked
          });
          continue;
        }
        const input = block.input;
        const handler = SUB_HANDLERS[block.name];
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
        console.log(`  \x1b[90m[sub] ${block.name}: ${String(output).slice(0, 100)}\x1b[0m`)
        results.push({
          type: 'tool_result',
          tool_use_id: block.id,
          content: output,
        })
      }
    }

    messages.push({ role: 'user', content: results });
  }

  let result = extractText(messages[messages.length - 1]?.content);
  if (!result) {
    const newMessages = [...messages].reverse();
    for (const msg of newMessages) {
      if (msg.role === 'assistant') {
        result = extractText(msg.content);
        if (result) break;
      }
    }
    if (!result) {
      result = "Subagent stopped after 30 turns without final answer.";
    }
  }
  console.log(`\x1b[35m[Subagent done] ${result}\x1b[0m`);
  return result;
}