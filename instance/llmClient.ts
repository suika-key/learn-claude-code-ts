import { Anthropic } from "@anthropic-ai/sdk";
import { ANTHROPIC_API_KEY, ANTHROPIC_BASE_URL } from "../config.ts";

let instance: Anthropic | null = null;

export function getllmClient(): Anthropic {
  if (!instance) {
    instance = new Anthropic({
      baseURL: ANTHROPIC_BASE_URL,
      apiKey:  ANTHROPIC_API_KEY || '',
    })
  }
  return instance;
}