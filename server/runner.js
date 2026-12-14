'use strict';

const crypto = require('node:crypto');
const store = require('../src/store');
const deepseek = require('../src/deepseek');
const attachments = require('../src/attachments');
const { ensureYahDirs } = require('../src/project-cache');
const { ensureAgentsMd } = require('./context');
const { getAgent } = require('./agents');
const llm = require('./llm');
const {
  DEFAULT_WORKER_AGENT_ID,
  taskForAgent,
} = require('../src/agent-defaults');
const { normalizeReasoningEffort } = require('../src/reasoning');
const {
  buildAuditPrompt,
  parseAuditAnswer,
  decideProgress,
  buildContinuationPrompt,
  usageTokens,
} = require('../src/goal');

const activeRuns = new Map();
const sessionRuns = new Map();
const subscribers = new Map();
const backgroundSubscribers = new Set();
const pendingApprovals = new Map();
const pendingQuestions = new Map();
const sessionAgentConfigs = new Map();

function gatewayFor(settings, agentConfig, sessionId, task = '', model = '') {
  let config;
  try {
    config = llm.getConfig();
  } catch {
    return null;
  }
  if (config.models.length === 0) return null;
  const selected = String(model || '').trim();
  const modelConfig = config.models.find((item) => item.id === selected);
  const modelId = modelConfig?.id || llm.FLASH_MODEL_ID;
  return {
    configFile: llm.configFile(),
    model: modelId,
    provider: modelConfig?.provider || llm.FLASH_PROVIDER,
    task: task || taskForAgent(agentConfig),
    apiKey: String(
      process.env.OPENCODE_API_KEY || settings.apiKey || ''
    ).trim(),
  };
}

function subscribe(sessionId, fn) {
  if (!subscribers.has(sessionId)) subscribers.set(sessionId, new Set());
  subscribers.get(sessionId).add(fn);
  return () => {
    const set = subscribers.get(sessionId);
    if (!set) return;
    set.delete(fn);
    if (set.size === 0) subscribers.delete(sessionId);
  };
}

function publish(event) {
  const set = subscribers.get(event.sessionId);
  if (!set) return;
  for (const fn of [...set]) {
    try {
      fn(event);
    } catch (error) {
      console.error('event subscriber failed', error);
    }
  }
}

function subscribeBackground(fn) {
  backgroundSubscribers.add(fn);
  return () => backgroundSubscribers.delete(fn);
}

function publishBackground(event) {
  for (const fn of [...backgroundSubscribers]) {
    try {
      fn(event);
    } catch (error) {
      console.error('background subscriber failed', error);
    }
  }
}

function publishGlobal(event) {
  if (!event || !event.type) return;
  publishBackground(event);
}

const EPHEMERAL_EVENTS = new Set([
  'assistant.delta',
  'assistant.timing',
  'request.body',
  'usage',
]);

function emit(sessionId, runId, type, payload = {}) {
  try {
    if (EPHEMERAL_EVENTS.has(type)) {
      const event = {
        sessionId,
        runId,
        type,
        payload,
        live: true,
      };
      publish(event);
      return event;
    }
    const event = store.appendEvent(sessionId, runId, type, payload);
    publish(event);
    return event;
  } catch (error) {
    console.error('append event failed', type, error);
    return null;
  }
}

function publishLive(sessionId, type, payload = {}) {
  const event = {
    sessionId,
    type,
    runId: null,
    payload,
    live: true,
  };
  if (
    String(type).startsWith('background.') ||
    String(type).startsWith('subagent.')
  ) {
    publishBackground(event);
    return;
  }
  publish(event);
}

function requestToolApproval(sessionId, runId, request) {
  return new Promise((resolve) => {
    const approvalId = crypto.randomUUID();
    pendingApprovals.set(approvalId, {
      resolve,
      runId,
      sessionId,
    });
    emit(sessionId, runId, 'tool.approval', {
      id: approvalId,
      tool: String(request?.tool || 'file'),
      path: String(request?.path || ''),
      allowedDirs: Array.isArray(request?.allowedDirs)
        ? request.allowedDirs.map(String)
        : [],
    });
  });
}

function isApprovalPending(approvalId) {
  return pendingApprovals.has(String(approvalId || ''));
}

function resolveApproval(approvalId, approved) {
  const entry = pendingApprovals.get(String(approvalId || ''));
  if (!entry) return false;
  pendingApprovals.delete(String(approvalId));
  const allowed = Boolean(approved);
  entry.resolve({
    approved: allowed,
    reason: allowed ? 'approved' : 'denied',
  });
  publishLive(entry.sessionId, 'tool.approval.resolved', {
    id: String(approvalId),
    approved: allowed,
    reason: allowed ? 'approved' : 'denied',
  });
  return true;
}

function denyRunApprovals(runId) {
  for (const [approvalId, entry] of pendingApprovals) {
    if (entry.runId !== runId) continue;
    pendingApprovals.delete(approvalId);
    entry.resolve({ approved: false, reason: 'cancelled' });
  }
}

function questionTimeoutMs(timeoutSeconds) {
  const seconds = Math.max(
    15,
    Math.min(3600, Math.round(Number(timeoutSeconds) || 300))
  );
  return seconds * 1000;
}

function armQuestionTimer(questionId, entry) {
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    if (!pendingQuestions.has(questionId)) return;
    pendingQuestions.delete(questionId);
    entry.timer = null;
    entry.resolve({
      answers: [],
      timedOut: true,
      timeoutSeconds: entry.timeoutSeconds,
    });
    publishLive(entry.sessionId, 'tool.question.resolved', {
      id: String(questionId),
      answers: [],
      cancelled: false,
      timedOut: true,
    });
  }, questionTimeoutMs(entry.timeoutSeconds));
}

function requestQuestions(sessionId, runId, questions, options = {}) {
  return new Promise((resolve) => {
    const questionId = crypto.randomUUID();
    const mode = options?.mode === 'timed' ? 'timed' : 'blocking';
    const timeoutSeconds =
      mode === 'timed'
        ? Math.max(
            15,
            Math.min(
              3600,
              Math.round(Number(options?.timeoutSeconds) || 300)
            )
          )
        : 0;
    const entry = {
      resolve,
      runId,
      sessionId,
      mode,
      timeoutSeconds,
      timer: null,
    };
    pendingQuestions.set(questionId, entry);
    if (mode === 'timed') armQuestionTimer(questionId, entry);
    emit(sessionId, runId, 'tool.question', {
      id: questionId,
      questions: Array.isArray(questions) ? questions : [],
      mode,
      timeoutSeconds,
    });
  });
}

function heartbeatQuestion(questionId) {
  const id = String(questionId || '');
  const entry = pendingQuestions.get(id);
  if (!entry || entry.mode !== 'timed' || !entry.timer) return false;
  armQuestionTimer(id, entry);
  return true;
}

function isQuestionPending(questionId) {
  return pendingQuestions.has(String(questionId || ''));
}

function resolveQuestions(questionId, body) {
  const id = String(questionId || '');
  const entry = pendingQuestions.get(id);
  if (!entry) return false;
  pendingQuestions.delete(id);
  if (entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
  entry.resolve({
    answers: Array.isArray(body?.answers) ? body.answers : [],
    cancelled: body?.cancelled === true,
    timedOut: body?.timedOut === true,
    timeoutSeconds: entry.timeoutSeconds,
  });
  publishLive(entry.sessionId, 'tool.question.resolved', {
    id,
    answers: Array.isArray(body?.answers) ? body.answers : [],
    cancelled: body?.cancelled === true,
    timedOut: body?.timedOut === true,
  });
  return true;
}

function denyRunQuestions(runId) {
  for (const [questionId, entry] of pendingQuestions) {
    if (entry.runId !== runId) continue;
    pendingQuestions.delete(questionId);
    if (entry.timer) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    entry.resolve({ answers: [], cancelled: true, timedOut: false });
  }
}

function findStep(message, kind, round) {
  let step = message.steps.find(
    (entry) => entry.kind === kind && entry.round === round
  );
  if (!step) {
    step = { kind, text: '', round };
    message.steps.push(step);
  }
  return step;
}

function persist(state) {
  try {
    store.updateMessage(state.sessionId, state.agentSeq, state.agent);
  } catch (error) {
    console.error('persist agent message failed', error);
  }
}

function schedulePersist(state) {
  if (state.persistTimer) return;
  state.persistTimer = setTimeout(() => {
    state.persistTimer = null;
    persist(state);
  }, 250);
}

function scheduleTextPersist(state) {
  if (state.textPersistTimer) return;
  state.textPersistTimer = setTimeout(() => {
    state.textPersistTimer = null;
    try {
      store.updateMessageText(
        state.sessionId,
        state.agentSeq,
        state.agent.text || ''
      );
    } catch (error) {
      console.error('persist agent text failed', error);
    }
  }, 500);
}

function flushPersist(state) {
  if (state.persistTimer) {
    clearTimeout(state.persistTimer);
    state.persistTimer = null;
  }
  if (state.textPersistTimer) {
    clearTimeout(state.textPersistTimer);
    state.textPersistTimer = null;
  }
  persist(state);
}

function sanitizeStoredRequest(body) {
  if (!body || typeof body !== 'object') return body;
  for (const message of Array.isArray(body.messages) ? body.messages : []) {
    if (!Array.isArray(message?.content)) continue;
    for (const part of message.content) {
      if (part?.type !== 'image_url') continue;
      const url = String(part.image_url?.url || '');
      if (url.startsWith('data:')) {
        part.image_url.url = '[image data]';
      }
    }
  }
  return body;
}

function goalCheckStep({ verdict, reason, scores, checked, goal, turnsUsed }) {
  return {
    kind: 'goal',
    label: verdict,
    text: reason || '',
    name: checked ? 'audit' : 'audit unavailable',
    ok: verdict === 'continue' || verdict === 'complete',
    metrics: {
      scores: scores || null,
      checked: Boolean(checked),
      turn: turnsUsed,
      tokensUsed: goal.tokensUsed || 0,
      tokenBudget: goal.tokenBudget || null,
      maxTurns: goal.maxTurns,
      objective: goal.objective,
      at: Date.now(),
    },
  };
}

async function evaluateGoal({
  sessionId,
  runId,
  apiKey,
  gateway = null,
  finalText,
  usage,
  agent,
  agentSeq,
  signal,
}) {
  const session = store.getSession(sessionId);
  const goal = session?.goal;
  if (!goal || goal.status !== 'active') return null;

  const tokensUsed = (goal.tokensUsed || 0) + usageTokens(usage);
  const turnsUsed = (goal.turnsUsed || 0) + 1;
  const maxTurns = goal.maxTurns;
  let verdict = 'continue';
  let reason = '';
  let scores = null;
  let checked = false;
  let auditFailStreak = goal.auditFailStreak || 0;

  if (typeof goal.tokenBudget === 'number' && tokensUsed >= goal.tokenBudget) {
    verdict = 'budgetLimited';
    reason = 'token budget reached';
  } else if (turnsUsed >= maxTurns) {
    verdict = 'blocked';
    reason = 'auto-continuation limit reached';
  } else if (!String(finalText || '').trim()) {
    verdict = 'blocked';
    reason = 'empty assistant turn';
  } else {
    try {
      const answer = await deepseek.runAudit({
        apiKey,
        gateway,
        prompt: buildAuditPrompt({
          objective: goal.objective,
          answer: finalText,
        }),
        signal,
        sessionId,
      });
      scores = parseAuditAnswer(answer);
    } catch (error) {
      if (signal?.aborted) return null;
      console.warn('goal audit failed', error?.message || error);
    }
    if (scores) {
      verdict = decideProgress(scores);
      checked = true;
      auditFailStreak = 0;
      reason =
        verdict === 'complete'
          ? 'verified by audit'
          : verdict === 'blocked'
            ? 'waiting for user input'
            : '';
    } else {
      auditFailStreak += 1;
      if (auditFailStreak >= 2) {
        verdict = 'blocked';
        reason = 'progress audit unavailable';
      } else {
        verdict = 'continue';
        reason = 'progress audit unavailable (continuing unchecked)';
      }
    }
  }

  const latest = store.getSession(sessionId)?.goal;
  if (!latest || latest.id !== goal.id || latest.status !== 'active') {
    return null;
  }

  const nextGoal = {
    ...goal,
    status: verdict === 'continue' ? 'active' : verdict,
    statusReason: reason,
    tokensUsed,
    turnsUsed,
    auditFailStreak,
    updatedAt: Date.now(),
    lastCheck: { verdict, scores, checked, at: Date.now() },
  };
  store.updateSessionGoal(sessionId, nextGoal);
  const step = goalCheckStep({
    verdict,
    reason,
    scores,
    checked,
    goal: nextGoal,
    turnsUsed,
  });
  agent.steps.push(step);
  emit(sessionId, runId, 'goal.check', {
    messageSeq: agentSeq,
    step,
    goal: nextGoal,
  });
  emit(sessionId, runId, 'goal.updated', { goal: nextGoal });
  return {
    continue: verdict === 'continue',
    goal: nextGoal,
    maxTurns,
  };
}

function pauseGoal(sessionId, runId) {
  const session = store.getSession(sessionId);
  const goal = session?.goal;
  if (!goal || goal.status !== 'active') return;
  const next = {
    ...goal,
    status: 'paused',
    statusReason: 'paused after abort',
    updatedAt: Date.now(),
  };
  store.updateSessionGoal(sessionId, next);
  emit(sessionId, runId, 'goal.updated', { goal: next });
}

function blockGoal(sessionId, runId, reason) {
  const session = store.getSession(sessionId);
  const goal = session?.goal;
  if (!goal || goal.status !== 'active') return;
  const next = {
    ...goal,
    status: 'blocked',
    statusReason: String(reason || 'assistant turn failed').slice(0, 200),
    updatedAt: Date.now(),
  };
  store.updateSessionGoal(sessionId, next);
  emit(sessionId, runId, 'goal.updated', { goal: next });
}

function startGoalContinuation(sessionId, goal, maxTurns) {
  try {
    startRun({
      sessionId,
      text: buildContinuationPrompt(goal, maxTurns),
      runId: crypto.randomUUID(),
      goalContinuation: true,
    });
  } catch (error) {
    console.error('goal continuation failed', error?.message || error);
  }
}

async function compactSession(sessionId, options = {}) {
  const id = String(sessionId || '').trim();
  if (!id) throw Object.assign(new Error('sessionId is required'), { code: 'bad_request' });
  if (sessionRuns.has(id)) {
    throw Object.assign(new Error('another request is still running'), {
      code: 'busy',
    });
  }
  const session = store.getSession(id);
  if (!session) {
    throw Object.assign(new Error('session not found'), { code: 'not_found' });
  }
  if (session.frozen) {
    throw Object.assign(new Error('session is frozen'), { code: 'frozen' });
  }
  const settings = store.loadSettings();
  const apiKey = String(
    process.env.OPENCODE_API_KEY || settings.apiKey || ''
  ).trim();
  const gateway = gatewayFor(settings, null, id, 'chat');
  if (!apiKey && !gateway) {
    throw Object.assign(new Error('no API key configured'), { code: 'no_key' });
  }
  const result = await deepseek.compactHistory({
    apiKey,
    gateway,
    system: session.system,
    history: session.msgs,
    compaction: session.compaction,
    sessionId: id,
  });
  // The compacted conversation keeps the new checkpoint as its only message.
  // `through` points past that message so the model receives the checkpoint
  // first and skips the stored summary bubble.
  const compaction = { ...result.compaction, through: 1 };
  const metrics = {
    beforeTokens: result.beforeTokens,
    afterTokens: result.afterTokens,
    recentTokens: result.split.recentTokens,
    through: compaction.through,
    auto: false,
    at: Date.now(),
  };
  const step = {
    kind: 'compact',
    label: 'manual',
    text: compaction.summary,
    name: 'manual',
    ok: true,
    metrics,
  };
  const [messageSeq = 0] = store.replaceSessionMessages(id, [
    {
      role: 'Compact',
      text: compaction.summary,
      request: '',
      usage: metrics,
    },
  ]);
  store.updateSessionCompaction(id, compaction);
  if (Array.isArray(options.queue)) {
    store.updateSessionPendingQueue(id, options.queue);
  }

  emit(id, null, 'compaction.done', {
    messageSeq,
    step,
    compaction,
    auto: false,
  });
  return {
    ok: true,
    sessionId: id,
    step,
    compaction,
    beforeTokens: result.beforeTokens,
    afterTokens: result.afterTokens,
  };
}

function composeSystem(session, resolvedAgentConfig, skillsText = '') {
  const agentsMd = ensureAgentsMd(session, store.getProject(session.projectId));
  const agentsMdBlock = agentsMd ? `# AGENTS.md\n${agentsMd}` : '';
  const skillBlock = String(skillsText || '').trim();
  const agentPrompt = String(resolvedAgentConfig?.prompt || '').trim();
  const agentBlock = agentPrompt
    ? `# Agent Context${resolvedAgentConfig?.name ? ` · ${resolvedAgentConfig.name}` : ''}\n${agentPrompt}`
    : '';
  const goal = session.goal;
  // Keep the system prefix stable for prompt caching: the live token/turn
  // counters live in the goal strip and goal audit, not in this block.
  const goalBlock =
    goal && (goal.status === 'active' || goal.status === 'paused')
      ? [
          '# Goal Mode',
          `Objective: ${goal.objective}`,
          `Status: ${goal.status}`,
          'Keep working toward the objective. End every turn with what is done, what was verified, and what remains.',
        ].join('\n')
      : '';
  const nodeConfig = session.nodeConfig || {};
  const nodeRoleBlock =
    session.nodeConfig?.ticketArchitect === true
      ? [
          '# 工单架构师节点',
          `工单: ${nodeConfig.ticketId || 'none'}`,
          `项目经理: ${session.managerId || 'none'}`,
          `Workspace: ${
            Array.isArray(nodeConfig.directories) && nodeConfig.directories.length
              ? nodeConfig.directories.join(' · ')
              : 'none'
          }`,
          '这个会话只属于这一张工单。把工单拆成独立任务，每个任务是一个单独对话；给任务写清 prompt，选择合适 Agent，检查结果，换 Agent / prompt 继续，验收任务，合并分支，最后完成工单。',
          '用 ticket_task_create / ticket_task_update / ticket_task_run / ticket_task_complete 管理任务，用 ticket_report 同步进展，用 knowledge_update 维护项目知识。不要直接实现产品代码。',
        ].join('\n')
      : session.nodeConfig?.ticketTask === true
        ? [
            '# 工单任务节点',
            `工单: ${nodeConfig.ticketId || 'none'}`,
            `任务: ${nodeConfig.taskId || 'none'}`,
            `项目经理: ${session.managerId || 'none'}`,
            `Workspace: ${
              Array.isArray(nodeConfig.directories) && nodeConfig.directories.length
                ? nodeConfig.directories.join(' · ')
                : 'none'
            }`,
            `Branches: ${
              Array.isArray(nodeConfig.branches) && nodeConfig.branches.length
                ? nodeConfig.branches
                    .map((branch) => branch?.branch || '')
                    .filter(Boolean)
                    .join(' · ')
                : 'none'
            }`,
            '这个会话只属于一个任务。只处理这个任务，不要处理其他任务。改动留在自己的 worktree 分支，不要合并或 push。',
            '用 ticket_get 读取任务上下文，用 ticket_report 记录进度、改动、验证和阻塞。架构师会检查结果，可能换一个 Agent 或 prompt 继续同一个任务。',
          ].join('\n')
        : session.nodeRole === 'manager'
          ? [
              '# 项目经理节点',
              `Directories: ${
                Array.isArray(nodeConfig.directories) && nodeConfig.directories.length
                  ? nodeConfig.directories.join(' · ')
                  : 'none'
              }`,
              `Files: ${
                Array.isArray(nodeConfig.files) && nodeConfig.files.length
                  ? nodeConfig.files.join(' · ')
                  : 'none'
              }`,
              '你的对话绑定一张临时工单：收集需求、反问缺失信息，需求确定后调用 ticket_submit 把当前这一段对话转成正式工单并交给专属架构师。之后用 ticket_get / ticket_list 查看任务与报告，把结果整理给用户。不要自己实现或拆解任务。',
            ].join('\n')
          : session.nodeRole === 'work'
            ? [
                '# Work Node',
                `项目经理: ${session.managerId || 'none'}`,
                `Task: ${nodeConfig.task || 'not set'}`,
                `Tools: ${
                  Array.isArray(nodeConfig.tools)
                    ? nodeConfig.tools.length
                    : 'Agent default'
                }`,
                `Skills: ${
                  Array.isArray(nodeConfig.skills)
                    ? nodeConfig.skills.length
                    : 'Agent default'
                }`,
                `Workspace: ${
                  Array.isArray(nodeConfig.directories) && nodeConfig.directories.length
                    ? nodeConfig.directories.join(' · ')
                    : 'none'
                }`,
                `Branches: ${
                  Array.isArray(nodeConfig.branches) && nodeConfig.branches.length
                    ? nodeConfig.branches
                        .map((branch) => branch?.branch || '')
                        .filter(Boolean)
                        .join(' · ')
                    : 'none'
                }`,
                'Inspect the entire project and its development conventions before starting. Keep all changes on your own engineer branch; never merge it yourself.',
                'Use ticket_get to read the current ticket and task. Use ticket_report to record progress and results. The architect reviews the work and merges the branch.',
              ].join('\n')
            : '';
  return [
    session.system || '',
    agentsMdBlock,
    goalBlock,
    agentBlock,
    nodeRoleBlock,
    skillBlock ? `# Active Skills\n${skillBlock}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function describeSession(sessionId, options = {}) {
  const session = store.getSession(sessionId);
  if (!session) return null;
  const agentConfig =
    getAgent(options.agentId || session.agentId) ||
    getAgent(DEFAULT_WORKER_AGENT_ID);
  const sessionToolOverride =
    session.nodeRole !== 'work' &&
    Array.isArray(session.nodeConfig?.tools)
      ? session.nodeConfig.tools.map(String).filter(Boolean)
      : null;
  return {
    sessionId: session.id,
    title: session.title,
    nodeRole: session.nodeRole,
    agent: agentConfig
      ? {
          id: agentConfig.id,
          name: agentConfig.name,
          kind: agentConfig.kind,
          tools: Array.isArray(agentConfig.tools)
            ? agentConfig.tools.map(String)
            : [],
        }
      : null,
    tools: sessionToolOverride ||
      (Array.isArray(agentConfig?.tools) ? agentConfig.tools.map(String) : []),
    system: composeSystem(session, agentConfig, ''),
    baseSystem: session.system,
    directories: Array.isArray(session.nodeConfig?.directories)
      ? session.nodeConfig.directories
      : [],
    branches: Array.isArray(session.nodeConfig?.branches)
      ? session.nodeConfig.branches
      : [],
    nodeConfig: session.nodeConfig,
  };
}

function startRun({
  sessionId,
  text,
  images = [],
  runId,
  skillsText = '',
  agentConfig = null,
  model = '',
  reasoningEffort = 'high',
}) {
  const id = String(runId || '').trim();
  const prompt = String(text || '').trim();
  const imageList = attachments.normalizeImages(images);
  if (!id) throw Object.assign(new Error('runId is required'), { code: 'bad_request' });
  if (!prompt && imageList.length === 0) {
    throw Object.assign(new Error('text is required'), { code: 'bad_request' });
  }
  if (activeRuns.has(id) || sessionRuns.has(sessionId)) {
    throw Object.assign(new Error('another request is still running'), {
      code: 'busy',
    });
  }

  const session = store.getSession(sessionId);
  if (!session) {
    throw Object.assign(new Error('session not found'), { code: 'not_found' });
  }
  store.hydrateLatestRequests(session);

  const settings = store.loadSettings();
  const apiKey = String(
    process.env.OPENCODE_API_KEY || settings.apiKey || ''
  ).trim();
  const resolvedAgentConfig =
    agentConfig ||
    sessionAgentConfigs.get(sessionId) ||
    getAgent(DEFAULT_WORKER_AGENT_ID);
  const gateway = gatewayFor(
    settings,
    resolvedAgentConfig,
    sessionId,
    '',
    model
  );
  if (!apiKey && !gateway) {
    throw Object.assign(new Error('no API key configured'), {
      code: 'no_key',
    });
  }

  const userSeq = store.appendMessage(
    sessionId,
    'User',
    prompt,
    null,
    null,
    imageList
  );
  const agentSeq = store.appendMessage(sessionId, 'Agent', '', '');
  store.createRun(id, sessionId, 'running');

  if (agentConfig) sessionAgentConfigs.set(sessionId, agentConfig);

  const agent = {
    role: 'Agent',
    text: '',
    request: '',
    steps: [],
    requests: [],
    usage: null,
  };
  const state = {
    runId: id,
    sessionId,
    agentSeq,
    agent,
    controller: new AbortController(),
    persistTimer: null,
  };
  activeRuns.set(id, state);
  sessionRuns.set(sessionId, id);

  emit(sessionId, id, 'run.started', {
    userSeq,
    agentSeq,
    text: prompt,
    images: imageList,
  });

  const history = [
    ...session.msgs,
    {
      role: 'User',
      text: prompt,
      images: imageList,
      request: null,
      steps: [],
      requests: [],
    },
  ];
  const system = composeSystem(session, resolvedAgentConfig, skillsText);

  const project = store.getProject(session.projectId);
  const projectDirs = Array.isArray(project?.directories)
    ? project.directories
    : [];
  const nodeDirs = Array.isArray(session.nodeConfig?.directories)
    ? session.nodeConfig.directories
    : [];
  const baseDirs =
    session.nodeRole === 'manager'
      ? projectDirs
      : nodeDirs.length > 0
        ? nodeDirs
        : projectDirs;
  const projectYahDirs = ensureYahDirs(
    projectDirs.length > 0 ? projectDirs : baseDirs
  );
  const allowedDirs = [
    ...new Set([...baseDirs, ...projectDirs, ...projectYahDirs].filter(Boolean)),
  ];
  const cacheDir =
    projectYahDirs[0] ||
    ensureYahDirs(baseDirs)[0] ||
    null;
  const sessionToolOverride =
    session.nodeRole !== 'work' &&
    Array.isArray(session.nodeConfig?.tools)
      ? session.nodeConfig.tools.map(String).filter(Boolean)
      : null;
  const toolContext = {
    enforceProjectRoots: true,
    sessionId,
    allowedTools:
      sessionToolOverride ||
      (Array.isArray(resolvedAgentConfig?.tools)
        ? resolvedAgentConfig.tools
        : null),
    sessionTitle: session.title,
    nodeRole: session.nodeRole,
    managerId:
      session.nodeRole === 'manager'
        ? session.id
        : String(session.managerId || '').trim(),
    projectId: session.projectId,
    projectDirs,
    cacheDir,
    allowedDirs,
    approve: (request) => requestToolApproval(sessionId, id, request),
    askQuestions: (questions, options) =>
      requestQuestions(sessionId, id, questions, options),
  };

  let goalAction = null;
  const effectiveMcpDisabled =
    session.nodeRole === 'work' || resolvedAgentConfig?.kind === 'agent'
      ? ['*']
      : Array.isArray(session.mcpDisabled)
        ? session.mcpDisabled
        : [];
  deepseek
    .runAgent({
      apiKey,
      gateway,
      model: String(model || gateway?.model || '').trim(),
      system,
      history,
      mcpDisabled: effectiveMcpDisabled,
      allowedTools:
        sessionToolOverride ||
        (Array.isArray(resolvedAgentConfig?.tools)
          ? resolvedAgentConfig.tools
          : null),
      reasoningEffort: normalizeReasoningEffort(reasoningEffort),
      toolContext,
      compaction: session.compaction,
      compactionThrough: session.msgs.length,
      onCompaction: (checkpoint, info) => {
        store.updateSessionCompaction(sessionId, checkpoint);
        const step = {
          kind: 'compact',
          label: 'auto',
          text: checkpoint.summary,
          name: 'auto',
          ok: true,
          metrics: {
            beforeTokens: info?.beforeTokens || checkpoint.beforeTokens,
            afterTokens: info?.afterTokens || checkpoint.afterTokens,
            recentTokens: info?.split?.recentTokens || 0,
            through: checkpoint.through,
            auto: true,
            at: Date.now(),
          },
        };
        agent.steps.push(step);
        emit(sessionId, id, 'compaction.done', {
          messageSeq: agentSeq,
          step,
          compaction: checkpoint,
          auto: true,
        });
        schedulePersist(state);
      },
      onCompactionError: (error) => {
        const message = error?.message || String(error);
        agent.steps.push({
          kind: 'status',
          label: `context compaction failed: ${message}`,
          ok: false,
        });
        emit(sessionId, id, 'assistant.status', {
          label: `context compaction failed: ${message}`,
          ok: false,
        });
        schedulePersist(state);
      },
      sessionId,
      signal: state.controller.signal,
      onDelta: (delta, round, reasoning) => {
        if (!delta) return;
        if (reasoning) {
          findStep(agent, 'thinking', round).text += delta;
        } else {
          agent.text += delta;
          findStep(agent, 'text', round).text += delta;
        }
        emit(sessionId, id, 'assistant.delta', {
          text: delta,
          round,
          reasoning: Boolean(reasoning),
        });
        scheduleTextPersist(state);
      },
      onRequest: (body, round) => {
        const stored = sanitizeStoredRequest(body);
        agent.requests[round] = stored;
        emit(sessionId, id, 'request.body', { round, body: stored });
        schedulePersist(state);
      },
      onUsage: (usage, round, timing) => {
        const previous = agent.usage || {
          hit: 0,
          miss: 0,
          output: 0,
          rounds: {},
        };
        const rounds = { ...(previous.rounds || {}) };
        if (timing) rounds[round] = { ...timing, ...usage };
        agent.usage = {
          hit: (previous.hit || 0) + (usage.hit || 0),
          miss: (previous.miss || 0) + (usage.miss || 0),
          output: (previous.output || 0) + (usage.output || 0),
          rounds,
        };
        emit(sessionId, id, 'usage', {
          usage: agent.usage,
          round,
          timing,
        });
        schedulePersist(state);
      },
      onTiming: (timing) => {
        emit(sessionId, id, 'assistant.timing', timing);
      },
      onToolCall: (call) => {
        agent.steps.push({
          kind: 'call',
          name: call.name,
          arguments: call.arguments,
          round: call.round,
          metrics: { startedAt: call.startedAt },
        });
        emit(sessionId, id, 'tool.call', call);
        schedulePersist(state);
      },
      onToolResult: (result) => {
        agent.steps.push({
          kind: 'result',
          name: result.name,
          output: result.output,
          ok: result.ok,
          round: result.round,
          metrics: {
            startedAt: result.startedAt,
            durationMs: result.durationMs,
          },
        });
        emit(sessionId, id, 'tool.result', result);
        schedulePersist(state);
      },
    })
    .then(async (finalText) => {
      if (typeof finalText === 'string' && finalText) {
        agent.text = finalText;
      }
      if (!state.controller.signal.aborted) {
        try {
          goalAction = await evaluateGoal({
            sessionId,
            runId: id,
            apiKey,
            gateway,
            finalText,
            usage: agent.usage,
            agent,
            agentSeq,
            signal: state.controller.signal,
          });
        } catch (error) {
          console.warn('goal check failed', error?.message || error);
        }
      }
      flushPersist(state);
      store.updateRun(id, 'done');
      emit(sessionId, id, 'run.done', { text: finalText, usage: agent.usage });
    })
    .catch((error) => {
      const message = state.controller.signal.aborted
        ? 'request cancelled'
        : error?.message || String(error);
      if (!agent.text.trim()) {
        agent.text = `[request failed] ${message}`;
      }
      agent.steps.push({
        kind: 'status',
        label: `request failed: ${message}`,
        ok: false,
      });
      flushPersist(state);
      store.updateRun(
        id,
        state.controller.signal.aborted ? 'cancelled' : 'error',
        message
      );
      if (!state.controller.signal.aborted) {
        blockGoal(sessionId, id, message);
      }
      emit(sessionId, id, 'run.error', { error: message });
    })
    .finally(() => {
      denyRunApprovals(id);
      denyRunQuestions(id);
      activeRuns.delete(id);
      if (sessionRuns.get(sessionId) === id) sessionRuns.delete(sessionId);
      if (
        goalAction?.continue &&
        !state.controller.signal.aborted &&
        !(store.getSession(sessionId)?.pendingQueue || []).length
      ) {
        startGoalContinuation(
          sessionId,
          goalAction.goal,
          goalAction.maxTurns
        );
      }
    });

  return { runId: id, userSeq, agentSeq };
}

function cancelRun(runId) {
  const state = activeRuns.get(String(runId || ''));
  if (!state) return false;
  denyRunApprovals(state.runId);
  denyRunQuestions(state.runId);
  pauseGoal(state.sessionId, state.runId);
  state.controller.abort();
  return true;
}

function cancelSessionRuns(sessionIds) {
  const wanted = new Set(sessionIds);
  for (const [runId, state] of activeRuns) {
    if (wanted.has(state.sessionId)) {
      denyRunApprovals(runId);
      denyRunQuestions(runId);
      pauseGoal(state.sessionId, runId);
      state.controller.abort();
      activeRuns.delete(runId);
      if (sessionRuns.get(state.sessionId) === runId) {
        sessionRuns.delete(state.sessionId);
      }
    }
  }
}

module.exports = {
  subscribe,
  subscribeBackground,
  publishGlobal,
  publishLive,
  startRun,
  cancelRun,
  cancelSessionRuns,
  compactSession,
  isApprovalPending,
  resolveApproval,
  resolveQuestions,
  heartbeatQuestion,
  isQuestionPending,
  describeSession,
  activeRunForSession: (sessionId) => sessionRuns.get(sessionId) || null,
};
