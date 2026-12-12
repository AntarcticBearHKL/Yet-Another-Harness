'use strict';

const store = require('../store');

let knowledgeService = null;

function configure(next = {}) {
  knowledgeService = next.knowledgeService || knowledgeService;
}

function service() {
  if (!knowledgeService) throw new Error('knowledge service is not configured');
  return knowledgeService;
}

function text(value, limit = 4000) {
  return String(value ?? '').trim().slice(0, limit);
}

function managerIdFor(context) {
  const sessionId = String(context?.sessionId || '').trim();
  if (!sessionId) return '';
  const session = store.getSession(sessionId);
  if (!session) return '';
  if (session.nodeRole === 'manager') return session.id;
  return String(session.managerId || '').trim();
}

function error(message) {
  return `tool error: ${message}`;
}

function parseValue(args = {}) {
  if (Object.prototype.hasOwnProperty.call(args, 'data')) return args.data;
  if (
    Object.prototype.hasOwnProperty.call(args, 'summary') ||
    Object.prototype.hasOwnProperty.call(args, 'content') ||
    Object.prototype.hasOwnProperty.call(args, 'category') ||
    Object.prototype.hasOwnProperty.call(args, 'tags') ||
    Object.prototype.hasOwnProperty.call(args, 'format')
  ) {
    const structured = {};
    for (const field of ['summary', 'content', 'category', 'tags', 'format']) {
      if (Object.prototype.hasOwnProperty.call(args, field)) {
        structured[field] = args[field];
      }
    }
    return structured;
  }
  const raw = args.value;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'))
    ) {
      try {
        return JSON.parse(trimmed);
      } catch {
        return raw;
      }
    }
  }
  return raw;
}

function knowledgeGet(args = {}, context = null) {
  const managerId = managerIdFor(context);
  if (!managerId) return error('manager not found for this session');
  try {
    const key = text(args.key || args.id, 160);
    const data = service().get(managerId, key);
    return JSON.stringify({ ok: true, ...data }, null, 2);
  } catch (getError) {
    return error(getError.message);
  }
}

function knowledgeUpdate(args = {}, context = null) {
  const managerId = managerIdFor(context);
  if (!managerId) return error('manager not found for this session');
  const key = text(args.key || args.id, 160);
  if (!key) return error('key is required');
  try {
    const result = service().update(
      managerId,
      key,
      parseValue(args),
      {
        sessionId: context?.sessionId || '',
        role: context?.nodeRole || '',
      }
    );
    return JSON.stringify({ ok: true, ...result }, null, 2);
  } catch (updateError) {
    return error(updateError.message);
  }
}

function knowledgeDelete(args = {}, context = null) {
  const managerId = managerIdFor(context);
  if (!managerId) return error('manager not found for this session');
  const key = text(args.key || args.id, 160);
  if (!key) return error('key is required');
  try {
    const result = service().remove(managerId, key);
    return JSON.stringify({ ok: true, ...result }, null, 2);
  } catch (deleteError) {
    return error(deleteError.message);
  }
}

module.exports = {
  configure,
  knowledgeGet,
  knowledgeUpdate,
  knowledgeDelete,
};
