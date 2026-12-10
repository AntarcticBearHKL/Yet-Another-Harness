'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const store = require('../src/store');
const {
  SCHEDULER_AGENT_ID,
  MANAGER_AGENT_ID,
  LEAD_ENGINEER_AGENT_ID,
} = require('../src/agent-defaults');

const ACTIVE_STATUSES = new Set([
  'submitted',
  'analyzing',
  'dispatched',
  'planning',
  'in_progress',
  'review',
]);
const FINAL_STATUSES = new Set(['done', 'cancelled']);
const SUBTASK_DONE = new Set(['done', 'review']);

function text(value, limit = 8000) {
  return String(value ?? '').trim().slice(0, limit);
}

function clip(value, limit = 4000) {
  const raw = String(value ?? '').trim();
  if (raw.length <= limit) return raw;
  return `${raw.slice(0, limit)}\n…`;
}

function id(prefix) {
  return `${prefix}-${crypto.randomUUID()}`;
}

function actorFor(session) {
  if (!session) return { sessionId: '', title: '', agentId: '', role: '' };
  const index = Number(session.nodeConfig?.engineerIndex) || 0;
  const role = session.nodeConfig?.scheduler
    ? 'scheduler'
    : session.nodeRole === 'manager'
      ? 'manager'
      : index === 1
        ? 'architect'
        : index >= 2
          ? 'engineer'
          : 'worker';
  return {
    sessionId: session.id,
    title: session.title || '未命名',
    agentId: session.agentId || '',
    role,
  };
}

function roleName(role) {
  if (role === 'manager') return '项目经理';
  if (role === 'scheduler') return '调度器';
  if (role === 'architect') return '架构师';
  if (role === 'engineer') return '工程师';
  return '执行员';
}

function createTicketService({
  store: sessionStore = store,
  runner,
  getAgent,
  ensureEngineers,
  dataDir,
  notify,
} = {}) {
  const file = path.join(dataDir, 'tickets.json');
  const watchers = new Map();
  let timer = null;

  function readState() {
    try {
      const raw = fs.readFileSync(file, 'utf8');
      const parsed = JSON.parse(raw);
      return {
        seq: Math.max(0, Number(parsed?.seq) || 0),
        tickets: Array.isArray(parsed?.tickets) ? parsed.tickets : [],
      };
    } catch {
      return { seq: 0, tickets: [] };
    }
  }

  function writeState(state) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
    try {
      fs.renameSync(temp, file);
    } catch {
      fs.copyFileSync(temp, file);
      fs.unlinkSync(temp);
    }
  }

  function notifyTicket(ticket) {
    try {
      notify?.({
        type: 'tickets.changed',
        ticketId: ticket?.id || null,
        managerId: ticket?.managerId || null,
      });
    } catch {
      /* ignore notifications */
    }
  }

  function getManager(managerId) {
    const manager = sessionStore.getSession(String(managerId || ''));
    return manager && manager.nodeRole === 'manager' ? manager : null;
  }

  function getManagerForTicket(ticket) {
    return getManager(ticket?.managerId);
  }

  function list(managerId = '') {
    const wanted = String(managerId || '').trim();
    const state = readState();
    return state.tickets
      .filter((ticket) => !wanted || ticket.managerId === wanted)
      .sort((left, right) => (right.updatedAt || 0) - (left.updatedAt || 0));
  }

  function get(ticketId) {
    const key = String(ticketId || '').trim();
    if (!key) return null;
    return readState().tickets.find((ticket) => ticket.id === key) || null;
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
    const subtasks = Array.isArray(ticket?.subtasks) ? ticket.subtasks : [];
    if (subtasks.length > 0) {
      const total = subtasks.reduce(
        (sum, subtask) =>
          sum +
          (subtask.status === 'done'
            ? 100
            : Math.max(0, Math.min(100, Number(subtask.progress) || 0))),
        0
      );
      return Math.round(total / subtasks.length);
    }
    return Math.max(0, Math.min(100, Number(ticket?.progress) || 0));
  }

  function pushFlow(ticket, stage, actor, action, extra = {}) {
    ticket.flow = Array.isArray(ticket.flow) ? ticket.flow : [];
    ticket.flow.push({
      id: id('flow'),
      at: Date.now(),
      stage: String(stage || ''),
      actor: actor || { sessionId: '', title: '', role: '', agentId: '' },
      action: String(action || ''),
      note: clip(extra.note || '', 3000),
      result: clip(extra.result || '', 4000),
    });
    ticket.flow = ticket.flow.slice(-300);
  }

  function pushSubtaskStep(ticket, subtask, action, extra = {}) {
    subtask.steps = Array.isArray(subtask.steps) ? subtask.steps : [];
    subtask.steps.push({
      id: id('substep'),
      at: Date.now(),
      action: String(action || ''),
      actor: extra.actor || null,
      note: clip(extra.note || '', 3000),
      result: clip(extra.result || '', 4000),
    });
    subtask.steps = subtask.steps.slice(-120);
    subtask.updatedAt = Date.now();
    return ticket;
  }

  function schedulerSession(manager) {
    const candidates = sessionStore
      .listWorkNodesMeta(manager.id)
      .filter(
        (session) =>
          !session?.archivedAt &&
          (session.nodeConfig?.scheduler === true ||
            session.agentId === SCHEDULER_AGENT_ID)
      );
    const existing = candidates[0] || null;
    for (const extra of candidates.slice(1)) {
      try {
        if ((extra.msgs?.length || 0) === 0) {
          sessionStore.deleteSession(extra.id);
          continue;
        }
        sessionStore.updateSessionNode(extra.id, {
          title: '调度器',
          nodeConfig: {
            ...(extra.nodeConfig || {}),
            kind: 'work',
            scheduler: true,
          },
        });
      } catch {
        /* best effort */
      }
    }
    if (existing) {
      if (
        existing.nodeConfig?.scheduler === true &&
        existing.title === '调度器'
      ) {
        return existing;
      }
      const updated = sessionStore.updateSessionNode(existing.id, {
        title: '调度器',
        nodeConfig: {
          ...(existing.nodeConfig || {}),
          kind: 'work',
          scheduler: true,
        },
      });
      return updated || existing;
    }
    const project = sessionStore.getProject(manager.projectId);
    const directories = Array.isArray(project?.directories)
      ? project.directories
      : [];
    const sessionId = crypto.randomUUID();
    sessionStore.createSession({
      id: sessionId,
      title: '调度器',
      system: store.DEFAULT_SYSTEM_PROMPT,
      agentId: SCHEDULER_AGENT_ID,
      projectId: manager.projectId,
      nodeRole: 'work',
      managerId: manager.id,
      nodeConfig: {
        kind: 'work',
        scheduler: true,
        directories,
      },
      mcpDisabled: [],
      pendingQueue: [],
    });
    notifyTicket({ id: null, managerId: manager.id });
    return sessionStore.getSession(sessionId);
  }

  async function teamSessions(manager) {
    if (typeof ensureEngineers === 'function') {
      try {
        await ensureEngineers(manager);
      } catch (error) {
        console.error('ensure ticket engineers failed', error);
      }
    }
    return sessionStore
      .listWorkNodesMeta(manager.id)
      .filter(
        (session) =>
          session &&
          !session.archivedAt &&
          session.nodeConfig?.engineer === true &&
          session.nodeConfig?.scheduler !== true
      )
      .sort(
        (left, right) =>
          (Number(left.nodeConfig?.engineerIndex) || 0) -
          (Number(right.nodeConfig?.engineerIndex) || 0)
      );
  }

  function isArchitect(session) {
    return (
      session?.nodeRole === 'work' &&
      session?.nodeConfig?.engineer === true &&
      Number(session.nodeConfig?.engineerIndex) === 1
    );
  }

  function isEngineer(session) {
    return (
      session?.nodeRole === 'work' &&
      session?.nodeConfig?.engineer === true &&
      Number(session.nodeConfig?.engineerIndex) >= 2
    );
  }

  function isScheduler(session) {
    return session?.nodeConfig?.scheduler === true;
  }

  function actorIsArchitect(session) {
    return isArchitect(session);
  }

  function actorIsScheduler(session) {
    return isScheduler(session);
  }

  function resolveAssignee(sessions, raw, fallbackRole = 'engineer') {
    const value = text(raw, 200).toLowerCase();
    const find = (predicate) => sessions.find(predicate) || null;
    if (value) {
      const match = find(
        (session) =>
          session.id.toLowerCase() === value ||
          String(session.title || '').toLowerCase() === value ||
          String(session.agentId || '').toLowerCase() === value
      );
      if (match) return match;
      if (/架构|architect|lead/.test(value)) {
        return find((session) => isArchitect(session));
      }
      if (/调度|scheduler/.test(value)) {
        return null;
      }
      const engineerMatch = value.match(/工程师\s*(\d+)/);
      if (engineerMatch) {
        const index = Number(engineerMatch[1]) + 1;
        return find(
          (session) =>
            Number(session.nodeConfig?.engineerIndex) === index
        );
      }
    }
    if (fallbackRole === 'architect') {
      return find((session) => isArchitect(session));
    }
    return (
      find(
        (session) =>
          isEngineer(session) &&
          !runner.activeRunForSession?.(session.id)
      ) ||
      find((session) => isEngineer(session)) ||
      find((session) => isArchitect(session))
    );
  }

  function assigneeView(session, reason = '') {
    const actor = actorFor(session);
    return {
      sessionId: actor.sessionId,
      title: actor.title,
      agentId: actor.agentId,
      role: actor.role,
      roleName: roleName(actor.role),
      reason: text(reason, 2000),
    };
  }

  function ticketBlock(ticket) {
    return [
      `工单：${ticket.key} ${ticket.title}`,
      `状态：${ticket.status} · 进度 ${ticket.progress || 0}%`,
      `目标：${ticket.description || '（未填写）'}`,
      `验收标准：${ticket.acceptance || '（未填写）'}`,
      `优先级：${ticket.priority || 'normal'}`,
      ticket.plan ? `调度计划：${ticket.plan}` : '',
      ticket.assignee
        ? `当前负责人：${ticket.assignee.title}（${ticket.assignee.roleName}）`
        : '',
      Array.isArray(ticket.subtasks) && ticket.subtasks.length
        ? [
            '子任务：',
            ...ticket.subtasks.map(
              (subtask, index) =>
                `${index + 1}. ${subtask.title} → ${
                  subtask.assignee?.title || '未分配'
                } · ${subtask.status} · ${subtask.progress || 0}%`
            ),
          ].join('\n')
        : '',
    ]
      .filter(Boolean)
      .join('\n');
  }

  function buildSchedulerPrompt(ticket) {
    return [
      '你收到一张新工单。请先分析目标和验收标准，然后决定由谁执行。',
      ticketBlock(ticket),
      '',
      '规则：',
      '- 如果工单包含架构设计、跨模块改动、多个步骤或多个子任务，派给架构师。',
      '- 如果工单是单点、小范围、可直接完成的任务，派给空闲工程师。',
      '- 必须调用 ticket_dispatch，填写 assigneeId（或 assignee）和 reason、plan。',
      '- reason 说明为什么选这个人；plan 说明准备怎么做。',
      '- 不要自己实现代码；分析完成并派发后结束本轮。',
    ].join('\n');
  }

  function buildArchitectPrompt(ticket) {
    return [
      '你是架构师，负责分析并拆分这张工单。',
      ticketBlock(ticket),
      '',
      '规则：',
      '- 先阅读项目和相关代码，确认技术边界。',
      '- 如果任务需要多个步骤或多个执行者，调用 ticket_split，把工单拆成可独立验收的子任务。',
      '- 每个子任务必须填写 title、description、acceptance、assigneeId（或 assignee）、reason、plan。',
      '- 子任务分配给具体工程师；reason 说明为什么分配给他/她。',
      '- 如果你认为不需要拆分，调用 ticket_complete 并说明处理结果，或调用 ticket_comment 说明。',
      '- 你不直接修改产品代码。',
    ].join('\n');
  }

  function buildEngineerPrompt(ticket, subtask) {
    const target = subtask || ticket;
    return [
      `你是执行工程师，负责工单 ${ticket.key}。`,
      ticketBlock(ticket),
      subtask
        ? [
            '',
            `当前子任务：${subtask.title}`,
            `子任务目标：${subtask.description || '（未填写）'}`,
            `子任务验收：${subtask.acceptance || '（未填写）'}`,
            `分配原因：${subtask.reason || '（未填写）'}`,
          ].join('\n')
        : '',
      '',
      '规则：',
      '- 阅读项目和相关代码后直接完成这项工作。',
      '- 工作中用 ticket_progress 更新进度，并写清楚做了什么。',
      subtask
        ? '- 完成后调用 ticket_complete_subtask，填写 result。'
        : '- 完成后调用 ticket_complete，填写 result。',
      '- 如果需要用户确认，调用 question。',
      `- 当前对象 ID：${target.id}`,
    ].join('\n');
  }

  function buildReviewPrompt(ticket) {
    return [
      '所有执行工作已完成，请对这张工单做最终检查。',
      ticketBlock(ticket),
      '',
      '检查要求：',
      '- 对照验收标准检查每个子任务的结果。',
      '- 如果某个子任务不合格，调用 ticket_assign_subtask 重新分配，并说明原因。',
      '- 如果全部完成，调用 ticket_complete，写清楚验证了什么和最终结果。',
      '- 你可以使用 shell、Git 和测试命令验证，但不要直接修改产品代码。',
    ].join('\n');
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
    const runId = crypto.randomUUID();
    watcher.current = { ...meta, runId };
    try {
      runner.startRun({
        sessionId: session.id,
        text: prompt,
        runId,
        skillsText: '',
        agentConfig,
        reasoningEffort:
          sessionStore.loadSettings().reasoningEffort || 'high',
      });
      return { ok: true, runId };
    } catch (error) {
      watcher.current = null;
      return { ok: false, error: error.message || String(error) };
    }
  }

  function ticketWithManager(ticket) {
    const manager = getManagerForTicket(ticket);
    return { ticket, manager };
  }

  function updateTicketStatus(ticket, status) {
    ticket.status = status;
    ticket.updatedAt = Date.now();
  }

  function startScheduler(ticketId) {
    const ticket = get(ticketId);
    if (!ticket) return { ok: false, error: 'ticket not found' };
    const manager = getManagerForTicket(ticket);
    if (!manager) return { ok: false, error: 'manager not found' };
    const scheduler = schedulerSession(manager);
    if (!scheduler) return { ok: false, error: 'scheduler session unavailable' };
    if (runner.activeRunForSession?.(scheduler.id)) {
      return { ok: false, busy: true };
    }
    const updated = updateTicket(ticket.id, (current) => {
      if (!current.assignee) updateTicketStatus(current, 'analyzing');
      pushFlow(current, 'scheduling', actorFor(scheduler), '调度器开始分析工单', {
        note: current.description || '',
      });
    });
    const started = startSessionRun(scheduler, buildSchedulerPrompt(updated), {
      ticketId: ticket.id,
      kind: 'scheduler',
    });
    if (!started.ok) {
      updateTicket(ticket.id, (current) => {
        if (!current.assignee && current.status === 'analyzing') {
          updateTicketStatus(current, 'blocked');
          pushFlow(
            current,
            'blocked',
            actorFor(scheduler),
            '调度器启动失败',
            { note: started.error || 'unknown error' }
          );
        }
      });
    }
    return started;
  }

  function startSubtask(ticket, subtask) {
    const assignee = sessionStore.getSession(subtask.assignee?.sessionId || '');
    if (!assignee) {
      updateTicket(ticket.id, (current) => {
        const item = current.subtasks.find((entry) => entry.id === subtask.id);
        if (item) item.status = 'blocked';
        pushFlow(
          current,
          'blocked',
          { sessionId: '', title: '系统', role: 'system', agentId: '' },
          `子任务无法开始：${subtask.title}`,
          { note: '没有找到执行会话' }
        );
      });
      return { ok: false, error: 'assignee session not found' };
    }
    if (runner.activeRunForSession?.(assignee.id)) {
      return { ok: false, busy: true };
    }
    const current = get(ticket.id);
    const item = current?.subtasks.find((entry) => entry.id === subtask.id);
    if (!item || item.status === 'done' || item.status === 'cancelled') {
      return { ok: false, error: 'subtask is not open' };
    }
    const updated = updateTicket(ticket.id, (entry) => {
      const target = entry.subtasks.find((sub) => sub.id === subtask.id);
      if (!target) return;
      target.status = 'in_progress';
      target.startedAt = target.startedAt || Date.now();
      target.updatedAt = Date.now();
      pushSubtaskStep(entry, target, '开始执行', {
        actor: actorFor(assignee),
        note: target.plan || '',
      });
      updateTicketStatus(entry, 'in_progress');
      pushFlow(entry, 'executing', actorFor(assignee), `开始子任务：${target.title}`, {
        note: target.reason || '',
      });
    });
    const target = updated?.subtasks.find((sub) => sub.id === subtask.id);
    const started = startSessionRun(
      assignee,
      buildEngineerPrompt(updated, target),
      { ticketId: updated.id, kind: 'subtask', subtaskId: target.id }
    );
    if (!started.ok && !started.busy) {
      updateTicket(ticket.id, (entry) => {
        const targetSub = entry.subtasks.find((sub) => sub.id === subtask.id);
        if (targetSub) targetSub.status = 'assigned';
        pushSubtaskStep(entry, targetSub || {}, '启动失败', {
          actor: actorFor(assignee),
          note: started.error || 'unknown error',
        });
      });
    }
    return started;
  }

  function startAssignedTicket(ticket) {
    const assignee = sessionStore.getSession(ticket.assignee?.sessionId || '');
    if (!assignee) return { ok: false, error: 'assignee session not found' };
    if (runner.activeRunForSession?.(assignee.id)) {
      return { ok: false, busy: true };
    }
    const updated = updateTicket(ticket.id, (entry) => {
      updateTicketStatus(entry, 'in_progress');
      pushFlow(entry, 'executing', actorFor(assignee), '负责人开始处理工单', {
        note: entry.plan || '',
      });
    });
    const prompt = isArchitect(assignee)
      ? buildArchitectPrompt(updated)
      : buildEngineerPrompt(updated, null);
    const started = startSessionRun(assignee, prompt, {
      ticketId: ticket.id,
      kind: isArchitect(assignee) ? 'architect' : 'direct',
    });
    if (!started.ok && !started.busy) {
      updateTicket(ticket.id, (entry) => {
        updateTicketStatus(entry, 'blocked');
        pushFlow(
          entry,
          'blocked',
          actorFor(assignee),
          '负责人启动失败',
          { note: started.error || 'unknown error' }
        );
      });
    }
    return started;
  }

  function startReview(ticket) {
    const manager = getManagerForTicket(ticket);
    if (!manager) return { ok: false, error: 'manager not found' };
    const sessions = sessionStore
      .listWorkNodesMeta(manager.id)
      .filter(
        (session) =>
          !session.archivedAt && session.nodeConfig?.engineer === true
      );
    const architect = sessions.find((session) => isArchitect(session));
    if (!architect) return { ok: false, error: 'architect not found' };
    if (runner.activeRunForSession?.(architect.id)) {
      return { ok: false, busy: true };
    }
    const updated = updateTicket(ticket.id, (entry) => {
      updateTicketStatus(entry, 'review');
      pushFlow(entry, 'review', actorFor(architect), '进入最终检查', {
        note: '所有子任务已完成',
      });
    });
    return startSessionRun(architect, buildReviewPrompt(updated), {
      ticketId: ticket.id,
      kind: 'review',
    });
  }

  function handleRunDone(meta, sessionId, event) {
    const ticket = get(meta.ticketId);
    if (!ticket) return;
    const session = sessionStore.getSession(sessionId);
    const actor = actorFor(session);
    const finalText = clip(event?.payload?.text || '', 4000);
    if (meta.kind === 'scheduler') {
      updateTicket(ticket.id, (entry) => {
        pushFlow(entry, 'scheduling', actor, '调度器分析结束', {
          note: finalText,
        });
        if (
          !entry.assignee &&
          entry.status === 'analyzing' &&
          (!entry.subtasks || entry.subtasks.length === 0)
        ) {
          updateTicketStatus(entry, 'blocked');
          pushFlow(entry, 'blocked', actor, '工单未被派发', {
            note: '调度器结束本轮但没有调用 ticket_dispatch。',
          });
        }
      });
      return;
    }
    if (meta.kind === 'architect') {
      updateTicket(ticket.id, (entry) => {
        if (
          entry.status !== 'done' &&
          entry.status !== 'cancelled' &&
          (!entry.subtasks || entry.subtasks.length === 0)
        ) {
          updateTicketStatus(entry, 'planning');
        }
        pushFlow(entry, 'planning', actor, '架构师分析结束', {
          note: finalText,
        });
      });
      return;
    }
    if (meta.kind === 'review') {
      updateTicket(ticket.id, (entry) => {
        if (entry.status !== 'done' && entry.status !== 'cancelled') {
          updateTicketStatus(entry, 'blocked');
          pushFlow(entry, 'blocked', actor, '检查未完成', {
            note: finalText || '架构师结束本轮但没有完成工单。',
          });
          return;
        }
        pushFlow(entry, 'review', actor, '架构师检查结束', {
          note: finalText,
        });
      });
      return;
    }
    if (meta.kind === 'subtask') {
      updateTicket(ticket.id, (entry) => {
        const subtask = entry.subtasks.find(
          (item) => item.id === meta.subtaskId
        );
        if (!subtask) return;
        if (subtask.status !== 'done') {
          subtask.status = 'review';
          subtask.progress = 100;
          subtask.result = finalText || subtask.result || '';
          subtask.updatedAt = Date.now();
          pushSubtaskStep(entry, subtask, '执行结束，等待架构师确认', {
            actor,
            result: finalText,
          });
          pushFlow(entry, 'executing', actor, `子任务完成：${subtask.title}`, {
            result: finalText,
          });
        }
      });
      const fresh = get(ticket.id);
      maybeStartReview(fresh);
      return;
    }
    if (meta.kind === 'direct') {
      updateTicket(ticket.id, (entry) => {
        if (entry.status !== 'done' && entry.status !== 'cancelled') {
          updateTicketStatus(entry, 'review');
          entry.result = entry.result || finalText;
          pushFlow(entry, 'review', actor, '执行结束，等待检查', {
            result: finalText,
          });
        }
      });
      const fresh = get(ticket.id);
      if (fresh?.status === 'review') startReview(fresh);
    }
  }

  function handleRunError(meta, sessionId, event) {
    const ticket = get(meta.ticketId);
    if (!ticket) return;
    const session = sessionStore.getSession(sessionId);
    const actor = actorFor(session);
    const message = clip(event?.payload?.error || 'request failed', 2000);
    updateTicket(ticket.id, (entry) => {
      if (meta.kind === 'subtask') {
        const subtask = entry.subtasks.find(
          (item) => item.id === meta.subtaskId
        );
        if (subtask) {
          subtask.status = 'blocked';
          subtask.updatedAt = Date.now();
          pushSubtaskStep(entry, subtask, '执行失败', {
            actor,
            note: message,
          });
        }
      } else {
        updateTicketStatus(entry, 'blocked');
      }
      pushFlow(entry, 'blocked', actor, '执行出错', { note: message });
    });
  }

  function maybeStartReview(ticket) {
    if (!ticket || ticket.status === 'done' || ticket.status === 'cancelled') {
      return;
    }
    const subtasks = Array.isArray(ticket.subtasks) ? ticket.subtasks : [];
    if (subtasks.length === 0) return;
    if (!subtasks.every((subtask) => SUBTASK_DONE.has(subtask.status))) {
      return;
    }
    if (ticket.status === 'review') return;
    startReview(ticket);
  }

  function createTicket(managerId, actorSessionId, input = {}) {
    const manager = getManager(managerId);
    if (!manager) throw new Error('manager not found');
    const actor = sessionStore.getSession(actorSessionId);
    if (!actor || actor.id !== manager.id) {
      throw new Error('only the project manager can submit a ticket');
    }
    const title = text(input.title || input.goal, 300);
    if (!title) throw new Error('ticket title is required');
    const description = text(input.description || input.goal, 12000);
    const acceptance = text(input.acceptance, 6000);
    const state = readState();
    state.seq = Math.max(0, Number(state.seq) || 0) + 1;
    const ticket = {
      id: id('ticket'),
      key: `T-${String(state.seq).padStart(3, '0')}`,
      seq: state.seq,
      managerId: manager.id,
      projectId: manager.projectId,
      title,
      description,
      acceptance,
      priority: ['low', 'normal', 'high', 'urgent'].includes(input.priority)
        ? input.priority
        : 'normal',
      status: 'submitted',
      progress: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      createdBy: actorFor(actor),
      assignee: null,
      plan: '',
      result: '',
      flow: [],
      subtasks: [],
    };
    pushFlow(ticket, 'submitted', actorFor(actor), '提交工单', {
      note: description,
    });
    state.tickets.push(ticket);
    writeState(state);
    notifyTicket(ticket);
    startScheduler(ticket.id);
    return get(ticket.id);
  }

  function dispatch(ticketId, actorSessionId, input = {}) {
    const ticket = get(ticketId);
    if (!ticket) throw new Error('ticket not found');
    const actor = sessionStore.getSession(actorSessionId);
    if (!actor || !isScheduler(actor)) {
      throw new Error('only the scheduler can dispatch tickets');
    }
    if (ticket.status === 'done' || ticket.status === 'cancelled') {
      throw new Error('ticket is already closed');
    }
    const manager = getManagerForTicket(ticket);
    if (!manager) throw new Error('manager not found');
    return (async () => {
      const sessions = await teamSessions(manager);
      const assignee = resolveAssignee(
        sessions,
        input.assigneeId || input.assignee,
        input.size === 'large' ? 'architect' : 'engineer'
      );
      if (!assignee) throw new Error('assignee not found');
      const reason = text(input.reason, 3000);
      if (!reason) throw new Error('reason is required');
      const plan = text(input.plan, 6000);
      const updated = updateTicket(ticket.id, (entry) => {
        entry.assignee = assigneeView(assignee, reason);
        entry.plan = plan;
        updateTicketStatus(entry, 'dispatched');
        pushFlow(entry, 'dispatched', actorFor(actor), '调度器派发工单', {
          note: reason,
          result: plan,
        });
      });
      const started = startAssignedTicket(updated);
      return { ticket: get(ticket.id), started };
    })();
  }

  function normalizeSubtasks(raw) {
    if (!Array.isArray(raw)) return [];
    return raw
      .map((item) => {
        if (!item || typeof item !== 'object') return null;
        const title = text(item.title, 300);
        if (!title) return null;
        return {
          title,
          description: text(item.description, 8000),
          acceptance: text(item.acceptance, 5000),
          assigneeId: text(item.assigneeId || item.assignee, 200),
          reason: text(item.reason, 3000),
          plan: text(item.plan, 4000),
        };
      })
      .filter(Boolean);
  }

  function split(ticketId, actorSessionId, input = {}) {
    const ticket = get(ticketId);
    if (!ticket) throw new Error('ticket not found');
    const actor = sessionStore.getSession(actorSessionId);
    if (!actor || (!isArchitect(actor) && !isScheduler(actor))) {
      throw new Error('only the architect or scheduler can split a ticket');
    }
    const manager = getManagerForTicket(ticket);
    if (!manager) throw new Error('manager not found');
    const items = normalizeSubtasks(input.subtasks);
    if (items.length === 0) throw new Error('at least one subtask is required');
    return (async () => {
      const sessions = await teamSessions(manager);
      const created = [];
      const updated = updateTicket(ticket.id, (entry) => {
        if (!entry.assignee && actorIsArchitect(actor)) {
          entry.assignee = assigneeView(actor);
        }
        updateTicketStatus(entry, 'planning');
        pushFlow(entry, 'planning', actorFor(actor), '架构师拆分工单', {
          note: text(input.reason, 3000),
          result: `${items.length} 个子任务`,
        });
        for (const item of items) {
          const assignee = resolveAssignee(
            sessions,
            item.assigneeId,
            'engineer'
          );
          if (!assignee) continue;
          const subtask = {
            id: id('subtask'),
            title: item.title,
            description: item.description,
            acceptance: item.acceptance,
            reason: item.reason || '按架构拆分分配给对应工程师',
            plan: item.plan,
            status: 'assigned',
            progress: 0,
            result: '',
            assignee: assigneeView(assignee, item.reason),
            createdAt: Date.now(),
            updatedAt: Date.now(),
            startedAt: null,
            doneAt: null,
            steps: [
              {
                id: id('substep'),
                at: Date.now(),
                action: '创建子任务并分配',
                actor: actorFor(actor),
                note: item.reason,
                result: item.plan,
              },
            ],
          };
          entry.subtasks.push(subtask);
          created.push(subtask);
          pushFlow(
            entry,
            'planning',
            actorFor(actor),
            `分配子任务：${subtask.title}`,
            {
              note: `负责人：${assignee.title} · ${subtask.reason}`,
              result: subtask.plan,
            }
          );
        }
      });
      for (const subtask of created) {
        startSubtask(updated, subtask);
      }
      return { ticket: get(ticket.id), subtasks: created };
    })();
  }

  function assignSubtask(ticketId, actorSessionId, input = {}) {
    const ticket = get(ticketId);
    if (!ticket) throw new Error('ticket not found');
    const actor = sessionStore.getSession(actorSessionId);
    if (!actor || (!isArchitect(actor) && !isScheduler(actor))) {
      throw new Error('only the architect or scheduler can assign subtasks');
    }
    const subtaskId = text(input.subtaskId, 200);
    const manager = getManagerForTicket(ticket);
    if (!manager) throw new Error('manager not found');
    return (async () => {
      const sessions = await teamSessions(manager);
      const assignee = resolveAssignee(
        sessions,
        input.assigneeId || input.assignee,
        'engineer'
      );
      if (!assignee) throw new Error('assignee not found');
      const updated = updateTicket(ticket.id, (entry) => {
        const subtask = entry.subtasks.find((item) => item.id === subtaskId);
        if (!subtask) throw new Error('subtask not found');
        subtask.assignee = assigneeView(
          assignee,
          text(input.reason, 2000)
        );
        subtask.status = 'assigned';
        subtask.progress = 0;
        subtask.result = '';
        subtask.updatedAt = Date.now();
        pushSubtaskStep(entry, subtask, '重新分配', {
          actor: actorFor(actor),
          note: text(input.reason, 2000),
        });
        pushFlow(entry, 'executing', actorFor(actor), `重新分配：${subtask.title}`, {
          note: `负责人：${assignee.title} · ${text(input.reason, 2000)}`,
        });
      });
      const subtask = updated.subtasks.find((item) => item.id === subtaskId);
      if (subtask) startSubtask(updated, subtask);
      return get(ticket.id);
    })();
  }

  function progress(ticketId, actorSessionId, input = {}) {
    const ticket = get(ticketId);
    if (!ticket) throw new Error('ticket not found');
    const actor = sessionStore.getSession(actorSessionId);
    if (!actor) throw new Error('actor session not found');
    const subtaskId = text(input.subtaskId, 200);
    const percent = Math.max(0, Math.min(100, Math.round(Number(input.percent) || 0)));
    const note = text(input.note || input.progress, 3000);
    const updated = updateTicket(ticket.id, (entry) => {
      if (subtaskId) {
        const subtask = entry.subtasks.find((item) => item.id === subtaskId);
        if (!subtask) throw new Error('subtask not found');
        subtask.progress = percent;
        subtask.updatedAt = Date.now();
        pushSubtaskStep(entry, subtask, '更新进度', {
          actor: actorFor(actor),
          note,
        });
      } else {
        entry.progress = percent;
      }
      pushFlow(entry, subtaskId ? 'executing' : 'scheduling', actorFor(actor), '更新进度', {
        note: subtaskId
          ? `${entry.subtasks.find((item) => item.id === subtaskId)?.title || ''} · ${percent}% · ${note}`
          : `${percent}% · ${note}`,
      });
    });
    return updated;
  }

  function completeSubtask(ticketId, actorSessionId, input = {}) {
    const ticket = get(ticketId);
    if (!ticket) throw new Error('ticket not found');
    const actor = sessionStore.getSession(actorSessionId);
    if (!actor) throw new Error('actor session not found');
    const subtaskId = text(input.subtaskId, 200);
    const result = text(input.result, 6000);
    const updated = updateTicket(ticket.id, (entry) => {
      const subtask = entry.subtasks.find((item) => item.id === subtaskId);
      if (!subtask) throw new Error('subtask not found');
      subtask.status = 'done';
      subtask.progress = 100;
      subtask.result = result || subtask.result || '已完成';
      subtask.doneAt = Date.now();
      subtask.updatedAt = Date.now();
      pushSubtaskStep(entry, subtask, '完成任务', {
        actor: actorFor(actor),
        result: subtask.result,
      });
      pushFlow(entry, 'executing', actorFor(actor), `完成子任务：${subtask.title}`, {
        result: subtask.result,
      });
      const allDone = entry.subtasks.every(
        (item) => item.status === 'done' || item.status === 'review'
      );
      if (allDone) updateTicketStatus(entry, 'review');
      else updateTicketStatus(entry, 'in_progress');
    });
    if (updated?.status === 'review') {
      const fresh = get(updated.id);
      startReview(fresh);
    }
    return get(ticket.id);
  }

  function complete(ticketId, actorSessionId, input = {}) {
    const ticket = get(ticketId);
    if (!ticket) throw new Error('ticket not found');
    const actor = sessionStore.getSession(actorSessionId);
    if (!actor) throw new Error('actor session not found');
    const result = text(input.result, 12000);
    const updated = updateTicket(ticket.id, (entry) => {
      updateTicketStatus(entry, 'done');
      entry.progress = 100;
      entry.result = result || entry.result || '已完成';
      pushFlow(entry, 'done', actorFor(actor), '完成工单', {
        result: entry.result,
      });
    });
    return updated;
  }

  function comment(ticketId, actorSessionId, input = {}) {
    const ticket = get(ticketId);
    if (!ticket) throw new Error('ticket not found');
    const actor = sessionStore.getSession(actorSessionId);
    if (!actor) throw new Error('actor session not found');
    const note = text(input.text || input.note, 6000);
    if (!note) throw new Error('comment text is required');
    const updated = updateTicket(ticket.id, (entry) => {
      pushFlow(entry, 'executing', actorFor(actor), '补充说明', { note });
    });
    return updated;
  }

  function retry(ticketId, actorSessionId = '', input = {}) {
    const ticket = get(ticketId);
    if (!ticket) throw new Error('ticket not found');
    const actor = sessionStore.getSession(actorSessionId);
    if (ticket.status === 'done' || ticket.status === 'cancelled') {
      throw new Error('ticket is already closed');
    }
    const updated = updateTicket(ticket.id, (entry) => {
      if (entry.assignee) updateTicketStatus(entry, 'dispatched');
      else updateTicketStatus(entry, 'submitted');
      pushFlow(
        entry,
        entry.assignee ? 'dispatched' : 'submitted',
        actorFor(actor),
        '重新开始',
        { note: text(input.note, 1000) }
      );
    });
    if (updated.assignee) startAssignedTicket(updated);
    else startScheduler(updated.id);
    return get(ticket.id);
  }

  function tick() {
    const state = readState();
    let changed = false;
    for (const ticket of state.tickets) {
      if (!ACTIVE_STATUSES.has(ticket.status)) continue;
      if (
        ticket.status === 'submitted' &&
        !ticket.assignee &&
        (!ticket.subtasks || ticket.subtasks.length === 0)
      ) {
        const result = startScheduler(ticket.id);
        if (result?.ok) changed = true;
        continue;
      }
      if (ticket.subtasks?.length) {
        for (const subtask of ticket.subtasks) {
          if (subtask.status !== 'assigned') continue;
          const assignee = sessionStore.getSession(subtask.assignee?.sessionId);
          if (assignee && !runner.activeRunForSession?.(assignee.id)) {
            startSubtask(ticket, subtask);
            changed = true;
          }
        }
      } else if (ticket.assignee && ticket.status === 'dispatched') {
        const assignee = sessionStore.getSession(ticket.assignee.sessionId);
        if (assignee && !runner.activeRunForSession?.(assignee.id)) {
          startAssignedTicket(ticket);
          changed = true;
        }
      }
      if (ticket.status === 'review') {
        const manager = getManagerForTicket(ticket);
        if (!manager) continue;
        const architect = sessionStore
          .listWorkNodesMeta(manager.id)
          .find((session) => isArchitect(session));
        if (architect && !runner.activeRunForSession?.(architect.id)) {
          startReview(ticket);
          changed = true;
        }
      }
      if (changed) notifyTicket(ticket);
      changed = false;
    }
  }

  function start() {
    if (timer) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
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

  return {
    list,
    get,
    createTicket,
    dispatch,
    split,
    assignSubtask,
    progress,
    completeSubtask,
    complete,
    comment,
    retry,
    ensureScheduler: (managerId) => {
      const manager = getManager(managerId);
      if (!manager) return null;
      return schedulerSession(manager);
    },
    teamSessions,
    startScheduler,
    start,
    stop,
  };
}

module.exports = { createTicketService };
