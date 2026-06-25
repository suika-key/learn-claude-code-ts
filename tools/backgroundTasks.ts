import { CWD } from "../constant.ts";
import { exec } from 'child_process';

interface BackgroundTask {
  tool_use_id: string;
  command: string;
  status: 'running' | 'completed';
  thread?: any;
  startTime: number;
}

let bgCounter = 0;
const backgroundTasks: Map<string, BackgroundTask> = new Map();
const backgroundResults: Map<string, string> = new Map();

function isSlowOperation(toolName: string, toolInput: Record<string, any>): boolean {
  if (toolName !== 'bash') {
    return false;
  }
  const cmd = (toolInput.command || '').toLowerCase();
  const slowKeywords = ["install", "build", "test", "deploy", "compile",
    "docker build", "pip install", "npm install",
    "cargo build", "pytest", "make"];
  return slowKeywords.some(kw => cmd.includes(kw));
}

export function shouldRunBackground(toolName: string, toolInput: any): boolean {
  if (toolInput['run_in_background']) {
    return true;
  }
  return isSlowOperation(toolName, toolInput);
} 

export function startBackgroundTask(block: any): string {
  bgCounter += 1;
  const bgId = `bg_${String(bgCounter).padStart(4, '0')}`;
  const cmd = block.input.command || block.name;

  backgroundTasks.set(bgId, {
    tool_use_id: block.id,
    command: cmd,
    status: 'running',
    startTime: Date.now(),
  })

  console.log(`  \x1b[33m[background] dispatched ${bgId}: ${cmd.slice(0, 40)}\x1b[0m`);

  exec(cmd, {
    cwd: CWD,
    timeout: 120000,
    maxBuffer: 50000 * 1024,
  }, (error, stdout, stderr) => {
    const output = (stdout + stderr).trim();

    if (error) {
      backgroundTasks.get(bgId)!.status = 'completed';
      if (error.killed) {
        backgroundResults.set(bgId, 'Error: Timeout (120s)');
      } else {
        backgroundResults.set(bgId, `Error: ${error.message}\n${output}`);
      }
      console.log(`  \x1b[31m[background error] ${bgId}: ${error.message}\x1b[0m`);
    } else {
      backgroundTasks.get(bgId)!.status = 'completed';
      backgroundResults.set(bgId, output.slice(0, 50000) || '(no output)');
      console.log(`  \x1b[32m[background done] ${bgId}: ${cmd.slice(0, 40)} (${output.length} chars)\x1b[0m`);
    }
  });

  return bgId;
}

export function collectBackgroundResults(): string[] {
  const readyIds: string[] = [];
  
  for (const [id, task] of backgroundTasks) {
    if (task.status === 'completed') {
      readyIds.push(id);
    }
  }

  const notifications = [];
  for (const bgId of readyIds) {
    const task = backgroundTasks.get(bgId)!;
    const output = backgroundResults.get(bgId) || '';
    
    backgroundTasks.delete(bgId);
    backgroundResults.delete(bgId);
    
    const summary = output.length > 200 ? output.slice(0, 200) + '...' : output;
    notifications.push(
      `<task_notification>\n` +
      `  <task_id>${bgId}</task_id>\n` +
      `  <status>completed</status>\n` +
      `  <command>${task.command}</command>\n` +
      `  <summary>${summary}</summary>\n` +
      `</task_notification>`
    );
    console.log(`  \x1b[32m[background done] ${bgId}: ${task.command.slice(0, 40)} (${output.length} chars)\x1b[0m`)
  }

  return notifications;
}