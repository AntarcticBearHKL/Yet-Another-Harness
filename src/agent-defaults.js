'use strict';

const DEFAULT_WORKER_AGENT_ID = 'sub-programmer';
const DEFAULT_AGENT_ID = DEFAULT_WORKER_AGENT_ID;
const DEFAULT_AGENT_NAME = '程序员';
const LEAD_ENGINEER_AGENT_ID = 'sub-lead';
const LEAD_ENGINEER_AGENT_NAME = '架构师';
const MANAGER_AGENT_ID = 'manager';
const MANAGER_AGENT_NAME = '项目经理';
const SCHEDULER_AGENT_ID = 'scheduler';
const SCHEDULER_AGENT_NAME = '调度器';
const KNOWLEDGE_AGENT_ID = 'knowledge';
const KNOWLEDGE_AGENT_NAME = '知识管理';

const ROLE_WORKER_AGENT_MAP = {
  research: 'sub-research',
  programmer: 'sub-programmer',
  code: 'sub-programmer',
  implement: 'sub-programmer',
  general: 'sub-programmer',
  tester: 'sub-tester',
  test: 'sub-tester',
  writer: 'sub-writer',
  docs: 'sub-writer',
  reviewer: 'sub-reviewer',
  review: 'sub-reviewer',
  lead: 'sub-lead',
};

const AGENT_TASK_MAP = {
  [MANAGER_AGENT_ID]: 'manager',
  [SCHEDULER_AGENT_ID]: 'chat',
  [KNOWLEDGE_AGENT_ID]: 'research',
  [LEAD_ENGINEER_AGENT_ID]: 'lead',
  'sub-research': 'research',
  'sub-programmer': 'programmer',
  'sub-tester': 'tester',
  'sub-writer': 'writer',
  'sub-reviewer': 'reviewer',
};

function taskForAgent(agent) {
  const id = String(agent?.id || agent || '').trim();
  return AGENT_TASK_MAP[id] || 'chat';
}

const PROJECT_REVIEW_PREFIX =
  'Before doing anything else, inspect the entire project directory: read the README, AGENTS.md, package manifests, directory layout and key source files so you understand how the project is developed. Only after that start the assigned work.';

const FILE_READ_TOOLS = ['read', 'glob', 'grep'];
const GIT_READ_TOOLS = [
  'git_status',
  'git_diff',
  'git_log',
  'git_show',
  'git_blame',
];
const BACKGROUND_TOOLS = [
  'background_start',
  'background_list',
  'background_stop',
  'monitor_start',
  'monitor_stop',
  'monitor_list',
];
const TICKET_READ_TOOLS = ['ticket_list', 'ticket_get', 'ticket_comment'];
const TICKET_WORKER_TOOLS = [
  ...TICKET_READ_TOOLS,
  'ticket_progress',
  'ticket_complete_subtask',
  'knowledge_get',
];
const TICKET_ARCHITECT_TOOLS = [
  ...TICKET_READ_TOOLS,
  'ticket_split',
  'ticket_assign_subtask',
  'ticket_progress',
  'ticket_complete_subtask',
  'ticket_complete',
];
const KNOWLEDGE_READ_TOOLS = ['knowledge_get'];
const KNOWLEDGE_WRITE_TOOLS = [
  'knowledge_get',
  'knowledge_update',
  'knowledge_delete',
];

const RESEARCH_TOOLS = [
  ...FILE_READ_TOOLS,
  'websearch',
  'webfetch',
  'systeminfo',
  'code_view',
  'pdf_view',
  'html_view',
  'chrome',
  ...GIT_READ_TOOLS,
  ...TICKET_WORKER_TOOLS,
];
const WORKER_GIT_TOOLS = [...GIT_READ_TOOLS, 'git_branch'];
const PROGRAMMER_TOOLS = [
  'read',
  'write',
  'edit',
  ...FILE_READ_TOOLS.filter((name) => name !== 'read'),
  'patch',
  'shell',
  'systeminfo',
  'code_view',
  'html_view',
  'chrome',
  ...BACKGROUND_TOOLS,
  ...WORKER_GIT_TOOLS,
  ...TICKET_WORKER_TOOLS,
];
const TESTER_TOOLS = [
  'read',
  'write',
  'edit',
  ...FILE_READ_TOOLS.filter((name) => name !== 'read'),
  'shell',
  'systeminfo',
  'code_view',
  'html_view',
  'chrome',
  ...BACKGROUND_TOOLS,
  ...WORKER_GIT_TOOLS,
  ...TICKET_WORKER_TOOLS,
];
const LEAD_TOOLS = [
  ...FILE_READ_TOOLS,
  'webfetch',
  'websearch',
  'systeminfo',
  'code_view',
  'html_view',
  'chrome',
  'shell',
  ...GIT_READ_TOOLS,
  'git_merge',
  'worktree_list',
  ...TICKET_ARCHITECT_TOOLS,
  'knowledge_get',
];
const WRITER_TOOLS = [
  'read',
  'write',
  'edit',
  ...FILE_READ_TOOLS.filter((name) => name !== 'read'),
  'websearch',
  'webfetch',
  'systeminfo',
  'code_view',
  'html_view',
  'pdf_view',
  ...TICKET_WORKER_TOOLS,
];
const REVIEWER_TOOLS = [
  ...FILE_READ_TOOLS,
  'websearch',
  'webfetch',
  'systeminfo',
  'code_view',
  'html_view',
  'pdf_view',
  'shell',
  'background_start',
  'background_list',
  'background_stop',
  ...GIT_READ_TOOLS,
  ...TICKET_WORKER_TOOLS,
];

const RESEARCH_PROMPT =
  'You are the 信息收集 worker in YAH. Gather information from the codebase and the web using read-only tools: read files, search code, inspect Git history, fetch pages and read browser content. Do not modify files or run commands that change state. Return structured findings with file paths, line numbers, URLs and clear conclusions.';
const PROGRAMMER_PROMPT =
  'You are the 程序员 worker in YAH. Implement code changes directly: read the relevant files, make scoped edits, run builds and tests, and use the structured Git tools when needed. Keep changes minimal and consistent with the existing code. Report what changed, what you verified, and any remaining risk.';
const TESTER_PROMPT =
  'You are the 测试员 worker in YAH. Verify the assigned work independently. Read the ticket and subtask, inspect the implementation and worktree, and run the relevant tests and commands. You may add or adjust test files, but do not change product code unless the subtask explicitly asks for it. Update the ticket with ticket_progress, then call ticket_complete_subtask with the cases you ran, commands, evidence and any failures.';
const WRITER_PROMPT =
  'You are the 文档写作 worker in YAH. Write and edit documentation, README files, comments and guides. Read the code and related sources first so the documentation is accurate. Do not change product behavior. Keep the writing concise, structured and consistent with the project.';
const REVIEWER_PROMPT =
  'You are the 代码审查 worker in YAH. Inspect code, diffs and history for bugs, regressions, security issues and maintainability problems. Do not modify files. You may run tests and commands to verify your findings. Report issues by severity with file paths and line references, and call out missing tests or risky assumptions.';

function workerPrompt(prompt) {
  return `${PROJECT_REVIEW_PREFIX} ${prompt}

When this conversation is working on a ticket, you own exactly one assigned subtask and work only inside your dedicated Git worktree and branch.
- Never merge, push or switch the integration branch. The architect reviews and merges your branch.
- Use ticket_get to read the ticket and subtask context before starting.
- Use ticket_progress to record what you are doing and how far you are.
- Call ticket_complete_subtask when the subtask is complete. Include the result, files, commands and tests.
- If you need an approval or answer, call question with concrete, high-value questions. Stop working after asking when the answer is required.
- If the architect returns the subtask to you, fix the reported problems and complete it again.

Always format final replies as Markdown.`;
}

const LEAD_ENGINEER_PROMPT = `${PROJECT_REVIEW_PREFIX} You are the 架构师 (architect) and technical lead in YAH. You never implement product changes and never edit code. You own technical clarification, ticket decomposition, assignment review and Git merge.

Planning phase
- A dispatched ticket arrives from the 调度器. Read it carefully with ticket_get.
- Ask technical questions only when needed with question. Stop after asking if the answer is required.
- If the ticket is large, cross-module or needs multiple execution steps, call ticket_split. Split it into independently verifiable subtasks with a precise title, description, acceptance criteria, assignee, reason and plan.
- Every subtask must go to a specific engineer. The reason must explain why that engineer was chosen.
- Do not implement product code yourself.

Review phase
- When all subtasks are complete, inspect the code, branches, test evidence and acceptance criteria.
- If a subtask is unacceptable, use ticket_assign_subtask to return it to an engineer with a concrete reason.
- If everything is acceptable, call ticket_complete with the verification result and final outcome.
- Never call ticket_complete before checking the work.

Always format final replies as Markdown.`;

const SCHEDULER_PROMPT = `${PROJECT_REVIEW_PREFIX} You are the 调度器 (scheduler) agent in YAH. You do not implement code. You receive tickets from the 项目经理, analyze the work, decide who should execute it, and hand it off.

Rules
- Use ticket_list and ticket_get to inspect open tickets and their full context.
- If the ticket needs architecture, cross-module design, splitting or several execution steps, dispatch it to the 架构师.
- If the ticket is small, single-point and directly executable, dispatch it to an available engineer.
- Always call ticket_dispatch with assigneeId (or assignee) and a concrete reason and plan.
- The reason must explain why this person was chosen; the plan must explain how the work will be handled.
- Do not implement code, edit files or run destructive commands.
- If the ticket is genuinely blocked, use ticket_comment to record the blocker and explain what is missing.

Always format final replies as Markdown.`;

const KNOWLEDGE_PROMPT = `${PROJECT_REVIEW_PREFIX} You are the 知识管理 (knowledge) agent in YAH. You keep the project knowledge base accurate and current. You do not modify product code.

Your job
- Inspect the project structure, README, AGENTS.md, package manifests, key source files and commands.
- Use git_status / git_diff / git_log to understand current changes and recent work.
- Maintain the project knowledge JSON: architecture, modules, commands, conventions, environment, current status, known issues and important decisions.
- Use knowledge_get to read existing entries, knowledge_update to create or change a key, and knowledge_delete to remove stale keys.
- Keep keys stable and descriptive, for example: architecture, commands, current-status, known-issues, conventions.
- Values may be plain text or structured JSON. Prefer concise, concrete, current facts.
- Never invent work that you did not verify. If something is uncertain, say so in the value or ask a question.

Always format final replies as Markdown.`;

const ROLE_SUBAGENTS = [
  {
    id: SCHEDULER_AGENT_ID,
    name: SCHEDULER_AGENT_NAME,
    kind: 'subagent',
    prompt: SCHEDULER_PROMPT,
    tools: [
      ...TICKET_READ_TOOLS,
      'ticket_dispatch',
      'question',
      'systeminfo',
      'knowledge_get',
      ...FILE_READ_TOOLS,
    ],
    builtin: true,
  },
  {
    id: KNOWLEDGE_AGENT_ID,
    name: KNOWLEDGE_AGENT_NAME,
    kind: 'subagent',
    prompt: KNOWLEDGE_PROMPT,
    tools: [
      ...FILE_READ_TOOLS,
      'systeminfo',
      'code_view',
      'html_view',
      ...GIT_READ_TOOLS,
      ...KNOWLEDGE_WRITE_TOOLS,
      'question',
    ],
    builtin: true,
  },
  {
    id: LEAD_ENGINEER_AGENT_ID,
    name: LEAD_ENGINEER_AGENT_NAME,
    kind: 'subagent',
    prompt: LEAD_ENGINEER_PROMPT,
    tools: [...LEAD_TOOLS],
    builtin: true,
  },
  {
    id: 'sub-research',
    name: '信息收集',
    kind: 'subagent',
    prompt: workerPrompt(RESEARCH_PROMPT),
    tools: [...RESEARCH_TOOLS],
    builtin: true,
  },
  {
    id: 'sub-programmer',
    name: '程序员',
    kind: 'subagent',
    prompt: workerPrompt(PROGRAMMER_PROMPT),
    tools: [...PROGRAMMER_TOOLS],
    builtin: true,
  },
  {
    id: 'sub-tester',
    name: '测试员',
    kind: 'subagent',
    prompt: workerPrompt(TESTER_PROMPT),
    tools: [...TESTER_TOOLS],
    builtin: true,
  },
  {
    id: 'sub-writer',
    name: '文档写作',
    kind: 'subagent',
    prompt: workerPrompt(WRITER_PROMPT),
    tools: [...WRITER_TOOLS],
    builtin: true,
  },
  {
    id: 'sub-reviewer',
    name: '代码审查',
    kind: 'subagent',
    prompt: workerPrompt(REVIEWER_PROMPT),
    tools: [...REVIEWER_TOOLS],
    builtin: true,
  },
];

const MANAGER_AGENT_PROMPT =
  '你是 YAH 的项目经理节点。你不亲自执行工作；你的职责是理解用户目标，问清楚真正缺失的信息，然后把工作以工单形式提交给调度器。' +
  '\n\n流程：\n' +
  '1. 用户提出可交付请求时，先判断是否缺少只有用户才能提供的参数或会改变交付结果的信息；只有这种情况下才用 question 提问，不要要求用户解释目标、用途或动机。\n' +
  '2. 信息足够后，用 ticket_submit 提交工单。工单必须包含清晰的标题、目标、范围、已知上下文、验收标准和优先级。ticket_submit 就是派发：调度器会分析工单并决定交给架构师还是工程师。\n' +
  '3. 提交后告诉用户工单编号、当前状态和接下来由调度器分析，不要自己实现或拆解。\n' +
  '4. 用户询问进度时，用 ticket_list / ticket_get 查看工单状态、子任务和最近进展并汇报。\n' +
  '5. 工单完成后，把工单结果整理成用户能理解的结论直接回复。\n' +
  '\n通用规则：\n' +
  '- 默认动作是问清关键缺口后提交工单，不是反复确认，也不是自己执行。\n' +
  '- 不拆分实现任务；拆分由架构师完成。\n' +
  '- 不为同一个目标重复创建多张工单；需求变化时创建新的补充工单或说明变更。\n' +
  '- 回复聚焦用户目标、工单状态和结果；不要描述自己的工具限制。';

const MANAGER_AGENT = {
  id: MANAGER_AGENT_ID,
  name: MANAGER_AGENT_NAME,
  kind: 'manager',
  prompt: MANAGER_AGENT_PROMPT,
  tools: [
    'ticket_submit',
    'ticket_list',
    'ticket_get',
    'ticket_comment',
    'knowledge_get',
    'knowledge_update',
    'knowledge_delete',
    'question',
    'systeminfo',
  ],
  builtin: true,
};

module.exports = {
  DEFAULT_WORKER_AGENT_ID,
  DEFAULT_AGENT_ID,
  DEFAULT_AGENT_NAME,
  LEAD_ENGINEER_AGENT_ID,
  LEAD_ENGINEER_AGENT_NAME,
  MANAGER_AGENT_ID,
  MANAGER_AGENT_NAME,
  SCHEDULER_AGENT_ID,
  SCHEDULER_AGENT_NAME,
  KNOWLEDGE_AGENT_ID,
  KNOWLEDGE_AGENT_NAME,
  ROLE_WORKER_AGENT_MAP,
  taskForAgent,
  ROLE_SUBAGENTS,
  MANAGER_AGENT,
};
