import path from "path";
import { CWD } from "../constant.ts";
import fs from 'fs';
import { exec } from 'child_process';
import { promisify } from 'util';
import { loadTask, saveTask, type Task } from "./tasks.ts";


const execAsync = promisify(exec);
export const WORKTREES_DIR = path.join(CWD, '.worktrees');
if (!fs.existsSync(WORKTREES_DIR)) {
  fs.mkdirSync(WORKTREES_DIR, { recursive: true })
}

const VALID_WT_NAME = /^[A-Za-z0-9._-]{1,64}$/;

function validateWorktreeName(name: string): string | null {
  if (!name) {
    return "Worktree name cannot be empty";
  }
  if (name === '.' || name === '..') {
    return `'${name}' is not a valid worktree name`
  }
  if (!VALID_WT_NAME.test(name)) {
    return `Invalid worktree name '${name}': only letters, digits, dots, underscores, dashes (1-64 chars)`;
  }
  return null;
}

async function runGit(args: string[]): Promise<[boolean, string]> {
  try {
    const command = `git ${args.join(' ')}`;
    const { stdout, stderr } = await execAsync(command, {
      cwd: CWD,
      timeout: 30 * 1000,
      maxBuffer: 1024 * 1024 * 10,
    });
    
    let output = (stdout + stderr).trim();
    output = output ? output.slice(0, 5000) : "(no output)";

    return [true, output];
  }  catch (error: any) {
    // 检查是否是超时错误
    if (error.code === 'ETIMEDOUT' || error.killed) {
      return [false, "Error: git timeout"];
    }

    const errorOutput = error.stdout + error.stderr || error.message || "Unknown error";
    return [false, errorOutput.slice(0, 5000)];
  }
}

function logEvent(eventType: string, worktreeName: string, taskId: string = '') {
  const event = {
    type: eventType,
    worktree: worktreeName,
    taskId,
    ts: Math.floor(Date.now() / 1000),
  };
  const eventsFile = path.join(WORKTREES_DIR, 'events.jsonl');
  fs.appendFileSync(eventsFile, JSON.stringify(event) + '\n', 'utf-8');
}

function bindTaskToWorktree(taskId: string, worktreeName: string) {
  const task = loadTask(taskId) as Task;
  task.worktree = worktreeName;
  saveTask(task);
  console.log(`  \x1b[33m[bind] ${task.subject} → worktree:${worktreeName}\x1b[0m`)
}

async function createWorktree(name: string, taskId: string = ''): Promise<string> {
  const err = validateWorktreeName(name);
  if (err) return `Error: ${err}`;
  const filePath = path.join(WORKTREES_DIR, name);
  if (fs.existsSync(filePath)) {
    return `Worktree '${name}' already exists at ${filePath}`;
  }
  const [ok, result] = await runGit(['worktree', 'add', filePath, '-b', `wt/${name}`, 'HEAD'])
  if (!ok) return `Git error: ${result}`;
  if (taskId) {
    bindTaskToWorktree(taskId, name);
  }
  logEvent('create', name, taskId);
  console.log(`  \x1b[33m[worktree] created: ${name} at ${filePath}\x1b[0m`);
  return `Worktree '${name}' created at ${filePath}`
}

async function countWorktreeChanges(filePath: string): Promise<[number, number]> {
  try {
    const { stdout: statusOutput } = await execAsync('git status --porcelain', {
      cwd: filePath,
      timeout: 10 * 1000,
      encoding: 'utf-8'
    });

    const files = statusOutput
      .trim()
      .split('\n')
      .filter(line => line.trim().length > 0)
      .length;

    const { stdout: logOutput } = await execAsync('git log @{push}..HEAD --oneline', {
      cwd: filePath,
      timeout: 10 * 1000,
      encoding: 'utf-8',
    });
        
    const commits = logOutput
      .trim()
      .split('\n')
      .filter(line => line.trim().length > 0)
      .length;
        
    return [files, commits];
  } catch (error) {
    return [-1, -1];
  }
}

async function removeWorkTree(name: string, discardChanges: boolean = false): Promise<string> {
  const err = validateWorktreeName(name);
  if (err) return err;
  const filePath = path.join(WORKTREES_DIR, name);
  if (!fs.existsSync(filePath)) {
    return `Worktree '${name}' not found`
  }
  if (!discardChanges) {
    const [files, commits] = await countWorktreeChanges(filePath);
    if (files < 0) {
      return `Cannot verify worktree '${name}' status. Use discardChanges=true to force removal.`
    }
    if (files > 0 || commits > 0) {
      return `Worktree '${name}' has ${files} uncommitted file(s) and ${commits} unpushed commit(s). Use discardChanges=true to force removal, or keep_worktree to preserve for review.`
    }
  }
  const [ok] = await runGit(["worktree", "remove", filePath, "--force"]);
  if (!ok) {
    return `Failed to remove worktree directory for '${name}'`
  }
  await runGit(["branch", "-D", `wt/${name}`]);
  logEvent('remove', name);
  console.log(`  \x1b[33m[worktree] removed: ${name}\x1b[0m`);
  return `Worktree '${name}' removed`
}

function keepWorktree(name: string): string {
  const err = validateWorktreeName(name);
  if (err) return err;
  logEvent('keep', name);
  console.log(`  \x1b[36m[worktree] kept: ${name}\x1b[0m`);
  return `Worktree '${name}' kept for review (branch: wt/${name})`;
}

export async function runCreateWorktree(input: { name: string, taskId: string }): Promise<string> {
  const { name, taskId } = input;
  return await createWorktree(name, taskId);
}

export async function runRemoveWorktree(input: { name: string, discardChanges: boolean }): Promise<string> {
  const { name, discardChanges = false } = input;
  return await removeWorkTree(name, discardChanges)
}

export function runKeepWorktree(input: { name: string }): string {
  const { name } = input;
  return keepWorktree(name);
}