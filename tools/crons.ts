import path from "path"
import { CWD } from "../constant.ts"
import fs from 'fs'
import { randomInt } from "crypto";
import { Mutex } from "async-mutex";
import dayjs from "dayjs";

interface CronJob {
  id: string;
  cron: string; // "0 9 * * *"
  prompt: string;
  recurring: boolean;
  durable: boolean;
}

const DURABLE_PATH = path.join(CWD, ".scheduled_tasks.json");
const scheduledJobs: Map<string, CronJob> = new Map();
const cronQueue: Array<CronJob> = [];
const lastFired: Map<string, string> = new Map();
const cronLock = new Mutex();

function cronFieldMatches(field: string, value: number): boolean {
  if (field === '*') return true;
  if (field.startsWith('*/')) {
    const step = Number(field.slice(2));
    return step > 0 && value % step === 0;
  }
  if (field.includes(',')) {
    return field.split(',').some(f => cronFieldMatches(f.trim(), value));
  }
  if (field.includes('-')) {
    const idx = field.indexOf("-");
    const lo = field.slice(0, idx);
    const hi = field.slice(idx + 1);
    return Number(lo) <= value && value <= Number(hi);
  }
  return value === Number(field);
}

function cronMatches(cronExpr: string, dt: Date): boolean {
  const fields = cronExpr.trim().split(/\s+/);
  if (fields.length !== 5) {
    return false;
  }

  const [minute, hour, dom, month, dow] = fields;
  const dowVal = dt.getDay(); // 0=Sunday, 1=Monday, ..., 6=Saturday
    
  const m = cronFieldMatches(minute!, dt.getMinutes());
  const h = cronFieldMatches(hour!, dt.getHours());
  const domOk = cronFieldMatches(dom!, dt.getDate());
  const monthOk = cronFieldMatches(month!, dt.getMonth() + 1); // JS: 0-11 → 1-12
  const dowOk = cronFieldMatches(dow!, dowVal);
    
  // 分钟、小时、月必须全部匹配
  if (!(m && h && monthOk)) {
    return false;
  }
    
  // DOM和DOW的OR语义
  const domUnconstrained = dom === '*';
  const dowUnconstrained = dow === '*';
    
  if (domUnconstrained && dowUnconstrained) {
    return true; // 每天
  }
  if (domUnconstrained) {
    return dowOk; // 只检查星期
  }
  if (dowUnconstrained) {
    return domOk; // 只检查日期
  }
  return domOk || dowOk; // 两者都约束时，使用OR
}

function validateCronField(field: string, lo: number, hi: number): string | null {
  if (field === '*') return null;
  if (field.startsWith('*/')) {
    const step = Number(field.slice(2));
    if (!Number.isInteger(step)) {
      return `Invalid step: ${field}`
    }
    if (step <= 0) {
      return `Step must be > 0: ${field}`
    }
    return null;
  }
  if (field.includes(',')) {
    let err;
    field.split(',').some(part => {
      err = validateCronField(part.trim(), lo, hi);
      return err;
    });
    return err ? err : null;
  }
  if (field.includes('-')) {
    const idx = field.indexOf("-");
    const a = Number(field.slice(0, idx));
    const b = Number(field.slice(idx + 1));
    if (!Number.isInteger(a) || !Number.isInteger(b)) {
      return `Invalid range: ${field}`;
    }
    if (a < lo || a > hi || b < lo || b > hi) {
      return `Range ${field} out of bounds [${lo}-${hi}]`
    }
    if (a > b) {
      return `Range start > end: ${field}`
    }
    return null;
  }
  const val = Number(field);
  if (!Number.isInteger(val)) {
    return `Invalid field: ${field}`
  }
  if (val < lo || val > hi) {
    return `Value ${val} out of bounds [${lo}-${hi}]`
  }
  return null;
}

function validateCron(cronExpr: string): string | null {
  const fields = cronExpr.trim().split(/\s+/);
  if (fields.length !== 5) {
    return `Expected 5 fields, got ${fields.length}`
  }
  const bounds: Array<[number, number]> = [
    [0, 59],  // minute
    [0, 23],  // hour
    [1, 31],  // day-of-month
    [1, 12],  // month
    [0, 6]    // day-of-week
  ];
  const names = ['minute', 'hour', 'day-of-month', 'month', 'day-of-week'];
  
  // 3. 遍历验证每个字段
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]!;
    const [lo, hi] = bounds[i]!;
    const name = names[i]!;
    
    const error = validateCronField(field, lo, hi);
    if (error) {
      return `${name}: ${error}`;
    }
  }
  
  return null; // 验证通过
}

function saveDurableJobs() {
  const durable = Array.from(scheduledJobs.values()).filter(j => j.durable)
    .map(job => ({
      id: job.id,
      cron: job.cron,
      prompt: job.prompt,
      recurring: job.recurring,
      durable: job.durable
    }));
  fs.writeFileSync(DURABLE_PATH, JSON.stringify(durable, null, 2), 'utf-8');
}

export function loadDurableJobs() {
  if (!fs.existsSync(DURABLE_PATH)) return;
  try {
    const jobs = JSON.parse(fs.readFileSync(DURABLE_PATH, 'utf-8')) as CronJob[];
    for (const j of jobs) {
      const err = validateCron(j.cron);
      if (err) {
        console.log(`  \x1b[31m[cron] skipping invalid job ${j.id}: ${err}\x1b[0m`);
        continue;
      }
      scheduledJobs.set(j.id, j);
    }
    const valid = jobs.filter(j => scheduledJobs.get(j.id));
    if (valid.length) {
      console.log(`  \x1b[35m[cron] loaded ${valid.length} durable job(s)\x1b[0m`)
    }
  } catch (error) {
  }
}

async function scheduleJob(cron: string, prompt: string, recurring: boolean = true, durable: boolean = true): Promise<CronJob | string> {
  const err = validateCron(cron);
  if (err) return err;
  const job: CronJob = {
    id: `cron_${String(randomInt(0, 1000000)).padStart(6, '0')}`,
    cron,
    prompt,
    recurring,
    durable
  }
  await cronLock.runExclusive(() => {
    scheduledJobs.set(job.id, job);
  })
  if (durable) saveDurableJobs();
  console.log(`  \x1b[35m[cron register] ${job.id} '${cron}' → ${prompt.slice(0, 40)}\x1b[0m`)
  return job;
}

async function cancelJob(jobId: string): Promise<string> {
  let job: any;
  await cronLock.runExclusive(() => {
    const removed = scheduledJobs.get(jobId);
    if (removed) {
      scheduledJobs.delete(jobId);
      job = removed;
    }
  });
  if (!job) {
    return `Job ${jobId} not found`
  }
  if (job.durable) saveDurableJobs();
  console.log(`  \x1b[31m[cron cancel] ${jobId}\x1b[0m`);
  return `Cancelled ${jobId}`
}

let cronTimer: NodeJS.Timeout;

export async function cronSchedulerLoop() {
  async function tick() {
    const now = new Date();
    const minuteMarker = dayjs(now).format('YYYY-MM-DD HH:mm');

    await cronLock.runExclusive(() => {
      const jobs = Array.from(scheduledJobs.values());
      
      for (const job of jobs) {
        try {
          if (cronMatches(job.cron, now)) {
            if (lastFired.get(job.id) !== minuteMarker) {
              cronQueue.push(job);
              lastFired.set(job.id, minuteMarker);
              console.log(`  \x1b[35m[cron fire] ${job.id} → ${job.prompt.slice(0, 40)}\x1b[0m`)
            }
            if (!job.recurring) {
              scheduledJobs.delete(job.id);
              if (job.durable) {
                saveDurableJobs();
              }
            }
          }
        } catch (e) {
          console.log(`  \x1b[31m[cron error] ${job.id}: ${e instanceof Error ? e.message : String(e)}\x1b[0m`)
        }
      }
    })

    cronTimer = setTimeout(tick, 1000);
  }

  await tick();
}

export function stopCronScheduler() {
  clearTimeout(cronTimer);
}

export async function consumeCronQueue(): Promise<CronJob[]> {
  return await cronLock.runExclusive(() => {
    const fired = [...cronQueue];
    cronQueue.splice(0, cronQueue.length);
    return fired;
  });
}

export async function hasCronQueue(): Promise<boolean> {
  return await cronLock.runExclusive(() => {
    return !!cronQueue.length;
  });
}

export async function runScheduleCron(input: { cron: string, prompt: string, recurring: boolean, durable: boolean }): Promise<string> {
  const { cron, prompt, recurring = true, durable = true } = input;
  const result = await scheduleJob(cron, prompt, recurring, durable);
  if (typeof result === 'string') {
    return `Error: ${result}`
  }
  return `Scheduled ${result.id}: '${cron}' → ${prompt}`
}

export async function runListCrons(): Promise<string> {
  let jobs: CronJob[] = [];
  await cronLock.runExclusive(() => {
    jobs = [...Array.from(scheduledJobs.values())];
  });
  if (!jobs.length) {
    return "No cron jobs. Use schedule_cron to add one."
  }
  const lines = [];
  for (const j of jobs) {
    const tag = j.recurring ? 'recurring' : 'one-shot';
    const dur = j.durable ? 'durable' : 'session';
    lines.push(`  ${j.id}: '${j.cron}' → ${j.prompt.slice(0, 40)} [${tag}, ${dur}]`);
  }
  return lines.join('\n');
}

export async function runCancelCron(input: { jobId: string }): Promise<string> {
  const { jobId } = input;
  return await cancelJob(jobId);
}