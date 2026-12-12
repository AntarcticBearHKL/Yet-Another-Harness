'use strict';

const fs = require('node:fs');
const path = require('node:path');
const store = require('../src/store');
const { ensureYahDir } = require('../src/project-cache');

const CONTENT_LIMIT = 64000;

function text(value, limit = 4000) {
  return String(value ?? '').trim().slice(0, limit);
}

function oneLine(value, limit = 180) {
  const plain = String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > limit ? `${plain.slice(0, limit)}…` : plain;
}

function normalizeTags(value) {
  const source = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : [];
  return source
    .map((item) => text(item, 60))
    .filter(Boolean)
    .slice(0, 20);
}

function inferCategory(key) {
  const value = String(key || '').toLowerCase();
  if (/(overview|project|readme|intro)/.test(value)) return 'overview';
  if (/(arch|design|structure|layout)/.test(value)) return 'architecture';
  if (/(command|cli|shell|script|build)/.test(value)) return 'commands';
  if (/(convention|style|rule|quirk|workflow|process)/.test(value)) {
    return 'conventions';
  }
  if (/(server|service|runtime|http|deploy)/.test(value)) return 'runtime';
  if (/(status|current|progress|todo)/.test(value)) return 'status';
  if (/(cache|storage|directory|path)/.test(value)) return 'storage';
  return 'general';
}

function inferTags(key) {
  return String(key || '')
    .toLowerCase()
    .split(/[-_.\s]+/)
    .map((item) => text(item, 40))
    .filter(Boolean)
    .slice(0, 8);
}

function normalizeFormat(value) {
  const format = text(value, 20).toLowerCase();
  if (format === 'markdown' || format === 'json' || format === 'text') {
    return format;
  }
  return '';
}

function contentText(value) {
  if (typeof value === 'string') return text(value, CONTENT_LIMIT);
  try {
    return text(JSON.stringify(value ?? '', null, 2), CONTENT_LIMIT);
  } catch {
    return text(String(value ?? ''), CONTENT_LIMIT);
  }
}

function contentSummary(content, fallback = '') {
  const plain = String(content || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^\s*[-*+>]\s+/gm, '')
    .replace(/[-*_]{3,}/g, ' ')
    .replace(/[*~]/g, '')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const sentence =
    plain.match(/^[\s\S]*?[。！？]/)?.[0] ||
    plain.match(/^[\s\S]*?\.\s/)?.[0] ||
    plain;
  return oneLine(sentence, 120) || fallback;
}

function normalizeEntry(key, value) {
  if (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.prototype.hasOwnProperty.call(value, 'summary') ||
      Object.prototype.hasOwnProperty.call(value, 'content') ||
      Object.prototype.hasOwnProperty.call(value, 'value'))
  ) {
    const content = contentText(value.content ?? value.value ?? '');
    const tags = normalizeTags(value.tags);
    return {
      summary: text(value.summary, 300) || contentSummary(content, key),
      content,
      category: text(value.category, 80) || inferCategory(key),
      tags: tags.length > 0 ? tags : inferTags(key),
      format: normalizeFormat(value.format) || 'markdown',
      updatedAt: Number(value.updatedAt) || 0,
      updatedBy:
        value.updatedBy && typeof value.updatedBy === 'object'
          ? value.updatedBy
          : null,
    };
  }
  const content = contentText(value);
  return {
    summary: contentSummary(content, key),
    content,
    category: inferCategory(key),
    tags: inferTags(key),
    format: typeof value === 'string' ? 'text' : 'json',
    updatedAt: 0,
    updatedBy: null,
  };
}

function normalizeEntries(data) {
  const normalized = {};
  for (const [key, value] of Object.entries(data || {})) {
    normalized[key] = normalizeEntry(key, value);
  }
  return normalized;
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
    const data = normalizeEntries(read(manager));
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
    const data = normalizeEntries(read(manager));
    const wanted = text(key, 160);
    if (!wanted) return { data, keys: Object.keys(data) };
    return { key: wanted, value: data[wanted] ?? null };
  }

  function update(managerId, key, value, actor = null) {
    const manager = managerFor(managerId);
    if (!manager) throw new Error('manager not found');
    const safeKey = normalizeKey(key);
    const data = normalizeEntries(read(manager));
    const previous = data[safeKey] || null;
    let incoming = value;
    if (
      incoming &&
      typeof incoming === 'object' &&
      !Array.isArray(incoming) &&
      (Object.prototype.hasOwnProperty.call(incoming, 'summary') ||
        Object.prototype.hasOwnProperty.call(incoming, 'content') ||
        Object.prototype.hasOwnProperty.call(incoming, 'category') ||
        Object.prototype.hasOwnProperty.call(incoming, 'tags') ||
        Object.prototype.hasOwnProperty.call(incoming, 'format'))
    ) {
      const has = (field) =>
        Object.prototype.hasOwnProperty.call(incoming, field) &&
        incoming[field] !== undefined;
      incoming = {
        summary: has('summary') ? incoming.summary : previous?.summary,
        content: has('content') ? incoming.content : previous?.content,
        category: has('category') ? incoming.category : previous?.category,
        tags: has('tags') ? incoming.tags : previous?.tags,
        format: has('format') ? incoming.format : previous?.format,
      };
    }
    const entry = normalizeEntry(safeKey, incoming);
    entry.updatedAt = Date.now();
    entry.updatedBy = actor || null;
    data[safeKey] = entry;
    write(manager, data);
    return {
      key: safeKey,
      value: entry,
      entry,
      updatedAt: entry.updatedAt,
      actor,
      keys: Object.keys(data).length,
    };
  }

  function remove(managerId, key) {
    const manager = managerFor(managerId);
    if (!manager) throw new Error('manager not found');
    const safeKey = normalizeKey(key);
    const data = normalizeEntries(read(manager));
    if (!(safeKey in data)) {
      return { removed: false, key: safeKey };
    }
    delete data[safeKey];
    write(manager, data);
    return { removed: true, key: safeKey, keys: Object.keys(data).length };
  }

  return {
    list,
    get,
    update,
    remove,
  };
}

module.exports = { createKnowledgeService };
