'use strict';

const store = require('../store');
const agentTools = require('./agent');

let ticketService = null;

function configure(next = {}) {
  ticketService = next.ticketService || ticketService;
}

function service() {
  if (!ticketService) throw new Error('ticket service is not configured');
  return ticketService;
}

function error(message) {
  return `tool error: ${message}`;
}

function text(value, limit = 4000) {
  return String(value ?? '').trim().slice(0, limit);
}

function sessionFor(context) {
  return context?.sessionId ? store.getSession(context.sessionId) : null;
}

function managerIdFor(context) {
  const session = sessionFor(context);
  if (!session) return '';
  if (session.nodeRole === 'manager') return session.id;
  return String(session.managerId || '').trim();
}

function boundTicketId(context, explicit = '') {
  const wanted = text(explicit, 200);
  if (wanted) return wanted;
  const session = sessionFor(context);
  const configured = text(session?.nodeConfig?.ticketId, 200);
  if (configured) return configured;
  if (!session || session.nodeRole !== 'manager') return '';
  try {
    const tickets = service().list(session.id);
    const active = tickets.find((ticket) =>
      ['analyzing', 'in_progress', 'review', 'blocked'].includes(ticket.status)
    );
    const draft = tickets.find((ticket) => ticket.status === 'draft');
    return (active || draft || tickets[0])?.id || '';
  } catch {
    return '';
  }
}

function ticketSummary(ticket) {
  return {
    id: ticket.id,
    key: ticket.key,
    title: ticket.title,
    status: ticket.status,
    progress: ticket.progress,
    statusHeadline: ticket.statusHeadline || null,
    statusDetail: ticket.statusDetail || null,
    statusNext: ticket.statusNext || null,
    statusNeeds: ticket.statusNeeds || null,
    statusAt: ticket.statusAt || null,
    priority: ticket.priority,
    architect: ticket.architect?.title || null,
    taskCount: Array.isArray(ticket.tasks) ? ticket.tasks.length : 0,
    doneTasks: Array.isArray(ticket.tasks)
      ? ticket.tasks.filter((task) => task.status === 'done').length
      : 0,
    updatedAt: ticket.updatedAt,
  };
}

function ticketDetail(ticket) {
  return {
    id: ticket.id,
    key: ticket.key,
    title: ticket.title,
    description: ticket.description,
    acceptance: ticket.acceptance,
    priority: ticket.priority,
    status: ticket.status,
    progress: ticket.progress,
    statusHeadline: ticket.statusHeadline || null,
    statusDetail: ticket.statusDetail || null,
    statusNext: ticket.statusNext || null,
    statusNeeds: ticket.statusNeeds || null,
    statusAt: ticket.statusAt || null,
    architect: ticket.architect || null,
    result: ticket.result,
    flow: Array.isArray(ticket.flow) ? ticket.flow.slice(-40) : [],
    reports: Array.isArray(ticket.reports)
      ? ticket.reports
          .filter((report) => report.category !== 'process')
          .slice(-10)
      : [],
    tasks: (ticket.tasks || []).map((task) => ({
      id: task.id,
      title: task.title,
      prompt: task.prompt,
      acceptance: task.acceptance,
      status: task.status,
      agentId: task.agentId,
      agentName: task.agentName,
      reason: task.reason,
      result: task.result,
      sessionId: task.sessionId,
      directories: Array.isArray(task.directories) ? task.directories : [],
      branches: Array.isArray(task.branches) ? task.branches : [],
      runs: (task.runs || []).slice(-5).map((run) => ({
        agentId: run.agentId,
        agentName: run.agentName,
        status: run.status,
        at: run.at,
        endedAt: run.endedAt,
      })),
      steps: (task.steps || []).slice(-8),
    })),
  };
}

function result(value) {
  return JSON.stringify(value, null, 2);
}

async function ticketSubmit(args = {}, context = null) {
  const session = sessionFor(context);
  if (!session || session.nodeRole !== 'manager') {
    return error('only the project manager can submit a ticket');
  }
  try {
    const ticket = await service().submitForManager(session.id, {
      title: args.title || args.goal || '',
      description: args.description || args.goal || '',
      acceptance: args.acceptance || '',
      priority: args.priority || 'normal',
    });
    return result({
      ok: true,
      ...ticketSummary(ticket),
      message: `工单 ${ticket.key} 已转正，架构师会话已创建并开始工作。`,
    });
  } catch (submitError) {
    return error(submitError.message);
  }
}

function ticketList(args = {}, context = null) {
  const managerId = managerIdFor(context);
  if (!managerId) return error('manager not found for this session');
  try {
    const tickets = service().list(managerId);
    return result({ ok: true, tickets: tickets.map(ticketSummary) });
  } catch (listError) {
    return error(listError.message);
  }
}

function ticketGet(args = {}, context = null) {
  const ticketId = boundTicketId(context, args.ticketId || args.id);
  if (!ticketId) return error('ticketId is required');
  try {
    const ticket = service().get(ticketId);
    if (!ticket) return error(`ticket not found: ${ticketId}`);
    const managerId = managerIdFor(context);
    if (managerId && ticket.managerId !== managerId) {
      return error('ticket belongs to another manager');
    }
    const detail = ticketDetail(ticket);
    const session = sessionFor(context);
    if (session?.nodeConfig?.ticketTask === true) {
      const taskId = text(session.nodeConfig.taskId, 200);
      detail.tasks = detail.tasks.filter((task) => task.id === taskId);
    }
    return result({ ok: true, ticket: detail });
  } catch (getError) {
    return error(getError.message);
  }
}

function ticketReport(args = {}, context = null) {
  const ticketId = boundTicketId(context, args.ticketId || args.id);
  if (!ticketId) return error('ticketId is required');
  try {
    const ticket = service().report(ticketId, context?.sessionId || '', {
      category: args.category,
      title: args.title,
      excerpt: args.excerpt,
      summary: args.summary,
      note: args.note,
    });
    return result({ ok: true, ...ticketSummary(ticket) });
  } catch (reportError) {
    return error(reportError.message);
  }
}

function ticketProgress(args = {}, context = null) {
  const ticketId = boundTicketId(context, args.ticketId || args.id);
  if (!ticketId) return error('ticketId is required');
  try {
    const ticket = service().progress(ticketId, context?.sessionId || '', {
      headline: args.headline || args.title,
      summary: args.summary || args.detail,
      next: args.next,
      needs: args.needs,
      note: args.note,
      status: args.status,
    });
    return result({ ok: true, ...ticketSummary(ticket) });
  } catch (progressError) {
    return error(progressError.message);
  }
}

async function ticketQuestion(args = {}, context = null) {
  const session = sessionFor(context);
  const ticketId = boundTicketId(context, args.ticketId || args.id);
  if (!ticketId) return error('ticketId is required');
  if (!session) return error('session not found');
  try {
    service().question(ticketId, session.id, {
      questions: args.questions,
      title: args.title,
      mode: args.mode,
      timeoutSeconds: args.timeout_seconds ?? args.timeoutSeconds,
    });
  } catch (questionError) {
    return error(questionError.message);
  }
  let answer = '';
  try {
    answer = await agentTools.questionTool(args, context);
  } catch (questionError) {
    try {
      service().answer(ticketId, session.id, {
        answer: `询问未完成：${questionError.message}`,
        cancelled: true,
      });
    } catch {
      /* ignore secondary failure */
    }
    return error(questionError.message);
  }
  try {
    service().answer(ticketId, session.id, {
      answer: typeof answer === 'string' ? answer : JSON.stringify(answer),
      cancelled: String(answer).startsWith('tool error'),
    });
  } catch (answerError) {
    console.error('record ticket answer failed', answerError);
  }
  return answer;
}

function ticketComment(args = {}, context = null) {
  const ticketId = boundTicketId(context, args.ticketId || args.id);
  if (!ticketId) return error('ticketId is required');
  try {
    const ticket = service().comment(ticketId, context?.sessionId || '', {
      text: args.text || args.note,
    });
    return result({ ok: true, ...ticketSummary(ticket) });
  } catch (commentError) {
    return error(commentError.message);
  }
}

function ticketTaskCreate(args = {}, context = null) {
  const ticketId = boundTicketId(context, args.ticketId || args.id);
  if (!ticketId) return error('ticketId is required');
  try {
    const task = service().createTask(
      ticketId,
      context?.sessionId || '',
      args
    );
    return result({
      ok: true,
      task: {
        id: task.id,
        title: task.title,
        agentId: task.agentId,
        agentName: task.agentName,
        model: task.model,
        reasoningEffort: task.reasoningEffort,
        status: task.status,
        sessionId: task.sessionId,
      },
    });
  } catch (createError) {
    return error(createError.message);
  }
}

function ticketTaskUpdate(args = {}, context = null) {
  const ticketId = boundTicketId(context, args.ticketId || args.id);
  const taskId = text(args.taskId || args.task, 200);
  if (!ticketId) return error('ticketId is required');
  if (!taskId) return error('taskId is required');
  try {
    const ticket = service().updateTask(ticketId, context?.sessionId || '', {
      ...args,
      taskId,
    });
    const task = (ticket.tasks || []).find((item) => item.id === taskId);
    return result({
      ok: true,
      task: {
        id: task?.id,
        title: task?.title,
        prompt: task?.prompt,
        agentId: task?.agentId,
        agentName: task?.agentName,
        model: task?.model,
        reasoningEffort: task?.reasoningEffort,
        status: task?.status,
      },
    });
  } catch (updateError) {
    return error(updateError.message);
  }
}

async function ticketTaskRun(args = {}, context = null) {
  const ticketId = boundTicketId(context, args.ticketId || args.id);
  const taskId = text(args.taskId || args.task, 200);
  if (!ticketId) return error('ticketId is required');
  if (!taskId) return error('taskId is required');
  try {
    const out = await service().runTask(ticketId, context?.sessionId || '', {
      ...args,
      taskId,
    });
    return result({ ok: true, ...out });
  } catch (runError) {
    return error(runError.message);
  }
}

function ticketTaskComplete(args = {}, context = null) {
  const ticketId = boundTicketId(context, args.ticketId || args.id);
  const taskId = text(args.taskId || args.task, 200);
  if (!ticketId) return error('ticketId is required');
  if (!taskId) return error('taskId is required');
  try {
    const ticket = service().completeTask(
      ticketId,
      context?.sessionId || '',
      { ...args, taskId }
    );
    return result({ ok: true, ...ticketSummary(ticket) });
  } catch (completeError) {
    return error(completeError.message);
  }
}

function ticketComplete(args = {}, context = null) {
  const ticketId = boundTicketId(context, args.ticketId || args.id);
  if (!ticketId) return error('ticketId is required');
  try {
    const ticket = service().complete(
      ticketId,
      context?.sessionId || '',
      args
    );
    return result({ ok: true, ...ticketSummary(ticket) });
  } catch (completeError) {
    return error(completeError.message);
  }
}

module.exports = {
  configure,
  ticketSubmit,
  ticketList,
  ticketGet,
  ticketReport,
  ticketProgress,
  ticketQuestion,
  ticketComment,
  ticketTaskCreate,
  ticketTaskUpdate,
  ticketTaskRun,
  ticketTaskComplete,
  ticketComplete,
};
