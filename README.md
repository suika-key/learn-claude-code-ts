# learn-claude-code-ts

> 用 TypeScript 复刻一个极简版 [Claude Code](https://www.anthropic.com/claude-code) 编码智能体的学习项目。
>
> 本仓库是 **[shareAI-lab/learn-claude-code](https://github.com/shareAI-lab/learn-claude-code)** 的 **TypeScript 实现版本**，基于其 Python 原版的思路，用 Node.js + `tsx` + `@anthropic-ai/sdk` 重新落地，目的是边写边理解 Claude Code 背后的核心机制。

> 致谢与引用：本项目学习自原项目 👉 https://github.com/shareAI-lab/learn-claude-code
>
> 如果你也想理解 Claude Code 是怎么运作的，强烈建议先阅读原项目 README。

---

## 项目简介

`learn-claude-code-ts` 实现了一个可交互的命令行编码智能体（Agent），具备以下能力：

- 🔄 **Agent 主循环**：接收用户输入 → 调用 Claude → 执行工具调用 → 回写结果 → 继续循环
- 🛠️ **内置工具集**：`bash`、`read_file`、`write_file`、`edit_file`、`glob`、`todo_write`、`load_skill` 等
- 🧩 **技能系统（Skills）**：扫描 `skills/` 目录，按需加载，类似 Claude Code 的 Skills 机制
- 🧠 **记忆系统（Memory）**：自动抽取用户偏好/项目事实，按相关性注入上下文，支持去重合并
- ✂️ **上下文压缩（Context Compact）**：`snipCompact`、`microCompact`、`toolResultBudget`、`compactHistory`、`reactiveCompact` 多级压缩，应对长对话
- 🪝 **Hooks 系统**：`UserPromptSubmit` / `PreToolUse` / `PostToolUse` / `Stop` 四类钩子，实现权限拦截、日志、统计
- 🔁 **错误恢复（Error Recovery）**：429 限流重试、`max_tokens` 升级与续写、上下文过长时触发 reactive compact
- ⏰ **定时任务（Cron）**：内置 cron 调度循环与队列处理器
- 👥 **子智能体 / 团队协作**：`spawn_teammate`、`send_message`、`check_inbox` 等多 Agent 通信
- 🌳 **Worktree 隔离**：基于 git worktree 的任务隔离
- 🔌 **MCP 支持**：动态连接 MCP server，工具自动以 `mcp__{server}__{tool}` 前缀注入
- 📝 **后台任务**：长耗时命令后台执行，完成后通过通知注入回主循环

---

## 目录结构

```
learn-claude-code-ts/
├── index.ts               # 入口 & Agent 主循环（agentLoop / main / 队列处理器）
├── config.ts              # 环境变量加载与配置（MODEL / BASE_URL / API_KEY）
├── constant.ts            # CWD 常量
├── types.ts               # 消息与工具结果类型
├── instance/              # 单例：Anthropic LLM Client、Readline
├── systemPrompt/          # 系统 Prompt 装配（identity / tools / workspace / skills / memory）
├── tools/                 # 工具定义、处理器、技能、任务、Cron、Agent 团队、Worktree、MCP
├── skills/                # 内置技能目录（agent-builder / code-review / mcp-builder / pdf）
├── memory/                # 记忆系统：抽取、检索、注入、合并
├── contextCompact/        # 上下文压缩：snip / micro / budget / compact / reactive
├── errorRecovery/         # 限流重试、token 升级、错误恢复状态机
├── hooks/                 # 钩子注册与触发
├── utils/                 # 通用工具（frontmatter 解析等）
├── .memory/               # 运行时记忆文件存储
├── .transcripts/          # 压缩时的对话快照
├── .task_outputs/         # 大输出持久化
├── logs/                  # 每轮消息日志
└── .env.example           # 环境变量示例
```

---

## 快速开始

### 1. 安装依赖

```bash
npm install
```

### 2. 配置环境变量

复制 `.env.example` 为 `.env` 并填写：

```bash
cp .env.example .env
```

```env
ANTHROPIC_BASE_URL=        # 可选，自定义反代地址
MODEL_ID=                  # 必填，主模型 ID（如 claude-sonnet-4-5）
ANTHROPIC_AUTH_TOKEN=      # 使用官方 SDK 时可留空
ANTHROPIC_API_KEY=         # 你的 API Key
FALLBACK_MODEL=            # 可选，限流时的回退模型
```

### 3. 运行

本项目通过 `tsx` 直接执行 TypeScript：

```bash
npx tsx index.ts
```

启动后会进入交互式 REPL：

```
输入问题，回车发送。输入 q 退出。

s01 >> _
```

输入自然语言指令即可，输入 `q` 或 `exit` 退出。

---

## 核心机制说明

### Agent 主循环（`index.ts`）

`agentLoop` 是整个系统的心脏，每轮做这些事：

1. 写日志 → 多级上下文压缩（`toolResultBudget` → `snipCompact` → `microCompact`，超阈值再 `compactHistory`）
2. 消费 cron 队列，把到期任务作为用户消息注入
3. 定时提醒更新 todos
4. 调用 Claude API（带 `withRetry` 错误恢复）
5. 处理 `stop_reason`：`max_tokens` 触发升级/续写；`tool_use` 执行工具；其他则结束并抽取记忆
6. 执行工具调用 → 收集后台任务通知 → 回写结果 → 重组系统 Prompt 进入下一轮

### 多级上下文压缩（`contextCompact/`）

| 函数              | 作用                                                         |
| ----------------- | ------------------------------------------------------------ |
| `toolResultBudget` | 限制最近一轮 tool_result 总字节，超大输出落盘为 `<persisted-output>` |
| `snipCompact`     | 消息数过多时，保留头尾，中间用 `[snipped N messages]` 占位    |
| `microCompact`    | 仅保留最近 N 条 tool_result，更早的替换为占位提示             |
| `compactHistory`  | LLM 摘要整段历史，原始记录写入 `.transcripts/`               |
| `reactiveCompact` | 触发于「上下文过长」错误，摘要 + 保留尾部少量消息            |

### 记忆系统（`memory/`）

- `loadMemories`：基于 LLM 从目录中检索相关记忆（失败时回退到关键词匹配）并注入
- `extractMemories`：在对话结束时抽取用户偏好 / 反馈 / 项目事实
- `consolidateMemories`：记忆数超阈值时合并去重，保持精简
- 记忆以 markdown + frontmatter 形式存储在 `.memory/`，索引文件为 `MEMORY.md`

### Hooks 系统（`hooks/`）

四个事件点：`UserPromptSubmit`、`PreToolUse`、`PostToolUse`、`Stop`。内置钩子实现：

- **权限拦截**：黑名单命令直接拒绝（`rm -rf /`、`sudo` 等），破坏性命令需用户确认
- **工作区保护**：禁止写入工作区外的路径
- **大输出告警**、**工具调用日志**、**会话统计**

### 错误恢复（`errorRecovery/`）

- `withRetry`：处理 429 限流，指数退避 + jitter
- `max_tokens` 升级：`8000 → 64000`，超限则发送续写 Prompt
- `isPromptTooLongError`：触发一次 `reactiveCompact` 重试

---

## 技术栈

- **运行时**：Node.js（ESM，`"type": "module"`）
- **语言**：TypeScript（`strict` + `noUncheckedIndexedAccess`）
- **执行**：[`tsx`](https://github.com/privatenumber/tsx)，免编译直接跑 `.ts`
- **LLM SDK**：[`@anthropic-ai/sdk`](https://github.com/anthropics/anthropic-sdk-typescript)
- **其他**：`dayjs`（时间）、`dotenv`（配置）、`glob`（文件匹配）、`js-yaml`（frontmatter）、`async-mutex`（Agent 锁）

---

## 致谢与参考

本项目的实现思路、模块划分与产品设计，全部学习自原项目：

> **[shareAI-lab/learn-claude-code](https://github.com/shareAI-lab/learn-claude-code/blob/main/README.md)** — 用 Python 从零实现一个 Claude Code

本项目是其 **TypeScript 重写版**，主要用于：

- 对照 Python 实现，理解每个机制在 TS / Node 生态下的等价写法
- 深入学习 Claude Code 的 Agent 循环、工具调用、上下文管理、记忆、Hooks 等设计
- 作为二次开发的起点

感谢原作者开源分享 🙏

---

## License

MIT
