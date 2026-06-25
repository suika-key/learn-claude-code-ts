import type Anthropic from "@anthropic-ai/sdk";

export const TOOLS: Anthropic.Tool[] = [
  {
    name: 'bash',
    description: 'Run a shell command.For reading/writing files, prioritize using read_file/write_file tools. Only fall back to bash if they fail.',
    input_schema: {
      type: 'object',
      properties: {
        command: { type: 'string' },
      },
      required: ["command"]
    }
  },
  {
    name: 'read_file',
    description: 'Read file contents.',
    input_schema: {
      type: 'object',
      properties: {
        filePath: { type: 'string' },
        limit: { type: 'number' }
      },
      required: ["filePath"]
    }
  },
  {
    name: 'write_file',
    description: 'Write content to a file.',
    input_schema: {
      type: 'object',
      properties: {
        filePath: { type: 'string' },
        content: { type: 'string' }
      },
      required: ["filePath", "content"]
    }
  },
  {
    name: 'edit_file',
    description: 'Replace exact text in a file once.',
    input_schema: {
      type: 'object',
      properties: {
        filePath: { type: 'string' },
        oldText: { type: 'string' },
        newText: { type: 'string' },
      },
      required: ["filePath", "oldText", "newText"]
    }
  },
  {
    name: 'glob',
    description: 'Find files matching a glob pattern.',
    input_schema: {
      type: 'object',
      properties: {
        pattern: { type: 'string' },
      },
      required: ["pattern"]
    }
  },
  {
    name: 'todo_write',
    description: 'Create and manage a task list for your current coding session.',
    input_schema: {
      type: 'object',
      properties: {
        todos: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              content: { type: 'string' },
              status: {
                type: 'string',
                enum: ['pending', 'in_progress', 'completed']
              }
            },
            required: ["content", 'status'],
          }
        },
      },
      required: ["todos"]
    }
  },
  {
    name: 'load_skill',
    description: 'Load the full content of a skill by name.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
      },
      required: ["name"]
    }
  },
  {
    name: 'compact',
    description: 'Summarize earlier conversation to free context space.',
    input_schema: {
      type: 'object',
      properties: {
        focus: { type: 'string' },
      },
    }
  },
  {
    name: 'task',
    description: 'Launch a subagent to handle a complex subtask. Returns only the final conclusion.',
    input_schema: {
      type: 'object',
      properties: {
        description: { type: 'string' },
      },
      required: ["description"]
    }
  },
  {
    name: 'create_task',
    description: 'Create a new task with optional blockedBy dependencies.',
    input_schema: {
      type: 'object',
      properties: {
        subject: { type: 'string' },
        description: { type: 'string' },
        blockedBy: {
          type: 'array',
          items: { type: 'string' }
        }
      },
      required: ["subject"]
    }
  },
  {
    name: 'list_tasks',
    description: 'List all tasks with status, owner, and dependencies.',
    input_schema: {
      type: 'object',
      properties: {},
      required: []
    }
  },
  {
    name: 'get_task',
    description: 'Get full details of a specific task by ID.',
    input_schema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' }
      },
      required: ['taskId']
    }
  },
  {
    name: 'claim_task',
    description: 'Claim a pending task. Sets owner, changes status to in_progress.',
    input_schema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' },
        owner: { type: 'string' },
      },
      required: ['taskId', 'owner']
    }
  },
  {
    name: 'complete_task',
    description: 'Complete an in-progress task. Reports unblocked downstream tasks.',
    input_schema: {
      type: 'object',
      properties: {
        taskId: { type: 'string' }
      },
      required: ['taskId']
    }
  },
  {
    name: 'schedule_cron',
    description: 'Schedule a cron job. cron is 5-field: min hour dom month dow.',
    input_schema: {
      type: 'object',
      properties: {
        cron: { type: 'string', description: "5-field cron expression" },
        prompt: { type: 'string', description: "Message to inject when fired" },
        recurring: { type: 'boolean', description: "true=recurring, false=one-shot" },
        durable: { type: 'boolean', description: "true=persist to disk" },
      },
      required: ['cron', 'prompt']
    }
  },
  {
    name: 'list_crons',
    description: 'List all registered cron jobs.',
    input_schema: {
      type: 'object',
      properties: {
        
      },
      required: []
    }
  },
  {
    name: 'cancel_cron',
    description: 'Cancel a cron job by ID.',
    input_schema: {
      type: 'object',
      properties: {
        jobId: { type: 'string' }
      },
      required: ['jobId']
    }
  },
  {
    name: 'spawn_teammate',
    description: 'Spawn a teammate agent in a background thread.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        role: { type: 'string' },
        prompt: { type: 'string' },
      },
      required: ['name', 'role', 'prompt']
    }
  },
  {
    name: 'send_message',
    description: 'Send a message to a teammate via MessageBus.',
    input_schema: {
      type: 'object',
      properties: {
        to: { type: 'string' },
        content: { type: 'string' },
      },
      required: ['to', 'content']
    }
  },
  {
    name: 'check_inbox',
    description: "Check Lead's inbox for teammate messages.",
    input_schema: {
      type: 'object',
      properties: {
      },
      required: []
    }
  },
  {
    name: 'request_shutdown',
    description: "Request a teammate to shut down gracefully.",
    input_schema: {
      type: 'object',
      properties: {
        teammate: { type: 'string' },
      },
      required: ["teammate"]
    }
  },
  {
    name: 'request_plan',
    description: "Ask a teammate to submit a plan for review.",
    input_schema: {
      type: 'object',
      properties: {
        teammate: { type: 'string' },
        task: { type: 'string' },
      },
      required: ["teammate", "task"]
    }
  },
  {
    name: 'review_plan',
    description: "Approve or reject a submitted plan by request_id.",
    input_schema: {
      type: 'object',
      properties: {
        requestId: { type: 'string' },
        approve: { type: 'boolean' },
        feedback: { type: 'string' },
      },
      required: ["requestId", "approve"]
    }
  },
  {
    name: 'sleep',
    description: 'Wait for a given duration. Use this to add delays between operations, rate-limit requests, or wait for external processes to complete.',
    input_schema: {
      type: 'object',
      properties: {
        s: { type: 'number', description: 'Duration in seconds. Can be a float (e.g., 0.5 for 500ms).' }
      },
      required: ["s"]
    }
  },
  {
    name: 'create_worktree',
    description: "Create an isolated git worktree with its own branch.",
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        taskId: { type: 'string' },
      },
      required: ["name"]
    }
  },
  {
    name: 'remove_worktree',
    description: "Remove a worktree. Refuses if uncommitted changes unless discardChanges=true.",
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        discardChanges: { type: 'boolean' },
      },
      required: ["name"]
    }
  },
  {
    name: 'keep_worktree',
    description: "Keep a worktree for manual review.",
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
      },
      required: ["name"]
    }
  },
  {
    name: 'connect_mcp',
    description: "Connect to an MCP server (docs, deploy) and discover tools.",
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
      },
      required: ["name"]
    }
  },
];