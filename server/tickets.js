'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const store = require('../src/store');
const deepseek = require('../src/deepseek');
const llm = require('./llm');
const {
  DEFAULT_REASONING_EFFORT,
  normalizeReasoningEffort,
} = require('../src/reasoning');
const {
  LEAD_ENGINEER_AGENT_ID,
  MANAGER_AGENT_ID,
  DEFAULT_WORKER_AGENT_ID,
} = require('../src/agent-defaults');

const TASK_AGENT_IDS = [
  'sub-programmer',
  'sub-tester',
  'sub-writer',
  'sub-reviewer',
  'sub-research',
];

const TASK_REASONING_EFFORTS = ['low', 'high', 'max'];

function availableTaskModels() {
  try {
    const models = llm.getConfig().models || [];
    return models.map((model) => String(model.id || '')).filter(Boolean);
  } catch {
    return [llm.FLASH_MODEL_ID];
  }
}

function normalizeTaskModel(value, fallback = llm.FLASH_MODEL_ID) {
  const requested = String(value || '').trim();
  const models = availableTaskModels();
  if (requested) return models.includes(requested) ? requested : '';
  if (models.includes(fallback)) return fallback;
  return models[0] || llm.FLASH_MODEL_ID;
}

function normalizeTaskReasoning(value, fallback = DEFAULT_REASONING_EFFORT) {
  const requested = String(value || '').trim();
  return normalizeReasoningEffort(requested || fallback);
}

const OPEN_STATUSES = new Set([
  'draft',
  'analyzing',
  'in_progress',
  'review',
  'blocked',
]);

const REPORT_CATEGORIES = new Set(['process', 'progress', 'report']);

function normalizeReportCategory(value) {
  const category = String(value || '').trim().toLowerCase();
  return REPORT_CATEGORIES.has(category) ? category : '';
}

function inferReportCategory(kind) {
  const value = String(kind || '').trim();
  if (
    value === 'progress' ||
    value === 'result' ||
    value === 'accept' ||
    value === 'check' ||
    value === 'complete'
  ) {
    return 'progress';
  }
  if (
    value === 'report' ||
    value === 'question' ||
    value === 'answer' ||
    value === 'blocked' ||
    value === 'error'
  ) {
    return 'report';
  }
  return 'process';
}

function text(value, limit = 8000) {
  return String(value ?? '').trim().slice(0, limit);
}

function clip(value, limit = 4000) {
  const raw = String(value ?? '').trim();
  if (raw.length <= limit) return raw;
  return `${raw.slice(0, limit)}\n…`;
}

const GENERIC_PROGRESS_HEADLINES = new Set([
  '已完成',
  '完成',
  '进行中',
  '处理中',
  '分析中',
  '执行中',
  '复审中',
  '验收中',
  '待处理',
  '等待中',
  '未开始',
  '已提交',
]);

function firstProgressSentence(value, limit = 200) {
  const plain = String(value ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^#{1,6}.*$/gm, ' ')
    .replace(/[*_~`>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const sentence = plain.match(/^[\s\S]*?[。！？.!?](?:\s|$)/)?.[0] || plain;
  return text(sentence, limit);
}

function progressHeadline(value, detail) {
  const headline = text(value, 300);
  const bare = headline.replace(/[。.!！]+$/, '').trim();
  if (headline && !GENERIC_PROGRESS_HEADLINES.has(bare)) return headline;
  return firstProgressSentence(detail) || headline || '进展更新';
}

function reportExcerpt(value, limit = 180) {
  const plain = String(value ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^\s*[-*+>]\s+/gm, '')
    .replace(/^\s*\|?[\s:|-]+\|[\s:|-]*$/gm, ' ')
    .replace(/\|/g, ' ')
    .replace(/[-*_]{3,}/g, ' ')
    .replace(/[*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > limit ? `${plain.slice(0, limit)}…` : plain;
}

function id(prefix) {
  return `${prefix}-${crypto.randomUUID()}`;
}

function applyHumanStatus(ticket, actor, input = {}) {
  if (!ticket) return false;
  const detail = clip(input.detail || input.summary || '', 4000);
  const headline = clip(
    input.headline || input.title || detail.split('\n')[0] || '',
    200
  );
  if (!headline && !detail) return false;
  ticket.statusHeadline = headline;
  ticket.statusDetail = detail;
  ticket.statusNext = clip(input.next || '', 800);
  ticket.statusNeeds = clip(input.needs || '', 800);
  ticket.statusAt = Date.now();
  ticket.statusBy = actor || null;
  return true;
}

function actorFor(session) {
  if (!session) {
    return {
      sessionId: '',
      title: '',
      agentId: '',
      agentName: '',
      role: '',
      taskId: '',
    };
  }
  const role = session.nodeConfig?.ticketArchitect
    ? 'architect'
    : session.nodeConfig?.ticketTask
      ? 'task'
      : session.nodeRole === 'manager'
        ? 'manager'
        : 'worker';
  return {
    sessionId: session.id,
    title: session.title || '未命名',
    agentId: session.agentId || '',
    agentName: session.agentName || '',
    role,
    taskId: session.nodeConfig?.taskId || '',
  };
}

function createTicketService({
  store: sessionStore = store,
  runner,
  getAgent,
  prepareWorktree,
  commitWorktree,
  watchSession: watchTicketSession,
  dataDir,
  notify,
} = {}) {
  const file = path.join(dataDir, 'tickets.json');
  const watchers = new Map();
  const titleJobs = new Map();
  let timer = null;
  let recoveryTimer = null;
  let cachedState = null;
  let cachedMtime = 0;

  function readState() {
    try {
      const stat = fs.statSync(file);
      if (cachedState && stat.mtimeMs === cachedMtime) {
        return cachedState;
      }
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      cachedState = {
        tickets: Array.isArray(parsed?.tickets) ? parsed.tickets : [],
      };
      cachedMtime = stat.mtimeMs;
      return cachedState;
    } catch {
      return { tickets: [] };
    }
  }

  function writeState(state) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      const raw = fs.readFileSync(file, 'utf8');
      const previous = JSON.parse(raw);
      const before = Array.isArray(previous?.tickets)
        ? previous.tickets.length
        : 0;
      const after = Array.isArray(state?.tickets) ? state.tickets.length : 0;
      if (before > 0 && after < before) {
        fs.writeFileSync(`${file}.bak`, raw, 'utf8');
      }
    } catch {
      /* first write or unreadable previous state */
    }
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(state)}\n`, 'utf8');
    try {
      fs.renameSync(temp, file);
    } catch {
      fs.copyFileSync(temp, file);
      fs.unlinkSync(temp);
    }
    cachedState = state;
    try {
      cachedMtime = fs.statSync(file).mtimeMs;
    } catch {
      cachedMtime = 0;
    }
  }

  const RECOVERY_LIMIT = 3;
  const RECOVERY_DELAY_MS = 1500;

  function lastAgentMessage(sessionId) {
    const session = sessionStore.getSession(sessionId);
    if (!session) return null;
    const messages = Array.isArray(session.msgs) ? session.msgs : [];
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index]?.role === 'Agent') return messages[index];
    }
    return null;
  }

  function appendInterruptedStep(sessionId, label) {
    const message = lastAgentMessage(sessionId);
    if (!message || !Number.isInteger(message.seq)) return;
    const steps = Array.isArray(message.steps) ? message.steps : [];
    if (steps.some((step) => step?.kind === 'status' && step.label === label)) {
      return;
    }
    try {
      sessionStore.updateMessage(sessionId, message.seq, {
        ...message,
        steps: [...steps, { kind: 'status', label, ok: false }],
      });
    } catch (error) {
      console.error('annotate interrupted session failed', error);
    }
  }

  function pendingToolCalls(sessionId) {
    const message = lastAgentMessage(sessionId);
    const steps = Array.isArray(message?.steps) ? message.steps : [];
    const open = [];
    for (const step of steps) {
      if (step?.kind === 'call') {
        open.push({
          name: String(step.name || ''),
          arguments: String(step.arguments || ''),
        });
      } else if (step?.kind === 'result') {
        const index = open.findIndex(
          (call) => call.name === String(step.name || '')
        );
        if (index >= 0) open.splice(index, 1);
      }
    }
    return open
      .filter((call) => call.name)
      .slice(-5)
      .map((call) => `- ${call.name}(${call.arguments.slice(0, 300)})`);
  }

  function recoveryInstruction(sessionId, kind) {
    const pending = pendingToolCalls(sessionId);
    return [
      kind === 'task'
        ? '上一轮任务执行因应用崩溃或关闭而中断。'
        : '上一轮架构师运行因应用崩溃或关闭而中断。',
      '请先核对当前工单、任务状态和工作区里的实际改动，判断哪些已经完成、哪些可能只做了一半。',
      pending.length > 0
        ? `中断时还没有返回结果的工具调用（可能已经开始执行，请先核对，不要盲目重复）：\n${pending.join('\n')}`
        : '',
      kind === 'task'
        ? '在保留已有成果的前提下继续完成原任务；不要从头重做，也不要回退或丢弃已有修改。结束时给出简短、可核对的结果。'
        : '在保留已有成果的前提下继续推进工单：检查或启动任务、验收结果、合并改动，全部完成后收尾。不要重复创建已经存在的任务。',
    ]
      .filter(Boolean)
      .join('\n');
  }

  function settleRun(ticketId, meta, success) {
    updateTicket(ticketId, (entry) => {
      if (
        meta?.kind === 'architect' &&
        entry.architectRun &&
        (!meta.runId || entry.architectRun.runId === meta.runId)
      ) {
        entry.architectRun = null;
      }
      if (success) {
        entry.recoveryAttempts = 0;
        entry.recoveryHalted = false;
      }
    });
  }

  function blockRecovery(ticketId, taskId, headline, detail) {
    updateTicket(ticketId, (entry) => {
      entry.architectRun = null;
      entry.pendingReview = false;
      entry.recoveryHalted = true;
      if (taskId) {
        const task = (entry.tasks || []).find((item) => item.id === taskId);
        if (task) {
          if (task.status === 'running') {
            task.status = 'blocked';
            task.updatedAt = Date.now();
          }
          const run = [...(task.runs || [])]
            .reverse()
            .find((candidate) => candidate.status === 'running');
          if (run) {
            run.status = 'interrupted';
            run.endedAt = Date.now();
            run.result = run.result || '自动恢复失败，执行已中断';
          }
          pushTaskStep(entry, task, '恢复失败，已暂停', {
            note: detail,
          });
        }
      }
      if (entry.status !== 'done' && entry.status !== 'cancelled') {
        entry.status = 'blocked';
      }
      pushFlow(entry, 'blocked', null, headline, { note: detail });
      applyHumanStatus(entry, null, {
        headline,
        detail,
        next: '可以点击重新开始继续处理。',
        needs: '自动恢复已暂停，请确认后继续。',
      });
    });
  }

  function notifyTicket(ticket) {
    try {
      const latestReport = Array.isArray(ticket?.reports)
        ? ticket.reports[ticket.reports.length - 1]
        : null;
      notify?.({
        type: 'tickets.changed',
        ticketId: ticket?.id || null,
        managerId: ticket?.managerId || null,
        ticket: ticket
          ? {
              id: ticket.id,
              key: ticket.key,
              title: ticket.title,
              status: ticket.status,
              progress: ticket.progress,
              statusHeadline: ticket.statusHeadline || '',
              pendingReview: ticket.pendingReview === true,
              updatedAt: ticket.updatedAt || 0,
            }
          : null,
        report: latestReport
          ? {
              id: latestReport.id,
              title: latestReport.title,
              category: latestReport.category,
              kind: latestReport.kind,
              at: latestReport.at,
              ticketId: ticket.id,
              ticketKey: ticket.key,
              ticketTitle: ticket.title,
            }
          : null,
      });
    } catch {
      /* ignore notifications */
    }
  }

  function notifyWorknodes(managerId) {
    if (!managerId) return;
    try {
      notify?.({ type: 'worknodes.changed', managerId });
    } catch {
      /* ignore notifications */
    }
  }

  function cleanTicketTitle(value) {
    let title = String(value || '')
      .replace(/\r?\n+/g, ' ')
      .replace(/^["'`“”‘’]+|["'`“”‘’]+$/g, '')
      .replace(/^(工单标题|标题)\s*[:：]\s*/i, '')
      .replace(/[。.!！?？]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    title = title.replace(/^#+\s*/, '').slice(0, 40).trim();
    if (!title || /^(未命名|新需求)$/.test(title)) return '';
    return title;
  }

  function generateDraftTitle(ticketId, sourceText) {
    const key = String(ticketId || '').trim();
    const textValue = String(sourceText || '').trim();
    if (!key || !textValue) return Promise.resolve(null);
    if (titleJobs.has(key)) return titleJobs.get(key);
    const job = (async () => {
      try {
        const ticket = get(key);
        if (
          !ticket ||
          ticket.status !== 'draft' ||
          ticket.titlePending !== true
        ) {
          return null;
        }
        const settings = sessionStore.loadSettings();
        const apiKey = String(
          process.env.OPENCODE_API_KEY || settings.apiKey || ''
        ).trim();
        if (!apiKey) return null;
        let config = null;
        try {
          config = llm.getConfig();
        } catch {
          return null;
        }
        if (!Array.isArray(config?.models) || config.models.length === 0) {
          return null;
        }
        const prompt = [
          '把下面的用户需求总结成一个正式、简洁的工单标题。',
          '只输出标题本身，使用中文，不超过 18 个汉字，不要引号、编号、解释或句末标点。',
          '',
          '用户需求：',
          clip(textValue, 6000),
        ].join('\n');
        const raw = await deepseek.runAudit({
          apiKey,
          gateway: {
            configFile: llm.configFile(),
            model: '',
            provider: '',
            task: 'chat',
            apiKey,
          },
          sessionId: crypto.randomUUID(),
          prompt,
          signal: AbortSignal.timeout(30000),
        });
        const title = cleanTicketTitle(raw);
        if (!title) return null;
        return updateTicket(key, (entry) => {
          if (entry.status !== 'draft' || entry.titlePending !== true) return;
          entry.title = title;
          entry.titlePending = false;
          entry.titleGenerated = true;
          pushFlow(entry, 'title', actorFor(null), '生成工单标题', {
            result: title,
          });
        });
      } catch (error) {
        console.warn('generate ticket title failed', error.message || error);
        return null;
      } finally {
        titleJobs.delete(key);
      }
    })();
    titleJobs.set(key, job);
    return job;
  }

  function managerFor(managerId) {
    const manager = sessionStore.getSession(String(managerId || ''));
    return manager && manager.nodeRole === 'manager' ? manager : null;
  }

  function getManagerForTicket(ticket) {
    return managerFor(ticket?.managerId);
  }

  function projectDirectories(manager) {
    const project = sessionStore.getProject(manager?.projectId);
    return Array.isArray(project?.directories) ? project.directories : [];
  }

  function list(managerId = '') {
    const wanted = String(managerId || '').trim();
    return readState()
      .tickets.filter((ticket) => !wanted || ticket.managerId === wanted)
      .sort((left, right) => (right.updatedAt || 0) - (left.updatedAt || 0));
  }

  function ticketPublishedAt(ticket) {
    return Number(
      ticket?.submittedAt || ticket?.createdAt || ticket?.updatedAt || 0
    );
  }

  function listPage(managerId = '', options = {}) {
    const wanted = String(managerId || '').trim();
    const all = readState()
      .tickets.filter((ticket) => !wanted || ticket.managerId === wanted)
      .sort((left, right) => ticketPublishedAt(right) - ticketPublishedAt(left));
    const archived = all.filter((ticket) => ticket.status === 'done');
    const active = all.filter((ticket) => ticket.status !== 'done');
    const offset = Math.max(0, Number(options.archivedOffset) || 0);
    const limit = Math.max(
      1,
      Math.min(100, Number(options.archivedLimit) || 10)
    );
    const page = archived.slice(offset, offset + limit);
    const tickets = options.archivedOnly ? page : [...active, ...page];
    const includeId = String(options.includeTicketId || '').trim();
    if (!options.archivedOnly && includeId) {
      const selected = all.find((ticket) => ticket.id === includeId);
      if (selected && !tickets.some((ticket) => ticket.id === selected.id)) {
        tickets.push(selected);
      }
    }
    return {
      tickets,
      archivedTotal: archived.length,
      archivedOffset: offset,
      archivedLimit: limit,
      hasMoreArchived: offset + page.length < archived.length,
    };
  }

  function get(ticketId) {
    const key = String(ticketId || '').trim();
    if (!key) return null;
    return readState().tickets.find((ticket) => ticket.id === key) || null;
  }

  function ticketForSession(session) {
    if (!session) return null;
    const directId = String(session.nodeConfig?.ticketId || '').trim();
    if (directId) return get(directId);
    const taskId = String(session.nodeConfig?.taskId || '').trim();
    if (taskId) {
      return (
        readState().tickets.find((ticket) =>
          (ticket.tasks || []).some((task) => task.id === taskId)
        ) || null
      );
    }
    if (session.nodeRole !== 'manager') return null;
    const own = readState().tickets.filter(
      (ticket) => ticket.managerId === session.id
    );
    const draft = own.find((ticket) => ticket.status === 'draft');
    if (draft) return draft;
    return (
      own.sort(
        (left, right) => (right.updatedAt || 0) - (left.updatedAt || 0)
      )[0] || null
    );
  }

  function markReportRead(reportId) {
    const key = String(reportId || '').trim();
    if (!key) return null;
    const state = readState();
    for (const ticket of state.tickets) {
      const report = (ticket.reports || []).find((item) => item.id === key);
      if (!report) continue;
      if (!report.readAt) {
        report.readAt = Date.now();
        writeState(state);
        notifyTicket(ticket);
      }
      return {
        ticketId: ticket.id,
        reportId: key,
        readAt: report.readAt || Date.now(),
      };
    }
    return null;
  }

  function updateTicket(ticketId, mutate, options = {}) {
    const state = readState();
    const index = state.tickets.findIndex(
      (ticket) => ticket.id === String(ticketId || '')
    );
    if (index < 0) return null;
    const ticket = state.tickets[index];
    mutate(ticket);
    ticket.updatedAt = Date.now();
    ticket.progress = ticketProgress(ticket);
    state.tickets[index] = ticket;
    writeState(state);
    if (options.notify !== false) notifyTicket(ticket);
    return ticket;
  }

  function ticketProgress(ticket) {
    const status = String(ticket?.status || '');
    if (status === 'draft') return 0;
    if (status === 'done') return 100;
    const tasks = Array.isArray(ticket?.tasks) ? ticket.tasks : [];
    if (tasks.length === 0) {
      if (status === 'review') return 80;
      if (status === 'blocked') return 10;
      return status === 'analyzing' ? 5 : 0;
    }
    const score = tasks.reduce((sum, task) => {
      if (task.status === 'done') return sum + 100;
      if (task.status === 'review') return sum + 80;
      if (task.status === 'running') return sum + 50;
      if (task.status === 'blocked') return sum + 20;
      return sum + 10;
    }, 0);
    return Math.max(5, Math.min(99, Math.round(score / tasks.length)));
  }

  function pushFlow(ticket, stage, actor, action, extra = {}) {
    ticket.flow = Array.isArray(ticket.flow) ? ticket.flow : [];
    ticket.flow.push({
      id: id('flow'),
      at: Date.now(),
      stage: String(stage || ''),
      actor: actor || actorFor(null),
      action: String(action || ''),
      note: clip(extra.note || '', 3000),
      result: clip(extra.result || '', 5000),
    });
    ticket.flow = ticket.flow.slice(-500);
  }

  function pushReport(
    ticket,
    actor,
    title,
    summary,
    note = '',
    kind = 'report',
    category = '',
    excerpt = ''
  ) {
    const kindValue = String(kind || 'report');
    const reportActor = actor || actorFor(null);
    const scope = reportActor.role === 'task' ? 'task' : 'ticket';
    ticket.reports = Array.isArray(ticket.reports) ? ticket.reports : [];
    const report = {
      id: id('report'),
      at: Date.now(),
      actor: reportActor,
      scope,
      taskId: reportActor.taskId || '',
      kind: kindValue,
      category: normalizeReportCategory(category) || inferReportCategory(kindValue),
      format: 'markdown',
      title: clip(title || '进展报告', 300),
      excerpt: clip(excerpt || reportExcerpt(summary), 240),
      summary: clip(summary || '', 32000),
      note: clip(note || '', 16000),
    };
    ticket.reports.push(report);
    ticket.reports = ticket.reports.slice(-300);
    return report;
  }

  function pushTaskStep(ticket, task, action, extra = {}) {
    task.steps = Array.isArray(task.steps) ? task.steps : [];
    task.steps.push({
      id: id('taskstep'),
      at: Date.now(),
      action: String(action || ''),
      actor: extra.actor || null,
      note: clip(extra.note || '', 3000),
      result: clip(extra.result || '', 4000),
    });
    task.steps = task.steps.slice(-200);
    task.updatedAt = Date.now();
  }

  function ticketBlock(ticket) {
    const tasks = Array.isArray(ticket.tasks) ? ticket.tasks : [];
    const reports = Array.isArray(ticket.reports)
      ? ticket.reports.slice(-3)
      : [];
    return [
      `工单：${ticket.key} ${ticket.title}`,
      `状态：${ticket.status} · 进度 ${ticket.progress || 0}%`,
      ticket.statusHeadline
        ? `当前状态：${ticket.statusHeadline}`
        : '',
      ticket.statusDetail
        ? `当前说明：${ticket.statusDetail}`
        : '',
      `目标：${ticket.description || '（未填写）'}`,
      `验收标准：${ticket.acceptance || '（未填写）'}`,
      tasks.length
        ? [
            '任务：',
            ...tasks.map(
              (task, index) =>
                `${index + 1}. ${task.id} · ${task.title} · ${task.status} · ${
                  task.agentName || task.agentId
                } · ${task.model || llm.FLASH_MODEL_ID} · ${
                  task.reasoningEffort || DEFAULT_REASONING_EFFORT
                }${
                  Array.isArray(task.branches) && task.branches.length
                    ? ` · branch ${task.branches
                        .map((branch) => branch?.branch || '')
                        .filter(Boolean)
                        .join(', ')}`
                    : ''
                }`
            ),
          ].join('\n')
        : '任务：还没有创建',
      reports.length
        ? `最近报告：${reports
            .map((report) => report.title)
            .join(' · ')}`
        : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  function buildTaskPrompt(ticket, task, prompt) {
    return [
      `你是工单 ${ticket.key} 的任务执行 Agent。这个任务有自己的独立对话，只处理这个任务。`,
      `工单目标：${ticket.description || '（未填写）'}`,
      `任务：${task.title}`,
      `执行配置：${task.model || llm.FLASH_MODEL_ID} · 推理强度 ${
        task.reasoningEffort || DEFAULT_REASONING_EFFORT
      }`,
      task.acceptance ? `任务验收标准：${task.acceptance}` : '',
      task.reason ? `任务来源：${task.reason}` : '',
      '',
      '本轮指令：',
      prompt || task.prompt || '',
      '',
      '规则：',
      '- 只处理这个任务，不要处理其他工单或其他任务。',
      '- 任务对话只保存上下文和结果；agent、模型、推理强度由架构师决定，不要在任务内切换。',
      '- 你的工作目录就是这个任务的独立 worktree。用相对路径修改文件，不要写主工作区的绝对路径；不要合并、不要 push。架构师负责合并分支。',
      '- 用户看不到这个对话。不要写 ticket_report 或用户报告；把结果、验证、阻塞和需要补充的信息写在最终结果里，架构师会读取并转成用户语言。需要用户确认时用 ticket_question：没有安全兜底的重要问题用 mode=blocking 永久等待，非关键偏好用 mode=timed 设置 15-3600 秒无操作时间并在超时后按最佳判断继续。',
      '- 完成本轮后结束并给出简短、可核对的结果；架构师会检查输出，必要时换一个 Agent 或 prompt 继续同一个任务。',
      '- 如果你有 knowledge_update 工具，修改项目后按需更新项目知识（知识是项目说明书 / TDD）；每条知识写一句话简介和完整内容，按需加分类和标签；没有该工具时在最终结果里说明需要更新哪些知识。',
    ]
      .filter(Boolean)
      .join('\n');
  }

  function buildArchitectPrompt(ticket, mode = 'initial', task = null) {
    const taskText = task
      ? [
          `刚结束的任务：${task.id} · ${task.title}`,
          `任务状态：${task.status}`,
          `执行 Agent：${task.agentName || task.agentId} · ${
            task.model || llm.FLASH_MODEL_ID
          } · ${task.reasoningEffort || DEFAULT_REASONING_EFFORT}`,
          `结果：${clip(task.result || '（无结果）', 8000)}`,
        ].join('\n')
      : '';
    return [
      `你是工单 ${ticket.key} 的专属架构师。这个上下文只属于这一张工单。`,
      ticketBlock(ticket),
      mode === 'initial'
        ? '请先分析需求，然后决定如何执行：可以直接创建一个任务完成全部工作，也可以拆成多个独立任务。'
        : mode === 'recover'
          ? recoveryInstruction(ticket.architect?.sessionId, 'architect')
          : '请检查刚结束的任务结果，决定下一步：接受任务、修改 prompt / Agent 后继续同一个任务，或完成工单。',
      taskText,
      '',
      '你的职责：',
      '- 把工单拆成边界清晰、可独立验收的任务；每个任务是一个单独对话，不要混入无关任务。',
      '- 用 ticket_task_create 创建任务。必须填写 title、prompt、agentId、model、reasoningEffort；prompt 要足以让任务 Agent 独立完成工作。',
      '- 不同 Agent 的工具不同：sub-programmer 写代码、sub-tester 测试、sub-writer 写文档、sub-reviewer 审查、sub-research 只读收集。',
      `- 可用模型：${availableTaskModels().join(', ')}；推理强度：${TASK_REASONING_EFFORTS.join(' / ')}。模型只在创建任务时决定一次，之后不能切换，避免同一段上下文跨模型。`,
      '- 任务本身只保存上下文和结果，不在任务里改 agent、model 或 reasoningEffort；模型由创建时固定，后续只能由你改 agent 和 reasoningEffort。',
      '- 用 batch 把独立的读取、写入、Git 检查和知识查询合并成一次工具调用；并行安全调用会同时执行，同一文件的写入会自动串行，减少一轮一调用的往返。',
      '- 任务结束后用 ticket_task_update 修改下一次使用的 prompt、agentId 或 reasoningEffort，再用 ticket_task_run 继续同一个任务；验收通过后 ticket_task_complete。模型不能在继续时切换。',
      '- 所有任务完成后检查代码和结果，用 git_merge 合并任务分支并处理冲突，然后 ticket_complete。',
      '- 用户看不到这个对话。用 ticket_progress 维护工单当前状态：只在真正有意义的节点更新（理解需求后、任务验收或合并后、等待用户、阻塞时），用一句 headline + 2-4 句人话说明现在到哪、对用户意味着什么、下一步和需要用户做什么；不要写命令、路径、hash、分支、工具名、日志、测试输出或代码细节。ticket_progress 是滚动状态，不会生成新报告。',
      '- 需要用户确认时用 ticket_question（问题和回答都会成为工单记录）：没有安全兜底的重要问题用 mode=blocking 永久等待，非关键偏好用 mode=timed 设置 15-3600 秒无操作时间并在超时后按最佳判断继续。',
      '- ticket_report 只在真正值得留档时使用：重要决策、阻塞、验证结论或里程碑总结。不要用它记录创建任务、开始任务、任务完成、验收、commit、文件变化或例行检查；拿不准时用 ticket_progress。报告要用非技术语言，面向用户，不要写底层细节。',
      '- 最终完成时用 ticket_complete 写一份人话结果：用户现在能做什么、怎么验证、有什么限制。',
      '- 修改项目后用 knowledge_update 更新项目知识；每条知识写一句话简介和完整内容，按需加分类和标签。',
      '- 创建任务后结束本轮，不要反复 ticket_get 轮询等待；任务对话结束后系统会自动启动你的下一轮检查。',
      '- 不要直接实现产品代码；你负责拆分、提示词、检查、重试、合并和收尾。',
      `可用任务 Agent：${TASK_AGENT_IDS.join(', ')}`,
    ]
      .filter(Boolean)
      .join('\n');
  }

  function watchSession(sessionId) {
    if (watchers.has(sessionId)) return;
    const unsubscribe = runner.subscribe(sessionId, (event) => {
      if (!event) return;
      const watcher = watchers.get(sessionId);
      const current = watcher?.current;
      if (!current) return;
      if (event.runId && event.runId !== current.runId) return;
      if (event.type === 'run.done') {
        watcher.current = null;
        handleRunDone(current, sessionId, event);
      } else if (event.type === 'run.error') {
        watcher.current = null;
        handleRunError(current, sessionId, event);
      }
    });
    watchers.set(sessionId, { unsubscribe, current: null });
  }

  function startSessionRun(session, prompt, meta) {
    if (!session || !runner) {
      return { ok: false, error: 'session or runner is unavailable' };
    }
    if (runner.activeRunForSession?.(session.id)) {
      return { ok: false, busy: true };
    }
    const agentConfig = getAgent?.(session.agentId);
    if (!agentConfig) {
      return { ok: false, error: `agent not found: ${session.agentId}` };
    }
    watchSession(session.id);
    const watcher = watchers.get(session.id);
    const runId = String(meta?.runId || '').trim() || crypto.randomUUID();
    watcher.current = { ...meta, runId };
    try {
      runner.startRun({
        sessionId: session.id,
        text: prompt,
        runId,
        skillsText: '',
        agentConfig,
        model: String(meta?.model || '').trim(),
        reasoningEffort:
          meta?.reasoningEffort ||
          sessionStore.loadSettings().reasoningEffort ||
          DEFAULT_REASONING_EFFORT,
      });
      return { ok: true, runId };
    } catch (error) {
      watcher.current = null;
      return { ok: false, error: error.message || String(error) };
    }
  }

  function randomTicketKey(state) {
    const used = new Set(
      (state.tickets || []).map((ticket) =>
        String(ticket.key || '').toUpperCase()
      )
    );
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const key = `T-${String(crypto.randomInt(1, 10000)).padStart(4, '0')}`;
      if (!used.has(key)) return key;
    }
    for (let number = 1; number < 10000; number += 1) {
      const key = `T-${String(number).padStart(4, '0')}`;
      if (!used.has(key)) return key;
    }
    throw new Error('没有可用的四位工单编号');
  }

  function createDraft(manager) {
    const state = readState();
    const key = randomTicketKey(state);
    const ticket = {
      id: id('ticket'),
      key,
      managerId: manager.id,
      projectId: manager.projectId,
      title: '未命名',
      titlePending: true,
      titleGenerated: false,
      description: '',
      acceptance: '',
      priority: 'normal',
      status: 'draft',
      progress: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      createdBy: actorFor(manager),
      architect: null,
      draftStartSeq: Array.isArray(manager.msgs) ? manager.msgs.length : 0,
      result: '',
      flow: [],
      reports: [],
      tasks: [],
      pendingReview: false,
    };
    pushFlow(ticket, 'draft', actorFor(manager), '建立临时工单', {
      note: '项目经理主题思考绑定的临时工单，提交后转正。',
    });
    state.tickets.push(ticket);
    writeState(state);
    notifyTicket(ticket);
    return ticket;
  }

  function ensureDraft(managerId) {
    const manager = managerFor(managerId);
    if (!manager) return null;
    const existing = readState().tickets.find(
      (ticket) => ticket.managerId === manager.id && ticket.status === 'draft'
    );
    if (existing) return existing;
    return createDraft(manager);
  }

  function beginManagerTurn(managerSessionId, textValue = '') {
    const manager = managerFor(managerSessionId);
    if (!manager) return null;
    const draft = ensureDraft(manager.id);
    if (!draft) return null;
    const current = get(draft.id);
    if (!current) return null;
    let result = current;
    if (
      current.draftStartSeq === null ||
      current.draftStartSeq === undefined
    ) {
      const start = Array.isArray(manager.msgs) ? manager.msgs.length : 0;
      result =
        updateTicket(current.id, (ticket) => {
          ticket.draftStartSeq = start;
        }) || current;
    }
    const source = text(textValue, 16000).trim();
    if (source) {
      const firstLine =
        source
          .split(/\r?\n/)
          .map((line) => line.trim())
          .find(Boolean) || '';
      const provisionalTitle = firstLine
        .replace(/^#{1,6}\s*/, '')
        .slice(0, 60);
      if (result?.status === 'draft') {
        result =
          updateTicket(result.id, (ticket) => {
            if (
              !String(ticket.title || '').trim() ||
              ticket.title === '未命名'
            ) {
              ticket.title = provisionalTitle || ticket.title;
            }
            if (!ticket.description) ticket.description = source;
            applyHumanStatus(ticket, actorFor(manager), {
              headline: '已收到需求，正在整理',
              detail: source,
              next: '整理完成后交给架构师。',
            });
          }) || result;
      }
    }
    if (result?.titlePending === true) {
      void generateDraftTitle(result.id, textValue);
    }
    return result;
  }

  function managerReply(managerId, ticketId, message) {
    const manager = managerFor(managerId);
    if (!manager) return null;
    const summary = text(message, 32000).trim();
    if (!summary) return null;
    let ticket = ticketId ? get(ticketId) : null;
    if (!ticket || ticket.managerId !== manager.id) {
      ticket =
        readState()
          .tickets.filter((item) => item.managerId === manager.id)
          .sort(
            (left, right) =>
              (right.updatedAt || 0) - (left.updatedAt || 0)
          )[0] || null;
    }
    if (!ticket) return null;
    const reports = Array.isArray(ticket.reports) ? ticket.reports : [];
    if (
      reports.some(
        (report) => String(report.summary || '').trim() === summary
      )
    ) {
      return ticket;
    }
    return updateTicket(ticket.id, (entry) => {
      pushReport(
        entry,
        actorFor(manager),
        '项目经理回复',
        summary,
        '',
        'report'
      );
      pushFlow(entry, 'reply', actorFor(manager), '项目经理回复', {
        note: summary.slice(0, 2000),
      });
    });
  }

  function createArchitectSession(ticket, manager) {
    const directories = projectDirectories(manager);
    const sessionId = crypto.randomUUID();
    sessionStore.createSession({
      id: sessionId,
      title: `架构师 · ${ticket.key}`,
      system: manager.system || store.DEFAULT_SYSTEM_PROMPT,
      agentId: LEAD_ENGINEER_AGENT_ID,
      projectId: manager.projectId,
      nodeRole: 'work',
      managerId: manager.id,
      nodeConfig: {
        kind: 'work',
        ticketArchitect: true,
        ticketId: ticket.id,
        directories,
      },
      mcpDisabled: [],
      pendingQueue: [],
    });
    const session = sessionStore.getSession(sessionId);
    if (session) watchTicketSession?.(session);
    notifyWorknodes(manager.id);
    return session || { id: sessionId, title: `架构师 · ${ticket.key}` };
  }

  function copyManagerConversation(ticket, sessionId) {
    const manager = managerFor(ticket.managerId);
    if (!manager) return 0;
    const start = Math.max(0, Number(ticket.draftStartSeq) || 0);
    const source = sessionStore.getSession(manager.id);
    const messages = Array.isArray(source?.msgs)
      ? source.msgs.slice(start)
      : [];
    let last = messages.length - 1;
    while (
      last >= 0 &&
      messages[last]?.role === 'Agent' &&
      !String(messages[last]?.text || '').trim() &&
      !(Array.isArray(messages[last]?.steps) && messages[last].steps.length)
    ) {
      last -= 1;
    }
    let copied = 0;
    for (let index = 0; index <= last; index += 1) {
      const message = messages[index];
      const seq = sessionStore.appendMessage(
        sessionId,
        message.role,
        message.text,
        message.request,
        message.usage
      );
      sessionStore.updateMessage(sessionId, seq, message);
      copied += 1;
    }
    return copied;
  }

  function startArchitectAfterManager(ticket, manager) {
    const runId = runner.activeRunForSession?.(manager.id);
    const launch = () => {
      const current = get(ticket.id);
      if (!current?.architect?.sessionId) return;
      copyManagerConversation(current, current.architect.sessionId);
      startArchitect(ticket.id, 'initial');
      try {
        sessionStore.truncateSessionMessages(manager.id, 0);
      } catch (error) {
        console.error('reset manager conversation failed', error);
      }
    };
    if (!runId || typeof runner.subscribe !== 'function') {
      launch();
      return;
    }
    let done = false;
    const unsubscribe = runner.subscribe(manager.id, (event) => {
      if (done || !event || event.runId !== runId) return;
      if (event.type !== 'run.done' && event.type !== 'run.error') return;
      done = true;
      try {
        unsubscribe();
      } catch {
        /* ignore */
      }
      try {
        launch();
      } catch (error) {
        console.error('start architect after manager turn failed', error);
      }
    });
  }

  async function submitForManager(managerId, input = {}) {
    const manager = managerFor(managerId);
    if (!manager) throw new Error('manager not found');
    const draft = ensureDraft(manager.id);
    if (!draft) throw new Error('ticket draft is unavailable');
    const currentDraft = get(draft.id) || draft;
    const generatedTitle =
      currentDraft.titleGenerated === true &&
      currentDraft.title &&
      currentDraft.title !== '未命名'
        ? currentDraft.title
        : '';
    const title = text(input.title || input.goal, 300);
    const description = text(input.description || input.goal, 16000);
    if (!title) throw new Error('ticket title is required');
    if (!description) throw new Error('ticket description is required');
    const ticket = updateTicket(draft.id, (entry) => {
      entry.title = generatedTitle || title;
      entry.titlePending = false;
      entry.titleGenerated = true;
      entry.description = description;
      entry.acceptance = text(input.acceptance, 8000);
      entry.priority = ['low', 'normal', 'high', 'urgent'].includes(
        input.priority
      )
        ? input.priority
        : 'normal';
      entry.status = 'analyzing';
      entry.submittedAt = Date.now();
      entry.draftStartSeq = Number.isFinite(Number(entry.draftStartSeq))
        ? Number(entry.draftStartSeq)
        : 0;
      pushFlow(entry, 'submitted', actorFor(manager), '提交工单', {
        note: description,
      });
      applyHumanStatus(entry, actorFor(manager), {
        headline: '已提交，架构师正在分析',
        detail: `${entry.title} 已进入执行。接下来会先拆解任务，再逐项实现和检查。`,
        next: '等待架构师给出执行计划。',
      });
    });
    let session = null;
    try {
      session = createArchitectSession(ticket, manager);
    } catch (error) {
      updateTicket(ticket.id, (entry) => {
        entry.status = 'blocked';
        pushFlow(entry, 'blocked', actorFor(manager), '创建架构师失败', {
          note: error.message || String(error),
        });
      });
      throw error;
    }
    updateTicket(ticket.id, (entry) => {
      entry.architect = {
        sessionId: session.id,
        title: session.title || `架构师 · ${ticket.key}`,
        agentId: LEAD_ENGINEER_AGENT_ID,
        agentName: '架构师',
        startedAt: Date.now(),
      };
      pushFlow(entry, 'architecture', actorFor(manager), '创建专属架构师', {
        note: session.id,
      });
    });
    startArchitectAfterManager(get(ticket.id) || ticket, manager);
    return get(ticket.id);
  }

  function architectSession(ticket) {
    if (!ticket?.architect?.sessionId) return null;
    return sessionStore.getSession(ticket.architect.sessionId);
  }

  function startArchitect(ticketId, mode = 'initial', task = null) {
    const ticket = get(ticketId);
    if (!ticket) return { ok: false, error: 'ticket not found' };
    if (ticket.status === 'done' || ticket.status === 'cancelled') {
      return { ok: false, error: 'ticket is closed' };
    }
    if (ticket.status === 'draft') {
      return { ok: false, error: 'ticket is still a draft' };
    }
    const manager = getManagerForTicket(ticket);
    if (!manager) return { ok: false, error: 'manager not found' };
    const session = architectSession(ticket);
    if (!session) return { ok: false, error: 'architect session unavailable' };
    if (runner.activeRunForSession?.(session.id)) {
      return { ok: false, busy: true };
    }
    const tasks = Array.isArray(ticket.tasks) ? ticket.tasks : [];
    const recovery = mode === 'recover';
    const runId = crypto.randomUUID();
    const nextStatus =
      mode === 'initial' || (recovery && tasks.length === 0)
        ? 'analyzing'
        : tasks.some((item) => item.status === 'running')
          ? 'in_progress'
          : 'review';
    let recoveryBlocked = false;
    const updated = updateTicket(ticket.id, (entry) => {
      if (recovery) {
        const attempts = Number(entry.recoveryAttempts) || 0;
        if (attempts >= RECOVERY_LIMIT) {
          recoveryBlocked = true;
          entry.architectRun = null;
          entry.status = 'blocked';
          entry.pendingReview = false;
          entry.recoveryHalted = true;
          pushFlow(
            entry,
            'blocked',
            actorFor(session),
            '恢复多次失败，暂停自动处理',
            { note: `连续 ${RECOVERY_LIMIT} 次中断。` }
          );
          applyHumanStatus(entry, actorFor(session), {
            headline: '处理多次中断，已暂停',
            detail:
              '工单执行连续被中断，系统已停止自动恢复，避免在异常状态下继续修改。',
            next: '可以点击重新开始继续处理。',
            needs: '请确认当前工作区状态后再继续。',
          });
          return;
        }
        entry.recoveryAttempts = attempts + 1;
        entry.recoveryLastAt = Date.now();
        entry.recoveryHalted = false;
        appendInterruptedStep(
          session.id,
          '上次架构师运行因应用崩溃或关闭而中断，正在自动恢复。'
        );
        pushFlow(
          entry,
          'recovery',
          actorFor(session),
          '恢复被中断的架构师轮次',
          { note: '应用上次在架构师执行中关闭。' }
        );
      }
      if (!entry.result) entry.status = nextStatus;
      entry.pendingReview = false;
      entry.architectRounds = Number(entry.architectRounds) || 0;
      entry.architectRounds += 1;
      entry.architectRun = {
        runId,
        mode,
        taskId: task?.id || null,
        startedAt: Date.now(),
      };
      pushFlow(
        entry,
        mode === 'initial'
          ? 'architecture'
          : recovery
            ? 'recovery'
            : 'review',
        actorFor(session),
        mode === 'initial'
          ? '架构师开始分析工单'
          : recovery
            ? '架构师开始恢复检查'
            : '架构师开始检查任务结果',
        { note: task ? `${task.title}` : '' }
      );
    });
    if (recoveryBlocked) {
      return { ok: false, halted: true, error: 'recovery limit reached' };
    }
    const prompt = buildArchitectPrompt(updated, mode, task);
    const started = startSessionRun(session, prompt, {
      ticketId: ticket.id,
      kind: 'architect',
      mode,
      taskId: task?.id || null,
      runId,
    });
    if (!started.ok && !started.busy) {
      updateTicket(ticket.id, (entry) => {
        if (entry.architectRun?.runId === runId) entry.architectRun = null;
        entry.status = 'blocked';
        entry.pendingReview = false;
        entry.recoveryHalted = true;
        pushFlow(entry, 'blocked', actorFor(session), '架构师启动失败', {
          note: started.error || 'unknown error',
        });
        applyHumanStatus(entry, actorFor(session), {
          headline: '执行出错，已暂停',
          detail: '架构师这一步没有正常启动，需要重新开始。',
          next: '可以点击重新开始继续处理。',
          needs: '请查看错误信息，必要时补充说明。',
        });
      });
    }
    return started;
  }

  function taskAgentFor(value) {
    const raw = text(value, 200);
    const agent = getAgent?.(raw) || null;
    if (!agent) return null;
    if (
      agent.id === MANAGER_AGENT_ID ||
      agent.id === LEAD_ENGINEER_AGENT_ID ||
      agent.kind === 'manager'
    ) {
      return null;
    }
    return agent;
  }

  function createTask(ticketId, actorSessionId, input = {}) {
    const ticket = get(ticketId);
    if (!ticket) throw new Error('ticket not found');
    const actor = sessionStore.getSession(actorSessionId);
    if (!actor || actor.nodeConfig?.ticketArchitect !== true) {
      throw new Error('only this ticket architect can create tasks');
    }
    const manager = getManagerForTicket(ticket);
    if (!manager) throw new Error('manager not found');
    const title = text(input.title, 300);
    const prompt = text(input.prompt, 16000);
    if (!title) throw new Error('task title is required');
    if (!prompt) throw new Error('task prompt is required');
    const agent = taskAgentFor(input.agentId || input.agent);
    if (!agent) throw new Error('task agent not found or not allowed');
    const model = normalizeTaskModel(input.model, llm.FLASH_MODEL_ID);
    if (!model) {
      throw new Error(
        `task model is not available; choose ${availableTaskModels().join(', ')}`
      );
    }
    const reasoningEffort = normalizeTaskReasoning(
      input.reasoningEffort,
      sessionStore.loadSettings().reasoningEffort || DEFAULT_REASONING_EFFORT
    );
    const taskId = id('task');
    const sessionId = crypto.randomUUID();
    let worktree = null;
    if (typeof prepareWorktree === 'function') {
      try {
        worktree = prepareWorktree({
          baseDirectories: projectDirectories(manager),
          sessionId: taskId,
          label: `${ticket.key}-${title}`,
        });
      } catch (error) {
        console.error('prepare ticket task worktree failed', error);
      }
    }
    const directories =
      Array.isArray(worktree?.directories) && worktree.directories.length > 0
        ? worktree.directories
        : projectDirectories(manager);
    sessionStore.createSession({
      id: sessionId,
      title: `${ticket.key} · ${title}`,
      system: manager.system || store.DEFAULT_SYSTEM_PROMPT,
      agentId: agent.id,
      projectId: manager.projectId,
      nodeRole: 'work',
      managerId: manager.id,
      nodeConfig: {
        kind: 'work',
        ticketTask: true,
        ticketId: ticket.id,
        taskId,
        directories,
        branches: Array.isArray(worktree?.branches) ? worktree.branches : [],
      },
      mcpDisabled: [],
      pendingQueue: [],
    });
    watchTicketSession?.(sessionStore.getSession(sessionId));
    notifyWorknodes(manager.id);
    const task = {
      id: taskId,
      title,
      prompt,
      acceptance: text(input.acceptance, 8000),
      reason: text(input.reason, 5000),
      agentId: agent.id,
      agentName: agent.name,
      model,
      reasoningEffort,
      sessionId,
      status: 'created',
      autoStart: input.start !== false,
      directories,
      branches: Array.isArray(worktree?.branches) ? worktree.branches : [],
      result: '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      startedAt: null,
      doneAt: null,
      runs: [],
      steps: [
        {
          id: id('taskstep'),
          at: Date.now(),
          action: '架构师创建任务',
          actor: actorFor(actor),
          note: text(input.reason, 5000),
          result: prompt,
        },
      ],
    };
    const updated = updateTicket(ticket.id, (entry) => {
      entry.tasks = Array.isArray(entry.tasks) ? entry.tasks : [];
      entry.tasks.push(task);
      entry.status = 'in_progress';
      entry.architect = {
        sessionId: actor.id,
        title: actor.title,
        agentId: actor.agentId,
        agentName: '架构师',
      };
      pushFlow(entry, 'planning', actorFor(actor), `创建任务：${title}`, {
        note: `Agent：${agent.name} · 模型：${model} · 推理：${reasoningEffort} · ${task.reason}`,
        result: prompt,
      });
      applyHumanStatus(entry, actorFor(actor), {
        headline: `正在处理：${title}`,
        detail: '这一步已经开始执行，完成后会进入检查。',
        next: '等待执行结果并验收。',
      });
    });
    if (input.start !== false) {
      startTask(updated.id, taskId, {
        prompt,
        reasoningEffort,
      });
    }
    return get(ticket.id)?.tasks.find((item) => item.id === taskId) || task;
  }

  function startTask(ticketId, taskId, input = {}) {
    const ticket = get(ticketId);
    if (!ticket) return { ok: false, error: 'ticket not found' };
    const task = (ticket.tasks || []).find((item) => item.id === taskId);
    if (!task) return { ok: false, error: 'task not found' };
    if (task.status === 'done') return { ok: false, error: 'task is done' };
    const session = sessionStore.getSession(task.sessionId);
    if (!session) return { ok: false, error: 'task session not found' };
    if (runner.activeRunForSession?.(session.id)) {
      return { ok: false, busy: true };
    }
    const recovery = input.recovery === true;
    const runId = crypto.randomUUID();
    const prompt = recovery
      ? [
          recoveryInstruction(session.id, 'task'),
          task.prompt ? `原任务要求：\n${task.prompt}` : '',
        ]
          .filter(Boolean)
          .join('\n\n')
      : text(input.prompt, 16000) || task.prompt;
    if (!prompt) return { ok: false, error: 'task prompt is required' };
    const agent = input.agentId || input.agent
      ? taskAgentFor(input.agentId || input.agent)
      : getAgent?.(task.agentId) || getAgent?.(DEFAULT_WORKER_AGENT_ID);
    if (!agent) return { ok: false, error: 'task agent not found or not allowed' };
    const model = normalizeTaskModel(task.model, llm.FLASH_MODEL_ID);
    if (!model) {
      return {
        ok: false,
        error: `task model is not available; choose ${availableTaskModels().join(', ')}`,
      };
    }
    const reasoningEffort = normalizeTaskReasoning(
      input.reasoningEffort,
      task.reasoningEffort ||
        sessionStore.loadSettings().reasoningEffort ||
        DEFAULT_REASONING_EFFORT
    );
    let activeSession = session;
    if (session.agentId !== agent.id) {
      activeSession = sessionStore.updateSessionNode(session.id, {
        agentId: agent.id,
      }) || session;
    }
    let recoveryBlocked = false;
    updateTicket(ticket.id, (entry) => {
      const target = entry.tasks.find((item) => item.id === taskId);
      if (!target) return;
      if (recovery) {
        const attempts = Number(entry.recoveryAttempts) || 0;
        if (attempts >= RECOVERY_LIMIT) {
          recoveryBlocked = true;
          entry.status = 'blocked';
          entry.pendingReview = false;
          entry.recoveryHalted = true;
          entry.architectRun = null;
          target.status = 'blocked';
          target.updatedAt = Date.now();
          const pendingRun = [...(target.runs || [])]
            .reverse()
            .find((run) => run.status === 'running');
          if (pendingRun) {
            pendingRun.status = 'interrupted';
            pendingRun.endedAt = Date.now();
            pendingRun.result =
              pendingRun.result || '应用崩溃或关闭导致执行中断';
          }
          pushTaskStep(entry, target, '自动恢复已暂停', {
            note: `连续 ${RECOVERY_LIMIT} 次中断，等待人工继续。`,
          });
          pushFlow(
            entry,
            'blocked',
            actorFor(activeSession),
            '恢复多次失败，暂停自动处理',
            { note: target.title }
          );
          applyHumanStatus(entry, actorFor(activeSession), {
            headline: '处理多次中断，已暂停',
            detail:
              '任务执行连续被中断，系统已停止自动恢复，避免在异常状态下继续修改。',
            next: '可以点击重新开始继续处理。',
            needs: '请确认当前工作区状态后再继续。',
          });
          return;
        }
        entry.recoveryAttempts = attempts + 1;
        entry.recoveryLastAt = Date.now();
        entry.recoveryHalted = false;
        const interruptedRun = [...(target.runs || [])]
          .reverse()
          .find(
            (run) =>
              run.status === 'running' ||
              (input.interruptedRunId &&
                (run.runId === input.interruptedRunId ||
                  run.id === input.interruptedRunId))
          );
        if (interruptedRun) {
          interruptedRun.status = 'interrupted';
          interruptedRun.endedAt = Date.now();
          interruptedRun.result =
            interruptedRun.result || '应用崩溃或关闭导致执行中断';
        }
        appendInterruptedStep(
          activeSession.id,
          '上次任务执行因应用崩溃或关闭而中断，正在自动恢复。'
        );
        pushTaskStep(entry, target, '检测到中断，正在自动恢复', {
          actor: actorFor(activeSession),
          note: '保留已有改动，检查实际进度后继续。',
        });
        pushFlow(
          entry,
          'recovery',
          actorFor(activeSession),
          `恢复中断的任务：${target.title}`,
          { note: '应用上次在任务执行中关闭。' }
        );
      } else {
        target.prompt = prompt;
        entry.recoveryAttempts = 0;
        entry.recoveryHalted = false;
      }
      target.agentId = agent.id;
      target.agentName = agent.name;
      target.model = model;
      target.reasoningEffort = reasoningEffort;
      target.status = 'running';
      target.startedAt = target.startedAt || Date.now();
      target.updatedAt = Date.now();
      target.runs = Array.isArray(target.runs) ? target.runs : [];
      target.runs.push({
        id: id('taskrun'),
        runId,
        at: Date.now(),
        agentId: agent.id,
        agentName: agent.name,
        model,
        reasoningEffort,
        prompt,
        status: 'running',
        result: '',
      });
      target.runs = target.runs.slice(-30);
      pushTaskStep(entry, target, '开始对话', {
        actor: actorFor(activeSession),
        note: `Agent：${agent.name}`,
      });
      entry.status = 'in_progress';
      entry.pendingReview = false;
      pushFlow(entry, 'executing', actorFor(activeSession), `任务开始：${target.title}`, {
        note: `Agent：${agent.name}`,
      });
      applyHumanStatus(entry, actorFor(activeSession), {
        headline: `正在处理：${target.title}`,
        detail: '这一步已经开始执行，完成后会进入检查。',
        next: '完成后由架构师验收。',
      });
    });
    if (recoveryBlocked) {
      return { ok: false, halted: true, error: 'recovery limit reached' };
    }
    const fresh = get(ticket.id);
    const target = fresh.tasks.find((item) => item.id === taskId);
    if (!target) return { ok: false, error: 'task not found after update' };
    const started = startSessionRun(
      activeSession,
      buildTaskPrompt(fresh, target, prompt),
      {
        ticketId: ticket.id,
        kind: 'task',
        taskId,
        model,
        reasoningEffort,
        runId,
      }
    );
    if (!started.ok && !started.busy) {
      updateTicket(ticket.id, (entry) => {
        const item = entry.tasks.find((task) => task.id === taskId);
        if (item) {
          item.status = 'blocked';
          item.updatedAt = Date.now();
          const run = (item.runs || []).find(
            (candidate) => candidate.runId === runId
          );
          if (run) {
            run.status = 'error';
            run.result = started.error || 'unknown error';
            run.endedAt = Date.now();
          }
          pushTaskStep(entry, item, '启动失败', {
            note: started.error || 'unknown error',
          });
        }
        entry.status = 'blocked';
        entry.pendingReview = false;
        entry.recoveryHalted = true;
        pushFlow(entry, 'blocked', actorFor(activeSession), '任务启动失败', {
          note: started.error || 'unknown error',
        });
        applyHumanStatus(entry, actorFor(activeSession), {
          headline: '执行出错，已暂停',
          detail: '任务这一步没有正常启动，需要重新开始。',
          next: '可以点击重新开始继续处理。',
          needs: '请查看错误信息，必要时补充说明。',
        });
      });
    }
    return started;
  }

  function updateTask(ticketId, actorSessionId, input = {}) {
    const ticket = get(ticketId);
    if (!ticket) throw new Error('ticket not found');
    const actor = sessionStore.getSession(actorSessionId);
    if (!actor || actor.nodeConfig?.ticketArchitect !== true) {
      throw new Error('only this ticket architect can update tasks');
    }
    if (input.model !== undefined) {
      throw new Error(
        'task model is fixed when the task is created; change only agentId or reasoningEffort'
      );
    }
    const taskId = text(input.taskId, 200);
    const task = (ticket.tasks || []).find((item) => item.id === taskId);
    if (!task) throw new Error('task not found');
    if (task.status === 'running') {
      throw new Error('task is running; wait for it to finish first');
    }
    const session = sessionStore.getSession(task.sessionId);
    const agent = input.agentId || input.agent
      ? taskAgentFor(input.agentId || input.agent)
      : null;
    if ((input.agentId || input.agent) && !agent) {
      throw new Error('task agent not found or not allowed');
    }
    if (agent && session && session.agentId !== agent.id) {
      sessionStore.updateSessionNode(session.id, { agentId: agent.id });
    }
    const updated = updateTicket(ticket.id, (entry) => {
      const target = entry.tasks.find((item) => item.id === taskId);
      if (!target) return;
      if (input.title !== undefined) target.title = text(input.title, 300);
      if (input.prompt !== undefined) target.prompt = text(input.prompt, 16000);
      if (input.acceptance !== undefined) {
        target.acceptance = text(input.acceptance, 8000);
      }
      if (agent) {
        target.agentId = agent.id;
        target.agentName = agent.name;
      }
      if (input.reasoningEffort !== undefined) {
        target.reasoningEffort = normalizeTaskReasoning(
          input.reasoningEffort,
          target.reasoningEffort
        );
      }
      if (target.status === 'done' && input.reopen === true) {
        target.status = 'created';
        target.autoStart = false;
        target.doneAt = null;
        target.result = '';
        entry.status = 'in_progress';
        entry.pendingReview = false;
      }
      target.updatedAt = Date.now();
      pushTaskStep(entry, target, '架构师更新任务', {
        actor: actorFor(actor),
        note: text(input.reason, 4000),
        result: `Agent：${target.agentName} · 模型：${
          target.model || llm.FLASH_MODEL_ID
        } · 推理：${target.reasoningEffort || DEFAULT_REASONING_EFFORT} · ${
          target.prompt
        }`,
      });
      pushFlow(entry, 'planning', actorFor(actor), `更新任务：${target.title}`, {
        note: text(input.reason, 4000),
        result: `Agent：${target.agentName} · 模型：${
          target.model || llm.FLASH_MODEL_ID
        } · 推理：${target.reasoningEffort || DEFAULT_REASONING_EFFORT}`,
      });
    });
    return updated;
  }

  function runTask(ticketId, actorSessionId, input = {}) {
    const ticket = get(ticketId);
    if (!ticket) throw new Error('ticket not found');
    const actor = sessionStore.getSession(actorSessionId);
    if (!actor || actor.nodeConfig?.ticketArchitect !== true) {
      throw new Error('only this ticket architect can run tasks');
    }
    const taskId = text(input.taskId, 200);
    const task = (ticket.tasks || []).find((item) => item.id === taskId);
    if (!task) throw new Error('task not found');
    if (input.model !== undefined) {
      throw new Error(
        'task model is fixed when the task is created; change only agentId or reasoningEffort'
      );
    }
    if (
      input.prompt !== undefined ||
      input.agentId ||
      input.agent ||
      input.reasoningEffort !== undefined
    ) {
      updateTask(ticket.id, actorSessionId, {
        taskId,
        prompt: input.prompt,
        agentId: input.agentId || input.agent,
        reasoningEffort: input.reasoningEffort,
      });
    }
    const started = startTask(ticket.id, taskId, {
      prompt: input.prompt,
      agentId: input.agentId || input.agent,
      reasoningEffort: input.reasoningEffort,
    });
    return { taskId, ...started };
  }

  function completeTask(ticketId, actorSessionId, input = {}) {
    const ticket = get(ticketId);
    if (!ticket) throw new Error('ticket not found');
    const actor = sessionStore.getSession(actorSessionId);
    if (!actor || actor.nodeConfig?.ticketArchitect !== true) {
      throw new Error('only this ticket architect can complete tasks');
    }
    const taskId = text(input.taskId, 200);
    const result = text(input.result, 12000);
    const targetTask = (ticket.tasks || []).find((item) => item.id === taskId);
    if (!targetTask) throw new Error('task not found');
    if (targetTask.status === 'running') {
      throw new Error('task is running; wait for the conversation to finish');
    }
    const updated = updateTicket(ticket.id, (entry) => {
      const task = (entry.tasks || []).find((item) => item.id === taskId);
      if (!task) throw new Error('task not found');
      task.status = 'done';
      task.result = result || task.result || '已验收';
      task.doneAt = Date.now();
      task.updatedAt = Date.now();
      const run = (task.runs || []).slice(-1)[0];
      if (run) {
        run.status = 'done';
        run.result = task.result;
        run.endedAt = Date.now();
      }
      pushTaskStep(entry, task, '任务验收通过', {
        actor: actorFor(actor),
        result: task.result,
      });
      pushFlow(entry, 'executing', actorFor(actor), `任务验收：${task.title}`, {
        result: task.result,
      });
      applyHumanStatus(entry, actorFor(actor), {
        headline: `已验收：${task.title}`,
        detail: '这一项已经完成并通过检查。',
        next: '继续下一项工作。',
      });
      const tasks = entry.tasks || [];
      const allDone = tasks.length > 0 && tasks.every((item) => item.status === 'done');
      entry.status = allDone ? 'review' : 'in_progress';
    });
    return updated;
  }

  function complete(ticketId, actorSessionId, input = {}) {
    const ticket = get(ticketId);
    if (!ticket) throw new Error('ticket not found');
    const actor = sessionStore.getSession(actorSessionId);
    if (!actor || actor.nodeConfig?.ticketArchitect !== true) {
      throw new Error('only this ticket architect can complete the ticket');
    }
    const remaining = (ticket.tasks || []).filter(
      (task) => task.status !== 'done'
    );
    if (remaining.length > 0) {
      throw new Error(
        `还有 ${remaining.length} 个任务没有验收：${remaining
          .map((task) => task.title)
          .join('、')}`
      );
    }
    const result = text(input.result, 32000);
    return updateTicket(ticket.id, (entry) => {
      entry.status = 'done';
      entry.result = result || entry.result || '已完成';
      entry.progress = 100;
      entry.doneAt = Date.now();
      pushFlow(entry, 'done', actorFor(actor), '完成工单', {
        result: entry.result,
      });
      applyHumanStatus(entry, actorFor(actor), {
        headline: progressHeadline(input.headline, entry.result),
        detail: entry.result,
        next: '可以查看最终结果；如有问题可以继续提交补充工单。',
      });
      pushReport(
        entry,
        actorFor(actor),
        '工单完成',
        entry.result,
        '',
        'complete'
      );
    });
  }

  function report(ticketId, actorSessionId, input = {}) {
    const ticket = get(ticketId);
    if (!ticket) throw new Error('ticket not found');
    const actor = sessionStore.getSession(actorSessionId);
    if (!actor) throw new Error('actor session not found');
    if (
      actor.nodeRole === 'manager' &&
      actor.id !== ticket.managerId
    ) {
      throw new Error('ticket belongs to another manager');
    }
    if (
      actor.nodeRole !== 'manager' &&
      actor.nodeConfig?.ticketId !== ticket.id
    ) {
      throw new Error('session is not bound to this ticket');
    }
    const title = text(input.title, 300) || '进展报告';
    const summary = text(input.summary || input.text, 32000);
    if (!summary) throw new Error('report summary is required');
    const category = normalizeReportCategory(input.category);
    if (!category) {
      throw new Error(
        'report category is required: progress or report'
      );
    }
    if (category === 'process') {
      throw new Error(
        'process reports are disabled; use ticket_progress for the current status'
      );
    }
    return updateTicket(ticket.id, (entry) => {
      pushReport(
        entry,
        actorFor(actor),
        title,
        summary,
        input.note,
        'report',
        category,
        input.excerpt
      );
      pushFlow(entry, 'report', actorFor(actor), title, {
        note: input.note,
        result: summary,
      });
    });
  }

  function progress(ticketId, actorSessionId, input = {}) {
    const ticket = get(ticketId);
    if (!ticket) throw new Error('ticket not found');
    const actor = sessionStore.getSession(actorSessionId);
    if (!actor) throw new Error('actor session not found');
    if (
      actor.nodeRole === 'manager' &&
      actor.id !== ticket.managerId
    ) {
      throw new Error('ticket belongs to another manager');
    }
    if (
      actor.nodeRole !== 'manager' &&
      actor.nodeConfig?.ticketId !== ticket.id
    ) {
      throw new Error('session is not bound to this ticket');
    }
    const headline = progressHeadline(
      input.headline || input.title,
      input.summary || input.text
    );
    const summary = text(input.summary || input.text, 4000);
    if (!summary) throw new Error('progress summary is required');
    const wantedStatus = ['in_progress', 'review', 'blocked'].includes(
      input.status
    )
      ? input.status
      : '';
    return updateTicket(ticket.id, (entry) => {
      if (entry.status !== 'done' && entry.status !== 'cancelled') {
        entry.status = wantedStatus || 'in_progress';
      }
      entry.lastProgressAt = Date.now();
      applyHumanStatus(entry, actorFor(actor), {
        headline,
        detail: summary,
        next: input.next,
        needs: input.needs,
      });
      pushFlow(entry, 'progress', actorFor(actor), headline, {
        note: input.next || '',
        result: summary,
      });
    });
  }

  function question(ticketId, actorSessionId, input = {}) {
    const ticket = get(ticketId);
    if (!ticket) throw new Error('ticket not found');
    const actor = sessionStore.getSession(actorSessionId);
    if (!actor) throw new Error('actor session not found');
    if (
      actor.nodeRole === 'manager' &&
      actor.id !== ticket.managerId
    ) {
      throw new Error('ticket belongs to another manager');
    }
    if (
      actor.nodeRole !== 'manager' &&
      actor.nodeConfig?.ticketId !== ticket.id
    ) {
      throw new Error('session is not bound to this ticket');
    }
    const questions = Array.isArray(input.questions)
      ? input.questions.slice(0, 5)
      : [];
    if (questions.length === 0) throw new Error('question list is required');
    const lines = questions.map((item, index) => {
      const options = Array.isArray(item?.options)
        ? item.options
            .map((option) => String(option?.label || '').trim())
            .filter(Boolean)
            .join(' / ')
        : '';
      return `${index + 1}. ${String(item?.question || '').trim()}${
        options ? `（可选：${options}）` : ''
      }`;
    });
    const mode =
      input.mode === 'timed' ||
      (!input.mode && Number(input.timeoutSeconds) > 0)
        ? 'timed'
        : 'blocking';
    const timeoutSeconds =
      mode === 'timed'
        ? Math.max(
            15,
            Math.min(3600, Math.round(Number(input.timeoutSeconds) || 300))
          )
        : 0;
    const modeLine =
      mode === 'timed'
        ? `模式：限时，用户无操作 ${timeoutSeconds} 秒后继续`
        : '模式：不限时，永久等待回答';
    const title =
      text(input.title, 300) ||
      `需要确认：${String(questions[0]?.header || questions[0]?.question || '').slice(
        0,
        80
      )}`;
    return updateTicket(ticket.id, (entry) => {
      entry.lastQuestionAt = Date.now();
      pushReport(
        entry,
        actorFor(actor),
        title,
        `${modeLine}\n\n${lines.join('\n')}`,
        '',
        'question'
      );
      applyHumanStatus(entry, actorFor(actor), {
        headline: `等待你回答：${title}`,
        detail: String(questions[0]?.question || title).slice(0, 500),
        next: '回答后继续执行。',
        needs: '请在首页“待处理”中回答问卷。',
      });
      pushFlow(entry, 'question', actorFor(actor), title, {
        result: lines.join('\n'),
      });
    });
  }

  function answer(ticketId, actorSessionId, input = {}) {
    const ticket = get(ticketId);
    if (!ticket) throw new Error('ticket not found');
    const actor = sessionStore.getSession(actorSessionId);
    if (!actor) throw new Error('actor session not found');
    const summary = text(input.answer || input.summary, 12000);
    if (!summary) throw new Error('answer is required');
    return updateTicket(ticket.id, (entry) => {
      const reports = Array.isArray(entry.reports) ? entry.reports : [];
      const questionReport = [...reports]
        .reverse()
        .find(
          (report) =>
            report.kind === 'question' &&
            !report.answerAt &&
            (report.actor?.sessionId || '') === String(actor.id || '')
        );
      if (questionReport) {
        questionReport.answer = summary;
        questionReport.answerAt = Date.now();
        questionReport.summary = `${questionReport.summary}\n\n---\n\n**回答**\n\n${summary}`;
        questionReport.note = clip(
          input.cancelled === true ? '询问已取消' : '',
          16000
        );
      } else {
        pushReport(
          entry,
          actorFor(actor),
          '用户回答',
          summary,
          input.cancelled === true ? '询问已取消' : '',
          'answer'
        );
      }
      applyHumanStatus(entry, actorFor(actor), {
        headline: input.cancelled === true ? '问卷已取消，继续执行' : '已收到回答，继续执行',
        detail: '你的回答已经记录，接下来会按这个结果推进。',
        next: '继续当前工作。',
      });
      pushFlow(entry, 'answer', actorFor(actor), '用户回答', {
        result: summary,
      });
    });
  }

  function comment(ticketId, actorSessionId, input = {}) {
    const ticket = get(ticketId);
    if (!ticket) throw new Error('ticket not found');
    const actor = sessionStore.getSession(actorSessionId);
    if (!actor) throw new Error('actor session not found');
    if (
      actor.nodeRole === 'manager' &&
      actor.id !== ticket.managerId
    ) {
      throw new Error('ticket belongs to another manager');
    }
    if (
      actor.nodeRole !== 'manager' &&
      actor.nodeConfig?.ticketId !== ticket.id
    ) {
      throw new Error('session is not bound to this ticket');
    }
    const note = text(input.text || input.note, 8000);
    if (!note) throw new Error('comment text is required');
    return updateTicket(ticket.id, (entry) => {
      pushFlow(entry, 'note', actorFor(actor), '补充说明', { note });
    });
  }

  function scheduleArchitectReview(ticketId, task) {
    let attempts = 0;
    const attempt = () => {
      attempts += 1;
      if (attempts > 40) return;
      const ticket = get(ticketId);
      if (!ticket || ticket.status === 'done' || ticket.status === 'cancelled') {
        return;
      }
      if (!ticket.pendingReview) return;
      const session = architectSession(ticket);
      if (!session) return;
      if (runner.activeRunForSession?.(session.id)) {
        setTimeout(attempt, 1500).unref?.();
        return;
      }
      startArchitect(ticketId, 'review', task);
    };
    setTimeout(attempt, 700).unref?.();
  }

  function handleTaskDone(meta, ticket, task, session, event) {
    const finalText = clip(event?.payload?.text || '', 16000);
    if (typeof commitWorktree === 'function') {
      try {
        commitWorktree(
          Array.isArray(task.directories) ? task.directories : [],
          `${ticket.key}: ${task.title}`
        );
      } catch (error) {
        console.error('commit ticket task worktree failed', error);
      }
    }
    updateTicket(ticket.id, (entry) => {
      const target = (entry.tasks || []).find((item) => item.id === task.id);
      if (!target) return;
      target.status = 'review';
      target.result = finalText || target.result || '';
      target.updatedAt = Date.now();
      const run = (target.runs || []).slice(-1)[0];
      if (run) {
        run.status = 'done';
        run.result = target.result;
        run.endedAt = Date.now();
      }
      pushTaskStep(entry, target, '对话结束，等待架构师检查', {
        actor: actorFor(session),
        result: finalText,
      });
      pushFlow(entry, 'executing', actorFor(session), `任务对话结束：${target.title}`, {
        result: finalText,
      });
      applyHumanStatus(entry, actorFor(session), {
        headline: `等待验收：${target.title}`,
        detail: '这一步已经结束，架构师正在检查结果。',
        next: '检查通过后继续下一项。',
      });
      entry.status = 'review';
      entry.pendingReview = true;
    });
    scheduleArchitectReview(ticket.id, {
      ...task,
      status: 'review',
      result: finalText,
    });
  }

  function handleArchitectDone(meta, session, event) {
    const ticket = get(meta.ticketId);
    if (!ticket) return;
    const actor = actorFor(session);
    updateTicket(ticket.id, (entry) => {
      if (entry.status === 'done' || entry.status === 'cancelled') return;
      const tasks = Array.isArray(entry.tasks) ? entry.tasks : [];
      if (tasks.length === 0) {
        entry.status = 'blocked';
        pushFlow(entry, 'blocked', actor, '架构师没有创建任务', {
          note: clip(event?.payload?.text || '', 3000),
        });
        applyHumanStatus(entry, actor, {
          headline: '没有生成可执行任务',
          detail: clip(
            event?.payload?.text ||
              '这一轮没有拆出可执行任务，需要重新开始或补充需求。',
            1200
          ),
          next: '需要重新开始处理。',
          needs: '请确认需求是否足够明确。',
        });
        return;
      }
      if (
        tasks.every((task) => task.status === 'done') &&
        entry.status !== 'done'
      ) {
        entry.status = 'review';
        applyHumanStatus(entry, actor, {
          headline: '所有任务已验收，正在做最终检查',
          detail: '主要工作已经完成，接下来会检查合并结果和验收标准。',
          next: '检查通过后完成工单。',
        });
      } else if (tasks.some((task) => task.status === 'running')) {
        entry.status = 'in_progress';
      }
      pushFlow(entry, 'architecture', actor, '架构师本轮结束', {
        note: clip(event?.payload?.text || '', 5000),
      });
    });
  }

  function handleRunDone(meta, sessionId, event) {
    const ticket = get(meta.ticketId);
    if (!ticket) {
      settleRun(meta?.ticketId, meta, true);
      return;
    }
    try {
      const session = sessionStore.getSession(sessionId);
      if (meta.kind === 'architect') {
        handleArchitectDone(meta, session, event);
        return;
      }
      if (meta.kind === 'task') {
        const task = (ticket.tasks || []).find((item) => item.id === meta.taskId);
        if (task) handleTaskDone(meta, ticket, task, session, event);
      }
    } finally {
      settleRun(meta?.ticketId, meta, true);
    }
  }

  function handleRunError(meta, sessionId, event) {
    const ticket = get(meta.ticketId);
    if (!ticket) {
      settleRun(meta?.ticketId, meta, false);
      return;
    }
    const session = sessionStore.getSession(sessionId);
    const actor = actorFor(session);
    const message = clip(event?.payload?.error || 'request failed', 4000);
    try {
      updateTicket(ticket.id, (entry) => {
        if (meta.kind === 'task') {
          const task = (entry.tasks || []).find((item) => item.id === meta.taskId);
          if (task) {
            task.status = 'blocked';
            task.updatedAt = Date.now();
            const run = (task.runs || []).slice(-1)[0];
            if (run) {
              run.status = 'error';
              run.result = message;
              run.endedAt = Date.now();
            }
            pushTaskStep(entry, task, '任务对话出错', {
              actor,
              note: message,
            });
          }
        } else {
          entry.status = 'blocked';
        }
        pushFlow(entry, 'blocked', actor, '执行出错', { note: message });
        applyHumanStatus(entry, actor, {
          headline: '执行出错，已暂停',
          detail: '这一步没有正常完成，需要重新开始或补充说明。',
          next: '可以重试这张工单。',
          needs: '请查看错误信息，必要时补充需求。',
        });
      });
    } finally {
      settleRun(meta?.ticketId, meta, false);
    }
  }

  function retry(ticketId, actorSessionId = '', input = {}) {
    const ticket = get(ticketId);
    if (!ticket) throw new Error('ticket not found');
    if (ticket.status === 'done' || ticket.status === 'cancelled') {
      throw new Error('ticket is already closed');
    }
    if (ticket.status === 'draft') {
      throw new Error('draft ticket is waiting for the manager to submit it');
    }
    const actor = sessionStore.getSession(actorSessionId);
    const manager = getManagerForTicket(ticket);
    if (!manager) throw new Error('manager not found');
    if (!ticket.architect?.sessionId) {
      const session = createArchitectSession(ticket, manager);
      updateTicket(ticket.id, (entry) => {
        entry.architect = {
          sessionId: session.id,
          title: session.title || `架构师 · ${ticket.key}`,
          agentId: LEAD_ENGINEER_AGENT_ID,
          agentName: '架构师',
        };
      });
    }
    const tasks = Array.isArray(ticket.tasks) ? ticket.tasks : [];
    updateTicket(ticket.id, (entry) => {
      entry.status = tasks.length > 0 ? 'review' : 'analyzing';
      entry.architectRun = null;
      entry.recoveryAttempts = 0;
      entry.recoveryHalted = false;
      for (const item of entry.tasks || []) {
        if (item.status !== 'running') continue;
        item.status = 'blocked';
        item.updatedAt = Date.now();
        const run = [...(item.runs || [])]
          .reverse()
          .find((candidate) => candidate.status === 'running');
        if (run) {
          run.status = 'interrupted';
          run.endedAt = Date.now();
          run.result = run.result || '人工重新开始前的残留执行';
        }
      }
      pushFlow(entry, 'retry', actorFor(actor || manager), '重新开始', {
        note: text(input.note, 1000),
      });
      applyHumanStatus(entry, actorFor(actor || manager), {
        headline: '已重新开始处理',
        detail:
          text(input.note, 1000) ||
          '架构师正在重新检查这张工单并继续推进。',
        next: '等待新的执行结果。',
      });
    });
    startArchitect(ticket.id, tasks.length > 0 ? 'review' : 'initial');
    return get(ticket.id);
  }

  function continueTicket(ticketId, input = {}) {
    const ticket = get(ticketId);
    if (!ticket) {
      return { ok: false, notFound: true, error: 'ticket not found' };
    }
    if (ticket.status === 'done' || ticket.status === 'cancelled') {
      return { ok: false, error: 'ticket is already closed' };
    }
    if (ticket.status === 'draft') {
      return {
        ok: false,
        error: 'draft ticket should continue in the manager conversation',
      };
    }
    const message = text(input.text, 16000) || '继续';
    const taskId = text(input.taskId, 200);
    if (taskId) {
      const ticketTask = (ticket.tasks || []).find(
        (item) => item.id === taskId
      );
      if (!ticketTask) {
        return { ok: false, notFound: true, error: 'task not found' };
      }
      const session = sessionStore.getSession(ticketTask.sessionId);
      if (!session) {
        return { ok: false, error: 'task session not found' };
      }
      if (runner.activeRunForSession?.(session.id)) {
        return { ok: false, busy: true, error: '任务正在执行中，请稍后再继续' };
      }
      const agent =
        getAgent?.(ticketTask.agentId) || getAgent?.(DEFAULT_WORKER_AGENT_ID);
      if (!agent) return { ok: false, error: 'task agent not found' };
      let activeSession = session;
      if (session.agentId !== agent.id) {
        activeSession =
          sessionStore.updateSessionNode(session.id, { agentId: agent.id }) ||
          session;
      }
      const runId = crypto.randomUUID();
      updateTicket(ticket.id, (entry) => {
        if (entry.status === 'done' || entry.status === 'cancelled') return;
        const target = (entry.tasks || []).find((item) => item.id === taskId);
        if (!target) return;
        target.status = 'running';
        target.updatedAt = Date.now();
        target.startedAt = target.startedAt || Date.now();
        target.runs = Array.isArray(target.runs) ? target.runs : [];
        target.runs.push({
          id: id('taskrun'),
          runId,
          at: Date.now(),
          agentId: agent.id,
          agentName: agent.name,
          model: target.model,
          reasoningEffort: target.reasoningEffort,
          prompt: message,
          status: 'running',
          result: '',
          continuation: true,
        });
        target.runs = target.runs.slice(-30);
        pushTaskStep(entry, target, '继续对话', {
          actor: actorFor(activeSession),
          note: message,
        });
        entry.status = 'in_progress';
        entry.pendingReview = false;
        entry.recoveryAttempts = 0;
        entry.recoveryHalted = false;
        pushFlow(
          entry,
          'continue',
          actorFor(activeSession),
          `继续任务：${target.title}`,
          { note: message }
        );
        applyHumanStatus(entry, actorFor(activeSession), {
          headline: `已收到继续指令：${target.title}`,
          detail: '任务 Agent 正在根据当前对话决定下一步。',
          next: '完成后由架构师验收。',
        });
      });
      const started = startSessionRun(activeSession, message, {
        ticketId: ticket.id,
        kind: 'task',
        taskId,
        model: ticketTask.model,
        reasoningEffort: ticketTask.reasoningEffort,
        runId,
      });
      if (!started.ok && !started.busy) {
        updateTicket(ticket.id, (entry) => {
          const item = (entry.tasks || []).find((task) => task.id === taskId);
          if (item) {
            item.status = 'blocked';
            item.updatedAt = Date.now();
            const run = (item.runs || []).find(
              (candidate) => candidate.runId === runId
            );
            if (run) {
              run.status = 'error';
              run.result = started.error || 'unknown error';
              run.endedAt = Date.now();
            }
            pushTaskStep(entry, item, '继续对话失败', {
              note: started.error || 'unknown error',
            });
          }
          entry.status = 'blocked';
          pushFlow(entry, 'blocked', actorFor(activeSession), '继续对话失败', {
            note: started.error || 'unknown error',
          });
          applyHumanStatus(entry, actorFor(activeSession), {
            headline: '继续对话失败，已暂停',
            detail: started.error || 'unknown error',
            next: '可以再次输入继续。',
          });
        });
      }
      return {
        ok: started.ok,
        busy: started.busy,
        error: started.error,
        runId: started.runId,
        kind: 'task',
        taskId,
      };
    }
    const session = architectSession(ticket);
    if (!session) return { ok: false, error: 'architect session unavailable' };
    if (runner.activeRunForSession?.(session.id)) {
      return { ok: false, busy: true, error: '架构师正在执行中，请稍后再继续' };
    }
    const runId = crypto.randomUUID();
    let closed = false;
    updateTicket(ticket.id, (entry) => {
      if (entry.status === 'done' || entry.status === 'cancelled') {
        closed = true;
        return;
      }
      if (entry.status !== 'analyzing') entry.status = 'in_progress';
      entry.pendingReview = false;
      entry.recoveryAttempts = 0;
      entry.recoveryHalted = false;
      entry.architectRun = {
        runId,
        mode: 'continue',
        taskId: null,
        startedAt: Date.now(),
      };
      pushFlow(entry, 'continue', actorFor(session), '继续对话', {
        note: message,
      });
      applyHumanStatus(entry, actorFor(session), {
        headline: '已收到继续指令，正在处理',
        detail: '架构师正在根据当前对话和工单状态决定下一步。',
        next: '等待新的进展。',
      });
    });
    if (closed) {
      return { ok: false, error: 'ticket is already closed' };
    }
    const started = startSessionRun(session, message, {
      ticketId: ticket.id,
      kind: 'architect',
      mode: 'continue',
      taskId: null,
      runId,
    });
    if (!started.ok && !started.busy) {
      updateTicket(ticket.id, (entry) => {
        if (entry.architectRun?.runId === runId) entry.architectRun = null;
        entry.status = 'blocked';
        entry.pendingReview = false;
        pushFlow(entry, 'blocked', actorFor(session), '继续对话失败', {
          note: started.error || 'unknown error',
        });
        applyHumanStatus(entry, actorFor(session), {
          headline: '继续对话失败，已暂停',
          detail: started.error || 'unknown error',
          next: '可以再次输入继续。',
        });
      });
    }
    return {
      ok: started.ok,
      busy: started.busy,
      error: started.error,
      runId: started.runId,
      kind: 'architect',
    };
  }

  function tick() {
    const state = readState();
    for (const ticket of state.tickets) {
      if (!OPEN_STATUSES.has(ticket.status)) continue;
      if (ticket.status === 'draft') continue;
      if (ticket.recoveryHalted) continue;
      const tasks = Array.isArray(ticket.tasks) ? ticket.tasks : [];
      for (const task of tasks) {
        if (task.status !== 'created' || task.autoStart === false) continue;
        const session = sessionStore.getSession(task.sessionId);
        if (session && !runner.activeRunForSession?.(session.id)) {
          startTask(ticket.id, task.id, { prompt: task.prompt });
        }
      }
      if (ticket.pendingReview) {
        const session = architectSession(ticket);
        if (session && !runner.activeRunForSession?.(session.id)) {
          startArchitect(ticket.id, 'review');
        }
      }
    }
  }

  function lastAgentText(sessionId) {
    return String(lastAgentMessage(sessionId)?.text || '').trim();
  }

  function finishRecoveredRun(ticket, meta) {
    const task =
      meta.kind === 'task'
        ? (ticket.tasks || []).find((item) => item.id === meta.taskId)
        : null;
    const sessionId =
      meta.kind === 'task' ? task?.sessionId : ticket.architect?.sessionId;
    if (!sessionId) {
      blockRecovery(
        ticket.id,
        task?.id || '',
        '恢复失败，已暂停',
        '找不到这次执行对应的会话，无法自动接续。'
      );
      return false;
    }
    if (meta.kind === 'task' && task && task.status !== 'running') {
      settleRun(ticket.id, meta, true);
      return true;
    }
    handleRunDone(meta, sessionId, {
      payload: { text: lastAgentText(sessionId) },
    });
    return true;
  }

  function failRecoveredRun(ticket, meta, error) {
    const task =
      meta.kind === 'task'
        ? (ticket.tasks || []).find((item) => item.id === meta.taskId)
        : null;
    const sessionId =
      meta.kind === 'task' ? task?.sessionId : ticket.architect?.sessionId;
    if (!sessionId) {
      blockRecovery(
        ticket.id,
        task?.id || '',
        '恢复失败，已暂停',
        '找不到这次执行对应的会话，无法自动接续。'
      );
      return false;
    }
    handleRunError(meta, sessionId, {
      payload: { error: error || 'run failed' },
    });
    return true;
  }

  function resumeTaskRun(ticket, task, runId) {
    const session = sessionStore.getSession(task.sessionId);
    if (!session) {
      blockRecovery(
        ticket.id,
        task.id,
        '恢复失败，已暂停',
        '任务会话已经不存在，无法自动接续执行。'
      );
      return { ok: false, blocked: true };
    }
    const started = startTask(ticket.id, task.id, {
      recovery: true,
      interruptedRunId: runId,
    });
    if (
      !started?.ok &&
      !started?.busy &&
      !started?.halted
    ) {
      const latest = get(ticket.id);
      if (latest?.status === 'blocked' || latest?.recoveryHalted) {
        return { ok: false, blocked: true };
      }
      blockRecovery(
        ticket.id,
        task.id,
        '恢复失败，已暂停',
        started?.error || '任务无法重新启动。'
      );
      return { ok: false, blocked: true };
    }
    return started;
  }

  function resumeArchitectRun(ticket, mode = 'recover', task = null) {
    let current = get(ticket.id) || ticket;
    if (!current.architect?.sessionId || !architectSession(current)) {
      const manager = getManagerForTicket(current);
      if (!manager) {
        blockRecovery(
          current.id,
          '',
          '恢复失败，已暂停',
          '找不到这张工单的项目经理，无法创建架构师。'
        );
        return { ok: false, blocked: true };
      }
      try {
        const session = createArchitectSession(current, manager);
        current =
          updateTicket(current.id, (entry) => {
            entry.architect = {
              sessionId: session.id,
              title: session.title || `架构师 · ${entry.key}`,
              agentId: LEAD_ENGINEER_AGENT_ID,
              agentName: '架构师',
              startedAt: entry.architect?.startedAt || Date.now(),
            };
            pushFlow(
              entry,
              'architecture',
              actorFor(manager),
              '重新创建专属架构师',
              { note: session.id }
            );
          }) || current;
      } catch (error) {
        blockRecovery(
          current.id,
          '',
          '恢复失败，已暂停',
          `创建架构师失败：${error.message || error}`
        );
        return { ok: false, blocked: true };
      }
    }
    let session = architectSession(current);
    if (!session) {
      blockRecovery(
        current.id,
        '',
        '恢复失败，已暂停',
        '架构师会话已经不存在，无法自动接续执行。'
      );
      return { ok: false, blocked: true };
    }
    if (
      current.status === 'analyzing' &&
      (!Array.isArray(session.msgs) || session.msgs.length === 0)
    ) {
      try {
        copyManagerConversation(current, session.id);
        session = sessionStore.getSession(session.id) || session;
      } catch (error) {
        console.error('copy manager conversation during recovery failed', error);
      }
    }
    const started = startArchitect(current.id, mode, task);
    if (
      !started?.ok &&
      !started?.busy &&
      !started?.halted
    ) {
      const latest = get(current.id);
      if (latest?.status === 'blocked' || latest?.recoveryHalted) {
        return { ok: false, blocked: true };
      }
      blockRecovery(
        current.id,
        '',
        '恢复失败，已暂停',
        started?.error || '架构师无法重新启动。'
      );
      return { ok: false, blocked: true };
    }
    return started;
  }

  function recoverTicket(ticket, interruptedSessions) {
    let current = ticket;
    const tasks = () =>
      Array.isArray(current.tasks) ? current.tasks : [];
    const architectRun = current.architectRun;
    let architectSettled = false;
    const architectMeta = architectRun
      ? {
          ticketId: current.id,
          kind: 'architect',
          runId: architectRun.runId,
          mode: architectRun.mode || 'recover',
          taskId: architectRun.taskId || null,
        }
      : null;
    if (architectRun) {
      const run =
        typeof sessionStore.getRun === 'function'
          ? sessionStore.getRun(architectRun.runId)
          : null;
      if (run?.status === 'done') {
        finishRecoveredRun(current, architectMeta);
        current = get(current.id) || current;
        if (current.status === 'blocked' || current.recoveryHalted) return;
        architectSettled = true;
      } else if (run && run.status !== 'interrupted' && run.status !== 'running') {
        failRecoveredRun(
          current,
          architectMeta,
          run.error || '架构师执行失败'
        );
        return;
      } else if (!tasks().some((task) => task.status === 'running')) {
        resumeArchitectRun(current, 'recover');
        return;
      }
    }

    let recoveredTask = false;
    let finishedTask = false;
    for (const task of tasks().filter((item) => item.status === 'running')) {
      const lastRun =
        [...(task.runs || [])]
          .reverse()
          .find((run) => run.status === 'running') ||
        [...(task.runs || [])].reverse().find((run) => run.runId);
      const runId = lastRun?.runId || '';
      const run =
        runId && typeof sessionStore.getRun === 'function'
          ? sessionStore.getRun(runId)
          : null;
      const meta = {
        ticketId: current.id,
        kind: 'task',
        taskId: task.id,
        runId,
      };
      if (run?.status === 'done') {
        finishRecoveredRun(current, meta);
        current = get(current.id) || current;
        if (current.status === 'blocked' || current.recoveryHalted) return;
        finishedTask = true;
        continue;
      }
      if (run && run.status !== 'interrupted' && run.status !== 'running') {
        failRecoveredRun(current, meta, run.error || '任务执行失败');
        return;
      }
      const started = resumeTaskRun(current, task, runId);
      if (started?.halted || started?.blocked) return;
      recoveredTask = Boolean(started?.ok);
      current = get(current.id) || current;
      if (current.recoveryHalted || current.status === 'blocked') return;
    }

    if (recoveredTask || finishedTask) return;
    if (architectRun && !architectSettled) return;
    if (current.status === 'blocked' || current.recoveryHalted) return;
    if (current.status === 'analyzing') {
      resumeArchitectRun(current, 'recover');
      return;
    }
    if (
      current.architect?.sessionId &&
      interruptedSessions.has(current.architect.sessionId)
    ) {
      resumeArchitectRun(current, 'recover');
      return;
    }
    if (current.pendingReview) {
      const reviewTask = tasks().find((task) => task.status === 'review');
      resumeArchitectRun(current, 'review', reviewTask || null);
      return;
    }
    if (tasks().some((task) => task.status === 'created')) return;
    if (
      current.status === 'in_progress' ||
      current.status === 'review'
    ) {
      resumeArchitectRun(current, 'recover');
    }
  }

  function recoverInterruptedWork(interruptedRuns = []) {
    const interruptedSessions = new Set(
      interruptedRuns
        .map((run) => String(run?.sessionId || '').trim())
        .filter(Boolean)
    );
    for (const ticket of readState().tickets) {
      if (!ticket) continue;
      if (
        ticket.status === 'draft' ||
        ticket.status === 'done' ||
        ticket.status === 'cancelled'
      ) {
        continue;
      }
      if (ticket.recoveryHalted) continue;
      try {
        recoverTicket(ticket, interruptedSessions);
      } catch (error) {
        console.error('ticket recovery failed', ticket.id, error);
        try {
          blockRecovery(
            ticket.id,
            '',
            '恢复失败，已暂停',
            `自动恢复时出错：${error.message || error}`
          );
        } catch {
          /* ignore */
        }
      }
    }
  }

  function start(options = {}) {
    if (timer) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    for (const ticket of readState().tickets) {
      if (ticket.status === 'done' || ticket.status === 'cancelled') continue;
      if (ticket.architect?.sessionId) {
        const session = sessionStore.getSession(ticket.architect.sessionId);
        if (session) watchTicketSession?.(session);
      }
      for (const task of ticket.tasks || []) {
        const session = sessionStore.getSession(task.sessionId);
        if (session) watchTicketSession?.(session);
      }
    }
    const interruptedRuns = Array.isArray(options?.interruptedRuns)
      ? options.interruptedRuns
      : [];
    recoveryTimer = setTimeout(() => {
      recoveryTimer = null;
      try {
        recoverInterruptedWork(interruptedRuns);
      } catch (error) {
        console.error('ticket recovery failed', error);
      }
    }, RECOVERY_DELAY_MS);
    recoveryTimer.unref?.();
    timer = setInterval(() => {
      try {
        tick();
      } catch (error) {
        console.error('ticket tick failed', error);
      }
    }, 2500);
    timer.unref?.();
  }

  function stop() {
    if (recoveryTimer) clearTimeout(recoveryTimer);
    recoveryTimer = null;
    if (timer) clearInterval(timer);
    timer = null;
    for (const watcher of watchers.values()) {
      try {
        watcher.unsubscribe?.();
      } catch {
        /* ignore */
      }
    }
    watchers.clear();
  }

  function unwatchSession(sessionId) {
    const watcher = watchers.get(sessionId);
    if (!watcher) return;
    try {
      watcher.unsubscribe?.();
    } catch {
      /* ignore */
    }
    watchers.delete(sessionId);
  }

  function deleteTicket(ticketId) {
    const ticket = get(ticketId);
    if (!ticket) throw new Error('ticket not found');
    const sessionIds = new Set();
    if (ticket.architect?.sessionId) sessionIds.add(ticket.architect.sessionId);
    for (const task of ticket.tasks || []) {
      if (task.sessionId) sessionIds.add(task.sessionId);
    }
    if (ticket.status === 'draft' && ticket.managerId) {
      sessionIds.add(ticket.managerId);
    }
    const sessionList = [...sessionIds];
    if (sessionList.length > 0) {
      try {
        runner.cancelSessionRuns?.(sessionList);
      } catch {
        /* ignore */
      }
    }
    for (const sessionId of ticket.architect?.sessionId
      ? [ticket.architect.sessionId]
      : []) {
      try {
        sessionStore.deleteSessionsTree(sessionId);
      } catch (error) {
        console.error('delete ticket architect session failed', error);
      }
      unwatchSession(sessionId);
    }
    for (const task of ticket.tasks || []) {
      if (!task.sessionId) continue;
      try {
        sessionStore.deleteSessionsTree(task.sessionId);
      } catch (error) {
        console.error('delete ticket task session failed', error);
      }
      unwatchSession(task.sessionId);
    }
    if (
      ticket.status === 'draft' &&
      ticket.managerId &&
      Number.isFinite(Number(ticket.draftStartSeq))
    ) {
      try {
        sessionStore.truncateSessionMessages(
          ticket.managerId,
          Math.max(0, Number(ticket.draftStartSeq))
        );
      } catch (error) {
        console.error('truncate ticket conversation failed', error);
      }
    }
    try {
      for (const node of sessionStore.listSystemNodes(ticket.managerId)) {
        if (
          (node.sessionId && sessionIds.has(node.sessionId)) ||
          (node.taskId && (ticket.tasks || []).some((task) => task.id === node.taskId))
        ) {
          sessionStore.deleteSystemNode(node.id);
        }
      }
    } catch (error) {
      console.error('delete ticket system nodes failed', error);
    }
    titleJobs.delete(ticket.id);
    const state = readState();
    state.tickets = state.tickets.filter((item) => item.id !== ticket.id);
    writeState(state);
    notifyTicket({ id: null, managerId: ticket.managerId });
    notifyWorknodes(ticket.managerId);
    return {
      ok: true,
      id: ticket.id,
      key: ticket.key,
      managerId: ticket.managerId,
      sessions: [...sessionIds],
    };
  }

  function removeForManager(managerId) {
    const id = String(managerId || '').trim();
    if (!id) return 0;
    const state = readState();
    const before = state.tickets.length;
    state.tickets = state.tickets.filter((ticket) => ticket.managerId !== id);
    if (state.tickets.length !== before) {
      writeState(state);
      notifyTicket({ id: null, managerId: id });
      notifyWorknodes(id);
    }
    return before - state.tickets.length;
  }

  return {
    list,
    listPage,
    get,
    ticketForSession,
    markReportRead,
    ensureDraft,
    beginManagerTurn,
    managerReply,
    submitForManager,
    createTask,
    updateTask,
    runTask,
    completeTask,
    complete,
    report,
    progress,
    question,
    answer,
    comment,
    retry,
    continueTicket,
    deleteTicket,
    removeForManager,
    start,
    stop,
  };
}

module.exports = {
  createTicketService,
  reportExcerpt,
  firstProgressSentence,
};
