# YAH 代码架构与文件清单

本文档是当前代码库的基线清单。重构后新增文件、删除文件和职责变更都应同步到这里。

## 运行结构

- `src/main.js`：Electron 主进程。管理主窗口、聊天窗口、工单窗口、任务窗口、Agent 配置窗口、内容查看器，以及本地 / 远程后端进程。
- `server/index.js`：HTTP 服务入口。静态文件、聊天、工具、工单、任务、知识、Git、MCP、归档和 SSE 事件都从这里分发。
- `src/renderer.js`：主窗口前端。会话、消息渲染、输入框、Agent 选择、技能、MCP、设置、目录菜单、终端卡片和前端事件。
- `src/canvas-ui.js`：项目工作区前端。项目管理、工单 tab、任务 tab、Git tab、后台任务、项目知识、工单/任务详情、问卷、通知和画布。
- `server/tickets.js`：工单与任务服务。工单生命周期、架构师会话、任务会话、报告、流水分页、工单/任务工具后端。
- `src/deepseek.js`：模型网关客户端。消息序列化、流式响应、工具轮、并行工具执行、上下文压缩。
- `src/tools.js`：工具注册表。工具权限、`batch` 调度、文件锁、并行安全分类、Web 搜索。
- `src/store.js`：SQLite 会话/项目/运行/系统节点持久化，设置文件兼容层。
- `llm-gateway/`：独立模型网关，包含 provider catalog、协议适配和传输层。

## 运行约束

- 前端页面使用经典 `<script>`，共享全局作用域；不要随意改文件名或加载顺序。
- `server/` 与 `src/tools/` 运行在 Node；`src/` 其余文件运行在 Chromium。
- 工单/任务详情页通过 iframe 嵌入工作区，但也可以独立窗口打开。
- 工单列表归档只返回最近一页，滚动时通过 `/api/tickets/archive` 继续读取。
- 工单模型在创建时固定；继续任务只能改 Agent 和推理强度。
- 后端启动时会把上次仍处于 `running` / `queued` 的 run 标记为 `interrupted`，并扫描未完成工单：执行中的任务和架构师轮次会带恢复提示自动续跑；如果 run 已经结束但工单状态还没落盘，则直接补记完成结果。
- 当前执行通过工单的 `architectRun` 和任务 `runs[].runId` 持久化，恢复不依赖内存中的 watcher。自动恢复连续 3 次中断后会停止并把工单置为阻塞，等待人工重新开始，避免异常状态下无限重试。
- 工单未结束时，工单详情的“思考”和任务详情的“对话”底部提供继续输入：提交内容作为新的用户消息发送到当前对话（临时工单发给项目经理，正式工单发给架构师，任务对话发给任务 Agent），由模型根据当前对话和工单状态决定下一步。

## `src/` 文件清单

| 文件 | 职责 |
| --- | --- |
| `src/main.js` | Electron 主进程、窗口与后端生命周期 |
| `src/preload.js` | 主进程与页面之间的受限 IPC 桥 |
| `src/index.html` | 主窗口 DOM 骨架 |
| `src/renderer.js` | 聊天、会话、Agent、技能、MCP、设置和主窗口事件 |
| `src/store.js` | SQLite/设置持久化层 |
| `src/deepseek.js` | 模型流式调用、工具轮、上下文压缩 |
| `src/agent-defaults.js` | 内置 Agent、提示词、工具权限、任务规则 |
| `src/tools.js` | 工具注册、权限、并行调度、batch、Web 搜索 |
| `src/tools/agent.js` | `question` 工具 |
| `src/tools/chrome.js` | Chrome 启动、标签、点击、截图、控制台工具 |
| `src/tools/definitions.js` | 工具 JSON Schema 定义 |
| `src/tools/files.js` | 文件读写、编辑、搜索、patch |
| `src/tools/git.js` | 结构化 Git 与 worktree 工具 |
| `src/tools/guard.js` | 路径边界与解析防护 |
| `src/tools/hashline.js` | 基于行哈希的编辑校验 |
| `src/tools/knowledge.js` | 项目知识 CRUD 工具 |
| `src/tools/mouse.js` | Windows 鼠标控制 |
| `src/tools/process.js` | shell、后台服务、进程树和后台状态 |
| `src/tools/system-info.js` | 系统信息工具 |
| `src/tools/tickets.js` | 工单/任务工具适配 |
| `src/tools/viewer.js` | 代码、PDF、HTML 查看器工具 |
| `src/tools/web.js` | Web fetch / HTML 转文本 |
| `src/compaction.js` | 上下文压缩摘要与 token 估算 |
| `src/goal.js` | Goal 模式提示词、审计与继续决策 |
| `src/reasoning.js` | 推理强度规范化 |
| `src/attachments.js` | 图片附件规范化与落盘 |
| `src/project-cache.js` | 项目 `.yah` 缓存目录管理 |
| `src/canvas-store.js` | 画布节点/视图规范化持久化 |
| `src/usage-stats.js` | 用量、耗时、命中率与价格展示 |
| `src/tool-groups.js` | 工具分组 |
| `src/tool-i18n.js` | 工具名称、描述、参数中文化 |
| `src/markdown.js` | GFM、表格、代码、Callout、details、Mermaid |
| `src/code-parse.js` | JS/Python 代码结构、折叠与语言检测 |
| `src/mountain-nav.js` | 长列表右侧滚动导航条 |
| `src/mcp-registry.js` | MCP 工具注册和调用 |
| `src/mcp-ui.js` | MCP 状态、配置、资源、日志界面 |
| `src/archive-ui.js` | 归档窗口（未完成子会话） |
| `src/canvas-ui.js` | 项目工作区全部页面与交互 |
| `src/ticket-shared.js` | 工单/任务窗口共享的 DOM、请求、折叠步骤与用量渲染 |
| `src/tickets-window.js` | 工单列表、工单详情、任务详情页逻辑 |
| `src/tasks-window.js` | 任务列表、任务详情、对话页逻辑 |
| `src/content.js` | 代码/PDF/HTML/文本查看器 |
| `src/index.html` | 主窗口骨架 |
| `src/tickets.html` | 工单列表页 |
| `src/ticket.html` | 工单详情页 |
| `src/tasks.html` | 任务列表/详情页 |
| `src/content.html` | 内容查看器页 |
| `src/styles.css` | 全局主题、主窗口、设置、MCP、Agent 配置、内容页 |
| `src/canvas.css` | 项目工作区、画布、工单/任务概览、Git、知识、问卷 |
| `src/tickets.css` | 工单/任务列表与详情、对话、报告、流水 |
| `src/content.css` | 内容查看器、代码、PDF、标注 |
| `src/archive.css` | 归档窗口 |
| `src/chat-window.css` | 独立聊天窗口覆盖样式 |
| `src/titlebar.css` | 自定义标题栏 |
| `src/resize.js` | 窗口缩放拖拽 |
| `src/resize.css` | 缩放热区 |
| `src/vendor/` | 第三方 Mermaid、Prism、PDF.js 资源；按需加载 |

## `server/` 文件清单

| 文件 | 职责 |
| --- | --- |
| `server/index.js` | HTTP/SSE 服务、路由、静态文件、远程鉴权、窗口 API |
| `server/runner.js` | 单次 Agent run 生命周期、工具上下文、审批/问题、事件发布 |
| `server/tickets.js` | 工单、架构师、任务、报告、流水、分页 |
| `server/system-nodes.js` | 审批、问卷、后台任务等系统节点 |
| `server/git-graph.js` | Git 路线图读取与 Mermaid 数据 |
| `server/git-worktrees.js` | Git 仓库初始化、worktree、分支和任务提交 |
| `server/knowledge.js` | 项目知识存储与校验 |
| `server/skills.js` | 文件 Skill、MCP Skill、系统 Skill 解析 |
| `server/agents.js` | Agent 配置读取 |
| `server/context.js` | AGENTS.md / 项目上下文注入 |
| `server/llm.js` | 模型网关配置读取与规范化 |
| `server/usage.js` | 上游额度/用量查询 |
| `server/mcp/client.js` | MCP JSON-RPC 客户端 |
| `server/mcp/config.js` | MCP 配置规范化 |
| `server/mcp/format.js` | MCP 工具/资源/提示词结果格式化 |
| `server/mcp/manager.js` | MCP 连接池、自动重连、工具/资源/提示词列表 |
| `server/mcp/opencode.js` | OpenCode MCP 配置兼容读取 |
| `server/mcp/transport.js` | STDIO / Streamable HTTP / legacy SSE 传输 |

## `llm-gateway/` 文件清单

| 文件 | 职责 |
| --- | --- |
| `llm-gateway/bin/yah-llm-gateway.js` | 网关 CLI（serve / providers） |
| `llm-gateway/src/catalog.js` | Provider 与模型目录 |
| `llm-gateway/src/client.js` | 客户端请求封装 |
| `llm-gateway/src/config.js` | 网关配置 |
| `llm-gateway/src/events.js` | 流式事件 |
| `llm-gateway/src/gateway.js` | 请求路由、重试、统一响应 |
| `llm-gateway/src/index.js` | 网关模块导出 |
| `llm-gateway/src/providers.json` | Provider 元数据 |
| `llm-gateway/src/server.js` | OpenAI 兼容 HTTP 服务 |
| `llm-gateway/src/transport.js` | HTTP/SSE 传输 |
| `llm-gateway/src/protocols/anthropic.js` | Anthropic 协议 |
| `llm-gateway/src/protocols/azure.js` | Azure OpenAI 协议 |
| `llm-gateway/src/protocols/bedrock.js` | AWS Bedrock 协议 |
| `llm-gateway/src/protocols/cohere.js` | Cohere 协议 |
| `llm-gateway/src/protocols/gemini.js` | Gemini 协议 |
| `llm-gateway/src/protocols/openai-chat.js` | OpenAI Chat Completions 协议 |
| `llm-gateway/src/protocols/openai-responses.js` | OpenAI Responses 协议 |

## 工具与验证

| 文件 | 职责 |
| --- | --- |
| `scripts/check.js` | 编译前静态检查：全部 JS 语法、CSS 括号、HTML 静态资源引用 |
| `package.json` | `npm start` / `npm run check` / `npm run server` |
| `start-server.cmd` | 以 Electron Node 运行时启动本地/远程后端 |
| `stop-server.cmd` | 按 `%APPDATA%\yah\server.pid` 停止后端 |
| `start-tunnel.cmd` | 通过 cloudflared 暴露远程端口 |
| `assets/yah.ico` | 应用窗口图标 |
| `assets/fonts/` | 界面字体（Regular / Medium / SemiBold / Bold） |
| `src/vendor/` | Mermaid、Prism、PDF.js 等第三方运行时 |
| `.gitignore` | 排除 node_modules、dist、日志和系统文件 |

```bash
npm run check
```

## 本轮重构删除

- `server/YahJobRunner.cs`：旧 Windows Job Object 后台执行器，已由 Node 后台进程工具取代，无引用。
- `bin/yah-job-runner.exe`：同上的旧二进制，无引用。
- `src/canvas.css` 旧项目知识树/编辑器选择器：现界面使用知识卡片 + 内联编辑，旧树形 UI 已不存在。
- `src/tickets.css` 旧工单头部、统计卡、进度条、状态面板、旧任务详情/对话侧栏选择器：现界面使用工作区 iframe 和任务卡片。
- `src/canvas-ui.js` / `src/canvas.css` 旧调度器、Mission、Orchestrator 日志、Report Hub 和系统报告节点界面：服务端已不再创建这些节点，保留的旧节点在启动时清理。
- 未使用的设计变量：旧聊天气泡色、窗口 tint、旧 ticket gap 等。
- 空的旧 CSS 媒体查询和未使用的 `.md-blockquote` / `.md-table-wrap` 选择器。
- `assets/fonts/AlibabaPuHuiTi-3-95-ExtraBold.woff2`：800 字重只用于少量小标签和水印，统一降到 700，删除约 5.4 MB 字体资源。

## 检查结果

- `npm run check`：77 个 JS、8 个 CSS、5 个 HTML 全部通过。
- 主窗口、项目工作区、工单/任务详情、Agent 配置窗口均重新加载验证。
