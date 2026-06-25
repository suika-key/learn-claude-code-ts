import dotenv from 'dotenv';

dotenv.config({ override: true });

const ANTHROPIC_BASE_URL = process.env.ANTHROPIC_BASE_URL;
const MODEL = process.env.MODEL_ID;
const FALLBACK_MODEL = process.env.FALLBACK_MODEL;
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;

if (!MODEL) {
  throw new Error('MODEL_ID environment variable is required');
}

if (ANTHROPIC_BASE_URL) {
  delete process.env.ANTHROPIC_AUTH_TOKEN;
}

export {
  ANTHROPIC_BASE_URL,
  MODEL,
  ANTHROPIC_API_KEY,
  FALLBACK_MODEL
}