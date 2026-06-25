import type {
  MessageParam,
} from '@anthropic-ai/sdk/resources';

type MessageContent = string | MessageParam['content'];

export type MessageItem = {
  role: 'user' | 'system' | 'assistant';
  content: MessageContent;
}

export type ToolResultItem = {
  type: 'tool_result';
  tool_use_id: string;
  content: string;
};