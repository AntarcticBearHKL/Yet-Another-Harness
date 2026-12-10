'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const store = require('../src/store');
const { ensureYahDir } = require('../src/project-cache');
const { KNOWLEDGE_AGENT_ID } = require('../src/agent-defaults');

function text(value, limit = 4000) {
  return String(value ?? '').trim().slice(0, limit);
}

function createKnowledgeService({
  store: sessionStore = store,
  dataDir,
  notify,
} = {}) {
  function managerFor(managerId) {
    const id = String(managerId || '').trim();
    if (!id) return null;
    const manager = sessionStore.getSession(id);
    return manager && manager.nodeRole === 'manager' ? manager : null;
  }

  function projectFile(manager) {
    const project = sessionStore.getProject(manager.projectId);
    const directories = Array.isArray(project?.directories)
      ? project.directories
      : [];
    for (const directory of directories) {
      const yah = ensureYahDir(directory);
      if (yah) return path.join(yah, 'knowledge.json');
    }
    const fallback = path.join(dataDir, 'knowledge');
    fs.mkdirSync(fallback, { recursive: true });
    return path.join(fallback, `${manager.id}.json`);
  }

  function read(manager) {
    const file = projectFile(manager);
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? parsed
        : {};
    } catch {
      return {};
    }
  }

  function write(manager, data) {
    const file = projectFile(manager);
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    try {
      fs.renameSync(temp, file);
    } catch {
      fs.copyFileSync(temp, file);
      fs.unlinkSync(temp);
    }
    try {
      notify?.({
        type: 'knowledge.changed',
        managerId: manager.id,
        projectId: manager.projectId,
      });
    } catch {
      /* ignore */
    }
  }

  function normalizeKey(value) {
    const key = text(value, 160);
    if (!key) throw new Error('knowledge key is required');
    if (/[\u0000-\u001f]/.test(key)) {
      throw new Error('knowledge key cannot contain control characters');
    }
    return key;
  }

  function list(managerId) {
    const manager = managerFor(managerId);
    if (!manager) throw new Error('manager not found');
    const data = read(manager);
    return {
      managerId: manager.id,
      projectId: manager.projectId,
      keys: Object.keys(data).sort((left, right) => left.localeCompare(right)),
      data,
      updatedAt: (() => {
        try {
          return fs.statSync(projectFile(manager)).mtimeMs;
        } catch {
          return 0;
        }
      })(),
    };
  }

  function get(managerId, key = '') {
    const manager = managerFor(managerId);
    if (!manager) throw new Error('manager not found');
    const data = read(manager);
    const wanted = text(key, 160);
    if (!wanted) return { data, keys: Object.keys(data) };
    return { key: wanted, value: data[wanted] ?? null };
  }

  function update(managerId, key, value, actor = null) {
    const manager = managerFor(managerId);
    if (!manager) throw new Error('manager not found');
    const safeKey = normalizeKey(key);
    const data = read(manager);
    data[safeKey] = value;
    write(manager, data);
    return {
      key: safeKey,
      value,
      updatedAt: Date.now(),
      actor,
      keys: Object.keys(data).length,
    };
  }

  function remove(managerId, key) {
    const manager = managerFor(managerId);
    if (!manager) throw new Error('manager not found');
    const safeKey = normalizeKey(key);
    const data = read(manager);
    if (!(safeKey in data)) {
      return { removed: false, key: safeKey };
    }
    delete data[safeKey];
    write(manager, data);
    return { removed: true, key: safeKey, keys: Object.keys(data).length };
  }

  function ensureAgentSession(managerId) {
    const manager = managerFor(managerId);
    if (!manager) return null;
    const existing = sessionStore
      .listWorkNodesMeta(manager.id)
      .find(
        (session) =>
          !session.archivedAt &&
          (session.agentId === KNOWLEDGE_AGENT_ID ||
            session.nodeConfig?.knowledge === true)
      );
    const project = sessionStore.getProject(manager.projectId);
    const directories = Array.isArray(project?.directories)
      ? project.directories
      : [];
    if (existing) {
      if (
        existing.agentId === KNOWLEDGE_AGENT_ID &&
        existing.title === '知识管理' &&
        existing.nodeConfig?.knowledge === true
      ) {
        return existing;
      }
      return (
        sessionStore.updateSessionNode(existing.id, {
          title: '知识管理',
          agentId: KNOWLEDGE_AGENT_ID,
          nodeConfig: {
            ...(existing.nodeConfig || {}),
            kind: 'work',
            knowledge: true,
            directories,
          },
        }) || existing
      );
    }
    const id = crypto.randomUUID();
    sessionStore.createSession({
      id,
      title: '知识管理',
      system: store.DEFAULT_SYSTEM_PROMPT,
      agentId: KNOWLEDGE_AGENT_ID,
      projectId: manager.projectId,
      nodeRole: 'work',
      managerId: manager.id,
      nodeConfig: {
        kind: 'work',
        knowledge: true,
        directories,
      },
      mcpDisabled: [],
      pendingQueue: [],
    });
    return sessionStore.getSession(id);
  }

  return {
    list,
    get,
    update,
    remove,
    ensureAgentSession,
  };
}

module.exports = { createKnowledgeService };
