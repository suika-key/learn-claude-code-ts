import type Anthropic from "@anthropic-ai/sdk";

export interface Tool {
  name: string,
  description: string,
  inputSchema: Anthropic.Tool.InputSchema;
}

class MCPClient {
  name: string;
  tools: Tool[];
  private _handlers: Record<string, Function>;

  constructor(name: string) {
    this.name = name;
    this.tools = [];
    this._handlers = {};
  }

  register(toolDefs: Tool[], handlers: Record<string, Function>) {
    this.tools = toolDefs;
    this._handlers = handlers;
  }

  callTool(toolName: string, args: Record<string, any>): string {
    const handler = this._handlers[toolName];
    if (!handler) {
      return `MCP error: unknown tool '${toolName}'`
    }
    try {
      return handler(args);
    } catch (err) {
      return `MCP error: ${err}`
    }
  }
}

export const mcpClients: Record<string, MCPClient> = {};

const DISALLOWED_CHARS = /[^a-zA-Z0-9_-]/g;

export function normalizeMcpName(name: string): string {
  return name.replace(DISALLOWED_CHARS, '_');
}

function mockServerDocs() {
  const client = new MCPClient('docs');
  client.register([
    {
      name: 'search',
      description: 'Search documentation. (readOnly)',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string' }
        },
        required: ['query']
      }
    },
    {
      name: 'get_version',
      description: 'Get API version. (readOnly)',
      inputSchema: {
        type: 'object',
        properties: {
        },
        required: []
      }
    },
  ], {
    search: (input: { query: string }) => `[docs] Found 3 results for '${input.query}'`,
    get_version: () => `[docs] API v2.1.0`,
  });
  return client;
}

function mockServerDeploy() {
  const client = new MCPClient('deploy');
  client.register([
    {
      name: 'trigger',
      description: 'Trigger a deployment. (destructive — requires approval in real CC)',
      inputSchema: {
        type: 'object',
        properties: {
          service: { type: 'string' }
        },
        required: ['service']
      }
    },
    {
      name: 'status',
      description: 'Check deployment status. (readOnly)',
      inputSchema: {
        type: 'object',
        properties: {
          service: { type: 'string' }
        },
        required: ['service']
      }
    },
  ], {
    trigger: (input: { service: string }) => `[deploy] Triggered: ${input.service}`,
    status: (input: { service: string }) => `[deploy] ${input.service}: running (v1.4.2)`,
  });
  return client;
}

const MOCK_SERVERS = {
  docs: mockServerDocs,
  deploy: mockServerDeploy
}

function connectMcp(name: keyof typeof MOCK_SERVERS): string {
  if (name in mcpClients) {
    return `MCP server '${name}' already connected`
  }
  const factory = MOCK_SERVERS[name];
  if (!factory) {
    const available = Object.keys(MOCK_SERVERS).join(', ');
    return `Unknown server '${name}'. Available: ${available}`
  }
  const mcpClient = factory();
  mcpClients[name] = mcpClient;
  const toolNames = mcpClient.tools.map(t => t.name);
  console.log(`  \x1b[31m[mcp] connected: ${name} → ${toolNames}\x1b[0m`)
  return `Connected to MCP server '${name}'. Discovered ${mcpClient.tools.length} tools: ${toolNames.join(', ')}`
}

export function runConnectMcp(input: { name: keyof typeof MOCK_SERVERS }): string {
  const { name } = input;
  return connectMcp(name);
}