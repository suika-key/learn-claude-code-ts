import path from "path"
import { CWD } from "../constant.ts"
import fs from 'fs'

export interface Task {
  id: string;
  subject: string;
  description: string;
  status: 'pending' | 'in_progress' | 'completed';
  owner: string | null;
  blockedBy: string[];
  worktree: string | null;
}

const TASKS_DIR = path.join(CWD, '.tasks');

if (!fs.existsSync(TASKS_DIR)) {
  fs.mkdirSync(TASKS_DIR, { recursive: true });
}

function taskPath(taskId: string) {
  return path.join(TASKS_DIR, `${taskId}.json`);
}

function createTask(subject: string, description: string = "", blockedBy: string[] | null = null): Task {
  const task: Task = {
    id: `task_${Math.floor(Date.now() / 1000)}_${String(Math.floor(Math.random() * 10000)).padStart(4, '0')}`,
    subject,
    description,
    status: 'pending',
    owner: null,
    blockedBy: blockedBy || [],
    worktree: null,
  };
  saveTask(task);
  return task;
}

export function saveTask(task: Task) {
  fs.writeFileSync(taskPath(task.id), JSON.stringify(task, null, 2), 'utf-8');
}

export function loadTask(taskId: string): Task {
  const taskJSON = fs.readFileSync(taskPath(taskId), 'utf-8');
  return JSON.parse(taskJSON);
}

export function listTasks(): Task[] {
  const files = fs.readdirSync(TASKS_DIR);
  const taskFiles = files.filter(f => f.startsWith('task_') && f.endsWith('.json')).sort();

  const tasks: Task[] = [];
  for (const f of taskFiles) {
    const filePath = path.join(TASKS_DIR, f);
    const taskJSON = fs.readFileSync(filePath, 'utf-8');
    tasks.push(JSON.parse(taskJSON));
  }
  return tasks;
}

function getTask(taskId: string): string {
  const task = loadTask(taskId);
  return JSON.stringify(task, null, 2);
}

function canStart(taskId: string): boolean {
  const task = loadTask(taskId);
  for (const depId of task.blockedBy) {
    if (!fs.existsSync(taskPath(depId))) {
      return false;
    }
    if (loadTask(depId).status !== 'completed') {
      return false;
    }
  }
  return true;
}

export function claimTask(taskId: string, owner: string): string {
  const task = loadTask(taskId);
  if (task.status !== 'pending') {
    return `Task ${taskId} is ${task.status}, cannot claim`;
  }
  if (!canStart(taskId)) {
    const deps = task.blockedBy.filter(d => !fs.existsSync(taskPath(d)) || loadTask(d).status !== 'completed');
    return `Blocked by: ${deps.join('、')}`;
  }
  task.owner = owner;
  task.status = 'in_progress';
  saveTask(task);
  console.log(`  \x1b[36m[claim] ${task.subject} → in_progress (owner: ${owner})\x1b[0m`)
  return `Claimed ${task.id} (${task.subject})`;
}

export function completeTask(taskId: string): string {
  const task = loadTask(taskId);
  if (task.status !== 'in_progress') {
    return `Task ${taskId} is ${task.status}, cannot complete`;
  }
  task.status = 'completed';
  saveTask(task);
  const unblocked = listTasks().filter(t => t.status === 'pending' && t.blockedBy && canStart(t.id)).map(t => t.subject);
  console.log(`  \x1b[32m[complete] ${task.subject} ✓\x1b[0m`);
  let msg = `Completed ${task.id} (${task.subject})`;
  if (unblocked) {
    msg += `\nUnblocked: ${unblocked.join(', ')}`;
    console.log(`  \x1b[33m[unblocked] ${unblocked.join(', ')}\x1b[0m`);
  }
  return msg;
}

export function scanUnclaimedTasks(): Array<Task> {
  const unclaimed: Task[] = [];
  const files = fs.readdirSync(TASKS_DIR);
  const taskFiles = files.filter(f => f.startsWith('task_') && f.endsWith('.json')).sort();
  for (const f of taskFiles) {
    const task = JSON.parse(fs.readFileSync(path.join(TASKS_DIR, f), 'utf-8')) as Task;
    if (task.status === 'pending' && !task.owner && canStart(task.id)) {
      unclaimed.push(task);
    }
  }
  return unclaimed;
}

// 返回某 agent 名下仍处于 in_progress 的任务——用于 idle 自检，避免
// 内层 10 轮用尽后误判"没活干"而提前 timeout 退出。
export function listOwnedTasks(owner: string): Array<Task> {
  const files = fs.readdirSync(TASKS_DIR);
  const taskFiles = files.filter(f => f.startsWith('task_') && f.endsWith('.json')).sort();
  const owned: Task[] = [];
  for (const f of taskFiles) {
    const task = JSON.parse(fs.readFileSync(path.join(TASKS_DIR, f), 'utf-8')) as Task;
    if (task.owner === owner && task.status === 'in_progress') {
      owned.push(task);
    }
  }
  return owned;
}

export function runCreateTask(input: { subject: string, description: string, blockedBy: string[] | null }): string {
  const { subject, description = '', blockedBy = null } = input;
  const task = createTask(subject, description, blockedBy);
  const deps = blockedBy ? ` (blockedBy: ${blockedBy.join(', ')})` : '';
  console.log(`  \x1b[34m[create] ${task.subject}${deps}\x1b[0m`);
  return `Created ${task.id}: ${task.subject}${deps}`;
}

export function runListTasks() {
  const tasks = listTasks();
  if (tasks.length === 0) {
    return 'No tasks.';
  }
  return tasks
    .map(t => {
      const base = `  ${t.id}: ${t.subject} [${t.status}]`;
      return t.worktree ? `${base} (wt:${t.worktree})` : base;
    })
    .join('\n');
}

export function runGetTask(input: { taskId: string }): string {
  const { taskId } = input;
  try {
    return getTask(taskId);
  } catch (error) {
    return `Error: Task ${taskId} not found`;
  }
}

export function runClaimTask(input: { taskId: string, owner: string }): string {
  const { taskId, owner } = input;
  return claimTask(taskId, owner);
}

export function runCompleteTask(input: { taskId: string }): string {
  const { taskId } = input;
  return completeTask(taskId);
}