'use strict';

const store = require('../store');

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

function ticketSummary(ticket) {
  return {
    id: ticket.id,
    key: ticket.key,
    title: ticket.title,
    status: ticket.status,
    progress: ticket.progress,
    priority: ticket.priority,
    assignee: ticket.assignee?.title || null,
    subtaskCount: Array.isArray(ticket.subtasks) ? ticket.subtasks.length : 0,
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
    assignee: ticket.assignee,
    plan: ticket.plan,
    result: ticket.result,
    flow: ticket.flow,
    subtasks: (ticket.subtasks || []).map((subtask) => ({
      id: subtask.id,
      title: subtask.title,
      description: subtask.description,
      acceptance: subtask.acceptance,
      status: subtask.status,
      progress: subtask.progress,
      assignee: subtask.assignee,
      reason: subtask.reason,
      plan: subtask.plan,
      result: subtask.result,
      steps: subtask.steps,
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
    const ticket = service().createTicket(session.id, session.id, {
      title: args.title || args.goal || '',
      description: args.description || args.goal || '',
      acceptance: args.acceptance || '',
      priority: args.priority || 'normal',
    });
    return result({
      ok: true,
      ...ticketSummary(ticket),
      message: `工单 ${ticket.key} 已提交，调度器会分析并分派。`,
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
  const ticketId = text(args.ticketId || args.id);
  if (!ticketId) return error('ticketId is required');
  try {
    const ticket = service().get(ticketId);
    if (!ticket) return error(`ticket not found: ${ticketId}`);
    const managerId = managerIdFor(context);
    if (managerId && ticket.managerId !== managerId) {
      return error('ticket belongs to another manager');
    }
    return result({ ok: true, ticket: ticketDetail(ticket) });
  } catch (getError) {
    return error(getError.message);
  }
}

async function ticketDispatch(args = {}, context = null) {
  const ticketId = text(args.ticketId || args.id);
  if (!ticketId) return error('ticketId is required');
  try {
    const out = await service().dispatch(
      ticketId,
      context?.sessionId || '',
      args
    );
    return result({
      ok: true,
      ...ticketSummary(out.ticket),
      started: out.started,
    });
  } catch (dispatchError) {
    return error(dispatchError.message);
  }
}

async function ticketSplit(args = {}, context = null) {
  const ticketId = text(args.ticketId || args.id);
  if (!ticketId) return error('ticketId is required');
  try {
    const out = await service().split(
      ticketId,
      context?.sessionId || '',
      args
    );
    return result({
      ok: true,
      ...ticketSummary(out.ticket),
      subtasks: out.subtasks.map((subtask) => ({
        id: subtask.id,
        title: subtask.title,
        assignee: subtask.assignee?.title || null,
        reason: subtask.reason,
      })),
    });
  } catch (splitError) {
    return error(splitError.message);
  }
}

async function ticketAssignSubtask(args = {}, context = null) {
  const ticketId = text(args.ticketId || args.id);
  const subtaskId = text(args.subtaskId || args.subtask);
  if (!ticketId) return error('ticketId is required');
  if (!subtaskId) return error('subtaskId is required');
  try {
    const ticket = await service().assignSubtask(
      ticketId,
      context?.sessionId || '',
      { ...args, subtaskId }
    );
    return result({ ok: true, ...ticketSummary(ticket) });
  } catch (assignError) {
    return error(assignError.message);
  }
}

function ticketProgress(args = {}, context = null) {
  const ticketId = text(args.ticketId || args.id);
  if (!ticketId) return error('ticketId is required');
  try {
    const ticket = service().progress(ticketId, context?.sessionId || '', args);
    return result({ ok: true, ...ticketSummary(ticket) });
  } catch (progressError) {
    return error(progressError.message);
  }
}

function ticketCompleteSubtask(args = {}, context = null) {
  const ticketId = text(args.ticketId || args.id);
  const subtaskId = text(args.subtaskId || args.subtask);
  if (!ticketId) return error('ticketId is required');
  if (!subtaskId) return error('subtaskId is required');
  try {
    const ticket = service().completeSubtask(
      ticketId,
      context?.sessionId || '',
      { ...args, subtaskId }
    );
    return result({ ok: true, ...ticketSummary(ticket) });
  } catch (completeError) {
    return error(completeError.message);
  }
}

function ticketComplete(args = {}, context = null) {
  const ticketId = text(args.ticketId || args.id);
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

function ticketComment(args = {}, context = null) {
  const ticketId = text(args.ticketId || args.id);
  if (!ticketId) return error('ticketId is required');
  try {
    const ticket = service().comment(
      ticketId,
      context?.sessionId || '',
      args
    );
    return result({ ok: true, ...ticketSummary(ticket) });
  } catch (commentError) {
    return error(commentError.message);
  }
}

module.exports = {
  configure,
  ticketSubmit,
  ticketList,
  ticketGet,
  ticketDispatch,
  ticketSplit,
  ticketAssignSubtask,
  ticketProgress,
  ticketCompleteSubtask,
  ticketComplete,
  ticketComment,
};
