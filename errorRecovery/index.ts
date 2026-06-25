import { FALLBACK_MODEL, MODEL } from "../config.ts";

interface RecoveryState {
  hasEscalated: boolean;
  recoveryCount: number;
  consecutive_529: number;
  hasAttemptedReactiveCompact: boolean;
  currentModel: string;
}

const BASE_DELAY_MS = 500;
const MAX_RETRIES = 10;
const MAX_CONSECUTIVE_529 = 3

export const recoveryState: RecoveryState = {
  hasEscalated: false,
  recoveryCount: 0,
  consecutive_529: 0,
  hasAttemptedReactiveCompact: false,
  currentModel: MODEL!
}

function retryDelay(attempt: number, retryAfter?: any): number {
  if (retryAfter) return retryAfter;
  const base = Math.floor(Math.min(BASE_DELAY_MS * (2 ** attempt), 32000) / 1000);
  const jitter = Math.random() * (base * 0.25);
  return base + jitter;
}

function sleepSync(seconds: number): void {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    // busy wait
  }
}

export function withRetry(fn: Function, state: RecoveryState) {
  for (let i = 0; i < MAX_RETRIES; i++) {
    try {
      const result = fn();
      state.consecutive_529 = 0;
      return result;
    } catch (err) {
      const e = err as Error;
      const name = e.name || e.constructor.name || 'Error';
      const msg = e.message.toLowerCase() || '';

      if (name.toLowerCase().includes('ratelimit') || msg.includes('429')) {
        const delay = retryDelay(i);
        console.log(`  \x1b[33m[429 rate limit] retry ${i+1}/${MAX_RETRIES}, wait ${delay.toFixed(1)}s\x1b[0m`)
        sleepSync(delay);
        continue;
      }

      if (name.toLowerCase().includes('overloaded') || msg.includes('529') || msg.includes('overloaded')) {
        state.consecutive_529 += 1;
        if (state.consecutive_529 >= MAX_CONSECUTIVE_529) {
          if (FALLBACK_MODEL) {
            state.currentModel = FALLBACK_MODEL;
            state.consecutive_529 = 0;
            console.log(`  \x1b[31m[529 x${MAX_CONSECUTIVE_529}] switching to ${FALLBACK_MODEL}\x1b[0m`)
          } else {
            state.consecutive_529 = 0;
            console.log(`  \x1b[31m[529 x${MAX_CONSECUTIVE_529}] no FALLBACK_MODEL_ID configured, continuing retry\x1b[0m`)
          }
        }
        const delay = retryDelay(i);
        console.log(`  \x1b[33m[529 overloaded] retry ${i+1}/${MAX_RETRIES}, wait ${delay.toFixed(1)}s\x1b[0m`)
        sleepSync(delay);
        continue;
      }

      throw err;
    }
  }

  throw new Error(`Max retries (${MAX_RETRIES}) exceeded`);
}

export function isPromptTooLongError(e: Error): boolean {
  const msg = e.message.toLowerCase() || '';
  return (msg.includes('prompt') && msg.includes('long')) 
    || msg.includes('prompt_is_too_long')
    || msg.includes('context_length_exceeded')
    || msg.includes('max_context_window')
}