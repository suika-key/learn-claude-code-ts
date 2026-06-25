import path from "path";
import type { MessageItem } from "../types.ts";
import { CWD } from "../constant.ts";
import { isPathInside } from "../utils/index.ts";
import { getReadline } from "../instance/rl.ts";

const HOOKS: Record<string, Array<Function>> = {"UserPromptSubmit": [], "PreToolUse": [], "PostToolUse": [], "Stop": []}
const DENY_LIST = ["rm -rf /", "sudo", "shutdown", "reboot", "mkfs", "dd if=", "> /dev/sda"];
const DESTRUCTIVE = ["rm ", "> /etc/", "chmod 777"];
const rl = getReadline();

function registerHook(event: string, callback: Function) {
  HOOKS[event]?.push(callback);
}

export async function triggerHooks(event: string, ...args: any[]) {
  const callbacks = HOOKS[event] || [];
  for (const callback of callbacks) {
    const result = await callback(...args);
    if (result !== null && result !== undefined) {
      return result;
    }
  }
  return null;
}

async function permissionHook(block: Record<string, any>) {
  if (block.name === 'bash') {
    const command = block.input.command || '';
    for (const pattern of DENY_LIST) {
      if (command.includes(pattern)) {
        console.log(`\n\x1b[31m⛔ Blocked: '${pattern}'\x1b[0m`)
        return "Permission denied by deny list"
      }
    }
    for (const kw of DESTRUCTIVE) {
      if (command.includes(kw)) {
        console.log(`\n\x1b[33m⚠  Potentially destructive command\x1b[0m`);
        console.log(`   Tool: ${block.name}(${JSON.stringify(block.input)})`);
        const choice = await new Promise((resolve) => {
          rl.question('   Allow? [y/N] ', (answer) => {
            resolve(answer.trim().toLowerCase());
          });
        });
        if (choice !== 'y' && choice !== 'yes') {
          return "Permission denied by user";
        }
      }
    }
  }
  if (block.name === 'write_file' || block.name === 'edit_file') {
    const filePath = block.input.filePath || '';
    const resolved = path.resolve(CWD, filePath);
    if (!isPathInside(resolved, CWD)) {
      console.log(`\n\x1b[33m⚠  Writing outside workspace\x1b[0m`);
      console.log(`   Tool: ${block.name}(${JSON.stringify(block.input)})`);
      const choice = await new Promise((resolve) => {
        rl.question('   Allow? [y/N] ', (answer) => {
          resolve(answer.trim().toLowerCase());
        });
      });
      if (choice !== 'y' && choice !== 'yes') {
        return "Permission denied by user";
      }
    }
  }

  return null;
}

function logHook(block: Record<string, any>) {
  const values = Object.values(block.input);
  const argsPreview = JSON.stringify(values.slice(0, 2)).slice(0, 60);
  console.log(`\x1b[90m[HOOK] ${block.name}(${argsPreview})\x1b[0m`)
  return null;
}

function largeOutputHook(block: Record<string, any>, output: any) {
  const strLen = String(output).length;
  if (strLen > 100000) {
    console.log(`\x1b[33m[HOOK] ⚠ Large output from ${block.name}: ${strLen} chars\x1b[0m`);
  }
  return null;
}

function contextInjectHook(query: string) {
  console.log(`\x1b[90m[HOOK] UserPromptSubmit: working in ${CWD}\x1b[0m`);
  return null;
}

function summaryHook(messages: MessageItem[]) {
  // 统计 tool_result 类型的工具调用
  let toolCount = 0;

  for (const msg of messages) {
    const content = msg.content;
    
    // 检查 content 是否为数组
    if (Array.isArray(content)) {
      for (const block of content) {
        // 检查 block 是否为对象且 type 为 "tool_result"
        if (typeof block === 'object' && block !== null && block.type === 'tool_result') {
          toolCount++;
        }
      }
    }
  }

  // 灰色输出统计信息
  console.log(`\x1b[90m[HOOK] Stop: session used ${toolCount} tool calls\x1b[0m`);
  
  return null;
}

export function registerAllHook() {
  registerHook("UserPromptSubmit", contextInjectHook);
  registerHook("PreToolUse", permissionHook);
  registerHook("PreToolUse", logHook);
  registerHook("PostToolUse", largeOutputHook);
  registerHook("Stop", summaryHook);
}