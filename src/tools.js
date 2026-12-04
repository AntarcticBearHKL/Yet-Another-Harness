'use strict';

const fs = require('node:fs');
const path = require('node:path');
const mcp = require('./mcp-registry');
const { guardPath } = require('./tools/guard');
const { mergedDefinitions } = require('./tools/definitions');
const files = require('./tools/files');
const processTools = require('./tools/process');
const agentTools = require('./tools/agent');
const webTools = require('./tools/web');
const systemTools = require('./tools/system-info');
const mouseTools = require('./tools/mouse');
const chromeTools = require('./tools/chrome');
const viewerTools = require('./tools/viewer');
const worknodeTools = require('./tools/worknode');
const taskTools = require('./tools/tasks');
const gitTools = require('./tools/git');

function configure(next = {}) {
  agentTools.configure(next);
  worknodeTools.configure(next);
  taskTools.configure(next);
}

// 免费 websearch：DuckDuckGo 公开 HTML 端点，不需要 API key。
// 解析 result__a / result__snippet，把 uddg= 重定向解成真实 URL。

const SEARCH_URL = 'https://html.duckduckgo.com/html/';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0 Safari/537.36';

function definitions(options = {}) {
  const all = [
    ...mergedDefinitions(),
    ...mcp.definitions({ disabledServerIds: options.mcpDisabled }),
  ];
  if (!Array.isArray(options.allowedTools)) return all;
  const allowed = new Set(options.allowedTools.map(String));
  if (allowed.has('web_search')) allowed.add('websearch');
  return all.filter((definition) => {
    const name = String(definition.function?.name || '');
    // MCP 由对话的 MCP 开关控制，不属于 Agent 的工具权限。
    return name.startsWith('mcp__') || allowed.has(name);
  });
}

function decodeJsonStringLiteral(text) {
  const body = text.slice(1, -1);
  let out = '';
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (char !== '\\') {
      out += char;
      continue;
    }
    const next = body[index + 1];
    if (next === undefined) {
      out += '\\';
      break;
    }
    if (next === '"' || next === '\\' || next === '/') {
      out += next;
      index += 1;
      continue;
    }
    if (next === 'b') {
      out += '\b';
      index += 1;
      continue;
    }
    if (next === 'f') {
      out += '\f';
      index += 1;
      continue;
    }
    if (next === 'n') {
      out += '\n';
      index += 1;
      continue;
    }
    if (next === 'r') {
      out += '\r';
      index += 1;
      continue;
    }
    if (next === 't') {
      out += '\t';
      index += 1;
      continue;
    }
    if (next === 'u') {
      const hex = body.slice(index + 2, index + 6);
      if (/^[0-9a-f]{4}$/i.test(hex)) {
        out += String.fromCharCode(parseInt(hex, 16));
        index += 5;
        continue;
      }
    }
    out += next;
    index += 1;
  }
  return out;
}

function repairJsonEscapes(text) {
  let out = '';
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char !== '\\') {
      out += char;
      continue;
    }
    const next = text[index + 1];
    if (next === undefined) {
      out += '\\\\';
      continue;
    }
    if ('"\\/bfnrt'.includes(next)) {
      out += char + next;
      index += 1;
      continue;
    }
    if (next === 'u' && /^[0-9a-f]{4}$/i.test(text.slice(index + 2, index + 6))) {
      out += text.slice(index, index + 6);
      index += 5;
      continue;
    }
    out += '\\\\' + next;
    index += 1;
  }
  return out;
}

function parseNestedToolString(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return null;
  const attempts = [trimmed];
  try {
    return { value: JSON.parse(trimmed) };
  } catch (error) {
    const position = Number(
      /at position (\d+)/.exec(String(error?.message || ''))?.[1]
    );
    if (position > 0 && position < trimmed.length) {
      attempts.push(trimmed.slice(0, position));
    }
  }
  const repaired = repairJsonEscapes(trimmed);
  if (repaired !== trimmed) attempts.push(repaired);
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    attempts.push(decodeJsonStringLiteral(trimmed));
  }
  for (const attempt of attempts.slice(1)) {
    try {
      return { value: JSON.parse(attempt) };
    } catch {
      /* try the next tolerant form */
    }
  }
  return null;
}

function unwrapToolArguments(value) {
  let current = value;
  const siblings = [];
  for (let depth = 0; depth < 16; depth += 1) {
    if (typeof current === 'string') {
      const parsed = parseNestedToolString(current);
      if (!parsed) break;
      current = parsed.value;
      continue;
    }
    if (
      !current ||
      typeof current !== 'object' ||
      Array.isArray(current)
    ) {
      break;
    }
    const keys = Object.keys(current);
    const key = keys.includes('arguments')
      ? 'arguments'
      : keys.length === 1 && keys[0] === 'args'
        ? 'args'
        : null;
    if (!key) break;
    if (keys.length > 1 && typeof current[key] !== 'string') break;
    if (keys.length > 1) {
      const rest = { ...current };
      delete rest[key];
      siblings.push(rest);
    }
    current = current[key];
  }
  if (current && typeof current === 'object' && !Array.isArray(current)) {
    for (const extra of siblings.reverse()) {
      current = { ...current, ...extra };
    }
  }
  return current;
}

function parseToolArguments(raw) {
  let value;
  try {
    value = JSON.parse(raw || '{}');
  } catch (error) {
    return { error: `invalid JSON arguments: ${error.message}` };
  }
  const wrapped =
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === 1 &&
    (Object.prototype.hasOwnProperty.call(value, 'arguments') ||
      Object.prototype.hasOwnProperty.call(value, 'args'));
  value = unwrapToolArguments(value);
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    if (wrapped) {
      return {
        error:
          'nested tool arguments; send one flat JSON object with the tool fields, without an "arguments" wrapper',
      };
    }
    value = {};
  }
  return { value };
}

function normalizeArguments(raw) {
  const parsed = parseToolArguments(raw);
  if (parsed.error) return String(raw || '{}');
  return JSON.stringify(parsed.value);
}

async function execute(name, args, context = null) {
  const parsed = parseToolArguments(args);
  if (parsed.error) return `tool error: ${parsed.error}`;
  const value = parsed.value;

  try {
    if (name === 'web_search' || name === 'websearch') {
      const query = String(value.query ?? '').trim();
      if (!query) {
        return `tool error: ${name} requires a non-empty "query"`;
      }
      const max = Math.max(1, Math.min(8, Number(value.max_results) || 5));
      return await webSearch(query, max);
    }

    const handlers = {
      read: files.readTool,
      read_file: files.readTool,
      write: files.writeTool,
      edit: files.editTool,
      hashline_edit: files.editTool,
      glob: files.globTool,
      grep: files.grepTool,
      patch: files.patchTool,
      shell: processTools.shellTool,
      interactive_bash: processTools.shellTool,
      question: agentTools.questionTool,
      webfetch: webTools.webfetchTool,
      background_start: processTools.backgroundStart,
      background_list: processTools.backgroundList,
      background_stop: processTools.backgroundStop,
      design_write: taskTools.designWrite,
      architecture_write: taskTools.architectureWrite,
      backlog_list: taskTools.backlogList,
      backlog_add: taskTools.backlogAdd,
      iteration_add: taskTools.iterationAdd,
      task_block: taskTools.taskBlock,
      task_finish: taskTools.taskFinish,
      test_report: taskTools.testReport,
      task_merge: taskTools.taskMerge,
      task_reject: taskTools.taskReject,
      report_write: taskTools.reportWrite,
      monitor_start: processTools.monitorStart,
      monitor_stop: processTools.monitorStop,
      monitor_list: processTools.monitorList,
      systeminfo: systemTools.systemInfoTool,
      SystemInfo: systemTools.systemInfoTool,
      system_info: systemTools.systemInfoTool,
      mouse: mouseTools.mouseTool,
      chrome: chromeTools.chromeTool,
      code_view: viewerTools.codeViewTool,
      pdf_view: viewerTools.pdfViewTool,
      html_view: viewerTools.htmlViewTool,
      git_status: gitTools.gitStatus,
      git_diff: gitTools.gitDiff,
      git_log: gitTools.gitLog,
      git_show: gitTools.gitShow,
      git_blame: gitTools.gitBlame,
      git_branch: gitTools.gitBranch,
      git_checkout: gitTools.gitCheckout,
      git_add: gitTools.gitAdd,
      git_commit: gitTools.gitCommit,
      git_stash: gitTools.gitStash,
      git_fetch: gitTools.gitFetch,
      git_pull: gitTools.gitPull,
      git_push: gitTools.gitPush,
      git_merge: gitTools.gitMerge,
      git_remote: gitTools.gitRemote,
      git_tag: gitTools.gitTag,
      git_restore: gitTools.gitRestore,
      git_reset: gitTools.gitReset,
      git_revert: gitTools.gitRevert,
      git_cherry_pick: gitTools.gitCherryPick,
      worktree_list: gitTools.worktreeList,
      worktree_create: gitTools.worktreeCreate,
      worktree_remove: gitTools.worktreeRemove,
    };
    const handler = handlers[name];
    if (handler) return await handler(value, context);
    if (mcp.isMcpTool(name)) return mcp.execute(name, args);
    return `tool error: unknown tool "${name}"`;
  } catch (error) {
    return `tool error: ${error.message}`;
  }
}

function statusLabel(name, args) {
  let value = {};
  try {
    value = unwrapToolArguments(JSON.parse(args || '{}'));
  } catch {
    /* ignore */
  }
  if (name === 'web_search' || name === 'websearch') {
    const query = Array.from(String(value.query ?? '')).slice(0, 48).join('');
    return `${name}: ${query}`;
  }
  if (name === 'read' || name === 'read_file' || name === 'write') {
    const filePath = String(value.path ?? '');
    const base = filePath ? path.basename(filePath) : '';
    return base ? `${name}: ${base}` : name;
  }
  if (name === 'edit' || name === 'hashline_edit') {
    const filePath = String(value.filePath || value.path || '');
    return filePath ? `edit: ${path.basename(filePath)}` : 'edit';
  }
  if (name === 'glob' || name === 'grep') {
    const pattern = String(value.pattern ?? '');
    return pattern ? `${name}: ${pattern}` : name;
  }
  if (name === 'shell' || name === 'interactive_bash') {
    const command = String(value.command ?? '').replace(/\s+/g, ' ').slice(0, 60);
    return command ? `${name}: ${command}` : name;
  }
  if (name === 'mouse') {
    const action = String(value.action || 'move');
    const coords =
      value.x !== undefined && value.y !== undefined
        ? ` ${value.x},${value.y}`
        : '';
    return `mouse: ${action}${coords}`;
  }
  if (name === 'chrome') {
    const action = String(value.action || '').toLowerCase();
    let detail = '';
    if (value.url) {
      try {
        const url = new URL(String(value.url));
        detail = url.host || String(value.url);
      } catch {
        detail = String(value.url).slice(0, 40);
      }
    } else if (value.selector) {
      detail = String(value.selector).slice(0, 40);
    } else if (value.text) {
      detail = String(value.text).slice(0, 40);
    }
    return detail ? `chrome: ${action} ${detail}` : `chrome: ${action}`;
  }
  if (name === 'code_view' || name === 'pdf_view') {
    const filePath = String(value.path || '');
    return filePath ? `${name}: ${path.basename(filePath)}` : name;
  }
  if (name === 'html_view') {
    return value.title ? `html_view: ${value.title}` : 'html_view';
  }
  if (name === 'background_start') {
    const note = String(
      value.note || value.description || value.command || ''
    )
      .replace(/\s+/g, ' ')
      .slice(0, 60);
    return note ? `background_start: ${note}` : 'background_start';
  }
  if (name === 'webfetch') {
    try {
      return `webfetch: ${new URL(String(value.url ?? '')).host}`;
    } catch {
      return 'webfetch';
    }
  }
  if (name === 'skill') {
    return value.name ? `skill: ${value.name}` : 'skill';
  }
  if (name === 'design_write') {
    return value.title
      ? `design_write: ${String(value.title).slice(0, 50)}`
      : 'design_write';
  }
  if (name === 'architecture_write') {
    return value.designId
      ? `architecture_write: ${String(value.designId).slice(0, 50)}`
      : 'architecture_write';
  }
  if (name === 'test_report') {
    return value.verdict
      ? `test_report: ${String(value.verdict).slice(0, 20)}`
      : 'test_report';
  }
  if (name === 'report_write') {
    return value.title
      ? `report_write: ${String(value.title).slice(0, 50)}`
      : 'report_write';
  }
  if (name === 'backlog_add') {
    const count = Array.isArray(value.tasks) ? value.tasks.length : 0;
    return `backlog_add: ${count} 个任务`;
  }
  if (name === 'backlog_list' || name === 'iteration_add') {
    return value.iterationId || value.goal
      ? `${name}: ${String(value.iterationId || value.goal).slice(0, 50)}`
      : name;
  }
  if (name === 'task_merge' || name === 'task_reject') {
    return value.taskId ? `${name}: ${value.taskId}` : name;
  }
  if (name === 'task_block') {
    return value.kind
      ? `task_block: ${String(value.kind).slice(0, 20)}`
      : 'task_block';
  }
  if (name === 'task_finish') {
    return value.taskId ? `task_finish: ${value.taskId}` : 'task_finish';
  }
  if (name.startsWith('git_') || name.startsWith('worktree_')) {
    const detail = String(
      value.action ||
        value.branch ||
        value.target ||
        value.path ||
        value.name ||
        value.rev ||
        ''
    )
      .replace(/\s+/g, ' ')
      .slice(0, 60);
    return detail ? `${name}: ${detail}` : name;
  }
  if (name === 'patch') return 'patch';
  if (name.startsWith('background_') || name.startsWith('monitor_')) {
    const label = value.id || value.command;
    return label ? `${name}: ${String(label).slice(0, 40)}` : name;
  }
  if (name === 'question') {
    const first = Array.isArray(value.questions) ? value.questions[0] : null;
    const text = String(first?.question || first || '').slice(0, 48);
    return text ? `question: ${text}` : 'question';
  }
  if (name === 'systeminfo' || name === 'SystemInfo' || name === 'system_info') {
    return 'systeminfo';
  }
  if (name === 'worktree_create') {
    return value.name ? `worktree_create: ${value.name}` : 'worktree_create';
  }
  if (name === 'worktree_remove') {
    const dir = String(value.directory ?? '');
    return dir ? `worktree_remove: ${path.basename(dir)}` : 'worktree_remove';
  }
  if (name === 'worktree_list') return 'worktree_list';
  if (mcp.isMcpTool(name)) {
    return mcp.statusLabel(name, args);
  }
  return `tool: ${name}`;
}

async function webSearch(query, max) {
  const url = `${SEARCH_URL}?q=${encodeURIComponent(query)}`;
  const response = await fetch(url, {
    headers: {
      'User-Agent': UA,
      'Accept-Language': 'en-US,en;q=0.9',
      Accept: 'text/html,application/xhtml+xml',
    },
    signal: AbortSignal.timeout(20_000),
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${(await response.text()).slice(0, 200)}`);
  }

  const html = await response.text();
  if (html.includes('anomaly-modal') || html.includes('bots use DuckDuckGo too')) {
    throw new Error('DuckDuckGo blocked this search (rate limit/CAPTCHA). Try again later.');
  }

  const results = parseResults(html, max);
  if (results.length === 0) {
    return `No web results found for "${query}".`;
  }

  let out = `Web search results for "${query}":\n`;
  results.forEach((result, index) => {
    out += `${index + 1}. ${result.title}\n   ${result.url}\n`;
    if (result.snippet) {
      out += `   ${truncate(result.snippet, 400)}\n`;
    }
  });
  return out;
}

function parseResults(html, max) {
  const results = [];
  const parts = String(html).split('class="result__a"').slice(1);

  for (const part of parts) {
    if (results.length >= max) break;

    const href = extractBetween(part, 'href="', '"');
    const title = extractBetween(part, '>', '</a>');
    const snippetAt = part.indexOf('class="result__snippet"');
    const snippet =
      snippetAt >= 0
        ? extractBetween(part.slice(snippetAt), '>', '</a>') || ''
        : '';

    if (!href || !title || !title.trim()) continue;

    results.push({
      title: cleanHtml(title),
      url: decodeDdgUrl(decodeEntities(href)),
      snippet: cleanHtml(snippet),
    });
  }
  return results;
}

function extractBetween(text, start, end) {
  const at = text.indexOf(start);
  if (at < 0) return null;
  const from = at + start.length;
  const to = text.indexOf(end, from);
  if (to < 0) return null;
  return text.slice(from, to);
}

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  laquo: '«',
  raquo: '»',
  middot: '·',
  bull: '•',
  copy: '©',
  reg: '®',
  trade: '™',
  euro: '€',
  pound: '£',
  yen: '¥',
  deg: '°',
  times: '×',
  divide: '÷',
};

function decodeEntities(text) {
  return String(text).replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, body) => {
    const lower = body.toLowerCase();
    if (lower.startsWith('#x')) {
      const code = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    if (lower.startsWith('#')) {
      const code = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[lower] ?? match;
  });
}

function cleanHtml(fragment) {
  return decodeEntities(String(fragment).replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeDdgUrl(href) {
  const raw = String(href).trim();
  try {
    const url = new URL(raw, 'https://duckduckgo.com');
    const target = url.searchParams.get('uddg');
    if (target) return target;
    return url.toString();
  } catch {
    return raw.startsWith('//') ? `https:${raw}` : raw;
  }
}

function truncate(text, max) {
  const chars = Array.from(String(text));
  return chars.length <= max ? chars.join('') : `${chars.slice(0, max).join('')}…`;
}

module.exports = {
  SEARCH_URL,
  configure,
  definitions,
  execute,
  normalizeArguments,
  statusLabel,
  webSearch,
  // 供 node --test 使用
  _test: {
    parseResults,
    decodeEntities,
    decodeDdgUrl,
    cleanHtml,
    truncate,
    parseToolArguments,
    unwrapToolArguments,
    normalizeArguments,
  },
};
