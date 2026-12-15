'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const QRCode = require('qrcode');

const store = require('../src/store');
const { DEFAULT_AGENT_ID } = require('../src/agent-defaults');
const attachments = require('../src/attachments');
const tools = require('../src/tools');
const processTools = require('../src/tools/process');
const { createCanvasStore } = require('../src/canvas-store');
const runner = require('./runner');
const usage = require('./usage');
const { McpManager } = require('./mcp/manager');
const { createSkillService } = require('./skills');
const { loadAgents, getAgent } = require('./agents');
const { createSystemNodeService } = require('./system-nodes');
const {
  createTicketService,
  reportExcerpt,
  firstProgressSentence,
} = require('./tickets');
const { createKnowledgeService } = require('./knowledge');
const { createGitWorktreeService } = require('./git-worktrees');
const { readGitGraph } = require('./git-graph');
const { ensureAgentsMd, readAgentsMd } = require('./context');
const { ensureYahDirs } = require('../src/project-cache');
const { normalizeGoal } = require('../src/goal');
const { normalizeReasoningEffort } = require('../src/reasoning');

const ROOT = path.resolve(__dirname, '..');
const APP_DATA =
  process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const DATA_DIR = path.resolve(
  process.env.YAH_DATA_DIR || path.join(APP_DATA, 'yah')
);
const STATIC_DIR = path.resolve(process.env.YAH_STATIC_DIR || path.join(ROOT, 'src'));
const ASSETS_DIR = path.join(ROOT, 'assets');
attachments.init(path.join(DATA_DIR, 'attachments'));
const gitWorktrees = createGitWorktreeService();

function chatDirectories(chats) {
  const directories = new Set();
  for (const project of chats?.projects || []) {
    for (const directory of project.directories || []) {
      const target = String(directory || '').trim();
      if (target) directories.add(target);
    }
  }
  for (const session of chats?.sessions || []) {
    if (session.nodeRole !== 'manager') continue;
    for (const directory of session.nodeConfig?.directories || []) {
      const target = String(directory || '').trim();
      if (target) directories.add(target);
    }
  }
  return [...directories];
}

let gitRepoSignature = '';
let gitRepoTimer = null;

function scheduleEnsureChatGitRepos(chats) {
  const directories = chatDirectories(chats);
  const signature = directories.slice().sort().join('\n');
  if (signature === gitRepoSignature) return;
  gitRepoSignature = signature;
  clearTimeout(gitRepoTimer);
  gitRepoTimer = setTimeout(() => {
    gitRepoTimer = null;
    ensureYahDirs(directories);
    gitWorktrees.ensureRepositories(directories);
  }, 150);
}

const canvasStore = createCanvasStore(path.join(DATA_DIR, 'canvas.json'));
const HOST = '127.0.0.1';
const LOCAL_PORT = Number(process.env.YAH_LOCAL_PORT) || 3789;
const REMOTE_PORT = Number(process.env.YAH_REMOTE_PORT) || 3790;
const REMOTE_USER = process.env.YAH_REMOTE_USER || 'yah';
const REMOTE_PASSWORD = process.env.YAH_REMOTE_PASSWORD || '';
const LAN_HOST = '0.0.0.0';
const LAN_PORT = Number(process.env.YAH_LAN_PORT) || 3791;
const LAN_USER = process.env.YAH_LAN_USER || 'yah';
const LAN_ENABLED = process.env.YAH_LAN !== '0';
const LAN_PASSWORD = loadLanPassword();
const PID_FILE = path.join(DATA_DIR, 'server.pid');

const mcpManager = new McpManager({
  dataDir: DATA_DIR,
  version: require('../package.json').version,
});
const skillService = createSkillService({
  root: ROOT,
  dataDir: DATA_DIR,
  mcpManager,
});

const systemNodeService = createSystemNodeService({
  store,
  runner,
  canvasStore,
  ticketForSession: (session) => ticketService?.ticketForSession(session),
  notify: (event) => runner.publishGlobal(event),
});
const ticketService = createTicketService({
  store,
  runner,
  getAgent: (agentId) => getAgent(agentId),
  prepareWorktree: gitWorktrees.prepareWorktree,
  commitWorktree: gitWorktrees.commitWorktree,
  watchSession: (session) => systemNodeService.watchWorkNode(session),
  dataDir: DATA_DIR,
  notify: (event) => runner.publishGlobal(event),
});
const knowledgeService = createKnowledgeService({
  store,
  dataDir: DATA_DIR,
  notify: (event) => runner.publishGlobal(event),
});
tools.configure({
  skillService,
  mcpManager,
  systemNodeService,
  ticketService,
  knowledgeService,
  store,
  canvasStore,
  runner,
  getAgent: (agentId) => getAgent(agentId),
  listAgents: () => loadAgents(),
  notify: (event) => runner.publishGlobal(event),
});

let pidWritten = false;

const STATIC_FILES = new Map([
  ['/', 'index.html'],
  ['/index.html', 'index.html'],
  ['/styles.css', 'styles.css'],
  ['/canvas.css', 'canvas.css'],
  ['/canvas-ui.js', 'canvas-ui.js'],
  ['/archive.css', 'archive.css'],
  ['/archive-ui.js', 'archive-ui.js'],
  ['/chat-window.css', 'chat-window.css'],
  ['/code-parse.js', 'code-parse.js'],
  ['/resize.css', 'resize.css'],
  ['/resize.js', 'resize.js'],
  ['/titlebar.css', 'titlebar.css'],
  ['/tool-i18n.js', 'tool-i18n.js'],
  ['/tool-groups.js', 'tool-groups.js'],
  ['/markdown.js', 'markdown.js'],
  ['/usage-stats.js', 'usage-stats.js'],
  ['/mountain-nav.js', 'mountain-nav.js'],
  ['/renderer.js', 'renderer.js'],
  ['/mcp-ui.js', 'mcp-ui.js'],
  ['/tickets.html', 'tickets.html'],
  ['/ticket.html', 'ticket.html'],
  ['/tasks.html', 'tasks.html'],
  ['/tasks-window.js', 'tasks-window.js'],
  ['/tickets.css', 'tickets.css'],
  ['/tickets-window.js', 'tickets-window.js'],
  ['/ticket-shared.js', 'ticket-shared.js'],
  ['/content.html', 'content.html'],
  ['/content.css', 'content.css'],
  ['/content.js', 'content.js'],
]);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.bcmap': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.pfb': 'application/octet-stream',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const gitGraphCache = new Map();
const GIT_GRAPH_TTL = 60000;

function cachedReadGitGraph(directories, force = false) {
  const key = (Array.isArray(directories) ? directories : []).join('\n');
  const now = Date.now();
  const entry = gitGraphCache.get(key);
  if (!force && entry && now - entry.at < GIT_GRAPH_TTL) {
    return entry.data;
  }
  const data = readGitGraph(directories);
  gitGraphCache.set(key, { at: now, data });
  return data;
}

function gitGraphWithLinks(managerId, graph) {
  let tickets = [];
  try {
    tickets = ticketService.list(managerId);
  } catch {
    tickets = [];
  }
  const taskBranches = new Map();
  const ticketByKey = new Map();
  for (const ticket of tickets) {
    const base = {
      ticketId: ticket.id,
      ticketKey: ticket.key,
      ticketTitle: ticket.title,
      ticketStatus: ticket.status,
    };
    ticketByKey.set(String(ticket.key || '').toLowerCase(), base);
    for (const task of ticket.tasks || []) {
      const link = {
        ...base,
        taskId: task.id,
        taskTitle: task.title,
        taskStatus: task.status,
        agentName: task.agentName || task.agentId || '',
      };
      for (const branch of task.branches || []) {
        const name = String(branch?.branch || '').trim();
        if (name) taskBranches.set(name, link);
      }
    }
  }
  const linksForCommit = (commit) => {
    const taskLinks = [];
    const seen = new Set();
    const add = (link) => {
      if (!link) return;
      const key = `${link.ticketId}:${link.taskId || ''}`;
      if (seen.has(key)) return;
      seen.add(key);
      taskLinks.push(link);
    };
    for (const ref of commit.refs || []) {
      add(taskBranches.get(String(ref || '').trim()));
    }
    const subject = String(commit.subject || '');
    for (const [branch, link] of taskBranches) {
      if (branch && subject.includes(branch)) add(link);
    }
    if (taskLinks.length === 0) {
      const match = subject.match(/\b(T-\d{3,5})\b/i);
      if (match) add(ticketByKey.get(match[1].toLowerCase()));
    }
    return taskLinks.slice(0, 2);
  };
  return {
    ...graph,
    branches: (graph.branches || []).map((branch) => ({
      ...branch,
      link: taskBranches.get(String(branch.name || '').trim()) || null,
    })),
    commits: (graph.commits || []).map((commit) => ({
      ...commit,
      links: linksForCommit(commit),
    })),
  };
}

function systemNodeSummary(node) {
  const payload = node?.payload || {};
  return {
    ...node,
    payload: {
      ...payload,
      steps: [],
      humanReport: undefined,
      reportMarkdown: undefined,
      jobs: Array.isArray(payload.jobs) ? [] : undefined,
    },
  };
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const type = String(req.headers['content-type'] || '');
    if (!type.includes('application/json')) {
      reject(Object.assign(new Error('expected application/json'), { status: 415 }));
      return;
    }
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 20 * 1024 * 1024) {
        req.destroy();
        reject(Object.assign(new Error('body too large'), { status: 413 }));
      }
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(Object.assign(new Error('invalid json'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function timingSafeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function loadLanPassword() {
  const fromEnv = String(process.env.YAH_LAN_PASSWORD || '').trim();
  if (fromEnv) return fromEnv;
  const file = path.join(DATA_DIR, 'lan.json');
  try {
    if (fs.existsSync(file)) {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (saved?.password) return String(saved.password);
    }
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const password = crypto.randomBytes(9).toString('base64url');
    fs.writeFileSync(file, `${JSON.stringify({ password }, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    return password;
  } catch (error) {
    console.error('load LAN password failed', error);
    return crypto.randomBytes(9).toString('base64url');
  }
}

function getLanAddresses() {
  const addresses = [];
  for (const [name, entries] of Object.entries(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      if (
        /vEthernet|WSL|VirtualBox|VMware|Hyper-V|Loopback|Bluetooth|Tailscale|ZeroTier|Docker/i.test(
          name
        )
      ) {
        continue;
      }
      addresses.push(entry.address);
    }
  }
  const rank = (ip) => {
    if (ip.startsWith('192.168.')) return 0;
    if (ip.startsWith('10.')) return 1;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return 2;
    return 3;
  };
  return [...new Set(addresses)].sort((a, b) => rank(a) - rank(b));
}

function authorized(req, auth) {
  if (!auth?.password) return false;
  const header = String(req.headers.authorization || '');
  if (!header.startsWith('Basic ')) return false;
  let decoded = '';
  try {
    decoded = Buffer.from(header.slice(6), 'base64').toString('utf8');
  } catch {
    return false;
  }
  const index = decoded.indexOf(':');
  if (index < 0) return false;
  return (
    timingSafeEqual(decoded.slice(0, index), auth.user) &&
    timingSafeEqual(decoded.slice(index + 1), auth.password)
  );
}

function settingsView() {
  const settings = store.loadSettings();
  const hasApiKey = Boolean(
    String(process.env.OPENCODE_API_KEY || settings.apiKey || '').trim()
  );
  return {
    hasApiKey,
    apiKey: '',
    reasoningEffort: normalizeReasoningEffort(settings.reasoningEffort),
  };
}

async function respondPairing(res) {
  const addresses = LAN_ENABLED ? getLanAddresses() : [];
  const host = addresses[0] || '';
  const enabled = Boolean(LAN_ENABLED && host);
  const url = enabled
    ? `yah://pair?host=${encodeURIComponent(host)}&port=${LAN_PORT}&user=${encodeURIComponent(
        LAN_USER
      )}&password=${encodeURIComponent(LAN_PASSWORD)}`
    : '';
  let qr = '';
  if (url) {
    try {
      qr = await QRCode.toDataURL(url, {
        margin: 1,
        width: 320,
        color: { dark: '#2b211a', light: '#fff8f0' },
      });
    } catch (error) {
      console.error('generate pairing QR failed', error);
    }
  }
  sendJson(res, 200, {
    enabled,
    host,
    port: LAN_PORT,
    user: LAN_USER,
    password: LAN_PASSWORD,
    addresses,
    url,
    qr,
  });
}

function sessionMcpDisabled(sessionId) {
  const id = String(sessionId || '').trim();
  if (!id) return [];
  const session = store.getSessionMeta(id);
  const disabled = Array.isArray(session?.mcpDisabled)
    ? session.mcpDisabled
    : [];
  if (!disabled.includes('*')) return disabled;
  const all = mcpManager.getState().servers.map((server) => server.id);
  return all.length > 0 ? all : ['*'];
}

function sessionAllowedSkills(sessionId) {
  const id = String(sessionId || '').trim();
  if (!id) return null;
  const session = store.getSessionMeta(id);
  if (!Array.isArray(session?.nodeConfig?.skills)) return null;
  return session.nodeConfig.skills.map(String);
}

function filterSkillsForSession(sessionId, skills) {
  const allowed = sessionAllowedSkills(sessionId);
  if (!allowed) return skills;
  const allowedSet = new Set(allowed);
  return skills.filter(
    (skill) =>
      skill.sourceKind === 'system' ||
      skill.system === true ||
      allowedSet.has(String(skill.id))
  );
}

function watchManagerReply(session, runId, agentSeq, ticket) {
  if (!session?.id || !runId) return;
  const unsubscribe = runner.subscribe(session.id, (event) => {
    if (!event || event.runId !== runId) return;
    if (event.type !== 'run.done' && event.type !== 'run.error') return;
    unsubscribe();
    if (event.type !== 'run.done') return;
    const message = store.getSession(session.id)?.msgs?.[agentSeq];
    const steps = Array.isArray(message?.steps) ? message.steps : [];
    const communicated = steps.some(
      (step) =>
        step.kind === 'result' &&
        step.ok !== false &&
        (step.name === 'ticket_report' || step.name === 'ticket_submit')
    );
    if (communicated) return;
    const summary = String(event.payload?.text || message?.text || '').trim();
    if (!summary) return;
    try {
      ticketService.managerReply(session.id, ticket?.id || '', summary);
    } catch (error) {
      console.error('manager reply report failed', error);
    }
  });
}

function taskReportsFor(ticket, task, summary) {
  return (ticket.reports || [])
    .filter((report) => {
      const scope =
        report.scope || (report.actor?.role === 'task' ? 'task' : 'ticket');
      return (
        scope === 'task' &&
        (report.taskId === task.id ||
          report.actor?.sessionId === task.sessionId)
      );
    })
    .map((report) => ({
      ...report,
      ...(summary ? { summary: undefined, note: undefined } : {}),
      scope: 'task',
      excerpt: report.excerpt || reportExcerpt(report.summary),
    }));
}

function taskView(ticket, task, summary = false) {
  const lastRun =
    Array.isArray(task.runs) && task.runs.length > 0
      ? task.runs[task.runs.length - 1]
      : null;
  const base = {
    id: task.id,
    ticketId: ticket.id,
    ticketKey: ticket.key,
    ticketTitle: ticket.title,
    ticketStatus: ticket.status,
    title: task.title,
    // One clean line for the task list; full prompts stay in the detail API.
    promptPreview: firstProgressSentence(task.prompt, 180),
    status: task.status,
    agentId: task.agentId,
    agentName: task.agentName,
    model: task.model || lastRun?.model || '',
    reasoningEffort: task.reasoningEffort || '',
    sessionId: task.sessionId,
    runs: Array.isArray(task.runs) ? task.runs.length : 0,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    startedAt: task.startedAt,
    doneAt: task.doneAt,
  };
  if (summary) return base;
  return {
    ...base,
    prompt: task.prompt,
    acceptance: task.acceptance,
    reason: task.reason,
    result: task.result,
    branches: Array.isArray(task.branches) ? task.branches : [],
    directories: Array.isArray(task.directories) ? task.directories : [],
    reports: taskReportsFor(ticket, task, false),
  };
}

function ticketView(ticket, summary = false) {
  return {
    id: ticket.id,
    key: ticket.key,
    title: ticket.title,
    titlePending: ticket.titlePending === true,
    ...(summary
      ? {}
      : {
          description: ticket.description,
          acceptance: ticket.acceptance,
        }),
    status: ticket.status,
    progress: ticket.progress,
    statusHeadline: ticket.statusHeadline || '',
    statusDetail: ticket.statusDetail || '',
    statusNext: ticket.statusNext || '',
    statusNeeds: ticket.statusNeeds || '',
    statusAt: ticket.statusAt || 0,
    priority: ticket.priority,
    architect: ticket.architect || null,
    taskCount: Array.isArray(ticket.tasks) ? ticket.tasks.length : 0,
    doneTasks: Array.isArray(ticket.tasks)
      ? ticket.tasks.filter((task) => task.status === 'done').length
      : 0,
    taskSessions: Array.isArray(ticket.tasks)
      ? ticket.tasks.map((task) => ({
          id: task.id,
          sessionId: task.sessionId,
          title: task.title,
          status: task.status,
        }))
      : [],
    pendingReview: ticket.pendingReview === true,
    createdAt: ticket.createdAt,
    publishedAt: ticket.submittedAt || ticket.createdAt || 0,
    updatedAt: ticket.updatedAt,
  };
}

function handleApi(req, res, url) {
  const { pathname } = url;

  if (req.method === 'GET' && pathname === '/api/health') {
    sendJson(res, 200, { ok: true, pid: process.pid });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/attachments') {
    readJson(req)
      .then((body) => {
        const saved = attachments.saveDataUrl(body?.dataUrl, {
          name: body?.name,
          width: body?.width,
          height: body?.height,
        });
        sendJson(res, 200, saved);
      })
      .catch((error) =>
        sendJson(res, error.status || 400, { error: error.message })
      );
    return true;
  }

  if (req.method === 'GET' && pathname.startsWith('/api/attachments/')) {
    let id = '';
    try {
      id = decodeURIComponent(pathname.slice('/api/attachments/'.length));
    } catch {
      res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('bad attachment id');
      return true;
    }
    try {
      const { data, mime } = attachments.read(id);
      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Length': data.length,
        'Cache-Control': 'private, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(data);
    } catch (error) {
      res.writeHead(error.status || 404, {
        'Content-Type': 'text/plain; charset=utf-8',
      });
      res.end('attachment not found');
    }
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/settings') {
    sendJson(res, 200, settingsView());
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/usage') {
    const apiKey = String(
      process.env.OPENCODE_API_KEY || store.loadSettings().apiKey || ''
    ).trim();
    usage
      .getUsage(apiKey)
      .then((data) => sendJson(res, 200, data))
      .catch((error) =>
        sendJson(res, 200, {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        })
      );
    return true;
  }

  if (req.method === 'PUT' && pathname === '/api/settings') {
    readJson(req)
      .then((body) => {
        const current = store.loadSettings();
        const next = { ...current };
        if (body?.clearApiKey) {
          next.apiKey = '';
        } else if (typeof body?.apiKey === 'string' && body.apiKey.trim()) {
          next.apiKey = body.apiKey.trim();
        }
        if (
          body &&
          Object.prototype.hasOwnProperty.call(body, 'reasoningEffort')
        ) {
          next.reasoningEffort = normalizeReasoningEffort(
            body.reasoningEffort
          );
        }
        store.saveSettings(next);
        sendJson(res, 200, settingsView());
      })
      .catch((error) =>
        sendJson(res, error.status || 400, { error: error.message })
      );
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/chats') {
    const focusId = String(url.searchParams.get('focus') || '').trim();
    const full = url.searchParams.get('full') === '1';
    const summary =
      url.searchParams.get('summary') === '1' || (!focusId && !full);
    const chats = store.loadChats({
      summary,
      messageSessionId: focusId,
    });
    if (!summary) {
      for (const session of chats.sessions) {
        if (session.msgs.length === 0) continue;
        ensureAgentsMd(session, chats);
      }
    }
    const focusApplied =
      Boolean(focusId) &&
      chats.sessions.some((session) => session.id === focusId);
    sendJson(res, 200, { ...chats, focusApplied });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/agents-md') {
    const projectId = String(url.searchParams.get('projectId') || '');
    const project = store.getProject(projectId);
    sendJson(res, 200, {
      text: readAgentsMd(project?.directories || []),
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/system-info') {
    const sessionId = String(url.searchParams.get('sessionId') || '');
    const session = sessionId ? store.getSession(sessionId) : null;
    const project = store.getProject(session?.projectId);
    const directories = Array.isArray(project?.directories)
      ? project.directories
      : [];
    tools
      .execute('systeminfo', '{}', { cwd: directories[0] || '' })
      .then((text) => sendJson(res, 200, { text }))
      .catch((error) =>
        sendJson(res, 500, {
          error: error instanceof Error ? error.message : String(error),
        })
      );
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/chats') {
    readJson(req)
      .then((body) => {
        store.saveStructure(body);
        sendJson(res, 200, { ok: true });
        scheduleEnsureChatGitRepos(body);
      })
      .catch((error) =>
        sendJson(res, error.status || 400, { error: error.message })
      );
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/goals') {
    readJson(req)
      .then((body) => {
        const sessionId = String(body?.sessionId || '').trim();
        if (!sessionId) {
          sendJson(res, 400, { error: 'sessionId is required' });
          return;
        }
        const goal =
          body?.goal === null || body?.goal === undefined
            ? null
            : normalizeGoal(body.goal);
        if (body?.goal && !goal) {
          sendJson(res, 400, { error: 'goal objective is required' });
          return;
        }
        const saved = store.updateSessionGoal(sessionId, goal);
        sendJson(res, 200, { ok: true, goal: saved });
      })
      .catch((error) =>
        sendJson(res, error.status || 400, { error: error.message })
      );
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/compact') {
    readJson(req)
      .then(async (body) => {
        const result = await runner.compactSession(body?.sessionId, {
          queue: body?.queue,
        });
        sendJson(res, 200, result);
      })
      .catch((error) => {
        const status =
          error.code === 'busy' || error.code === 'frozen'
            ? 409
            : error.code === 'not_found'
              ? 404
              : error.code === 'no_key'
                ? 400
                : 400;
        sendJson(res, status, { error: error.message, code: error.code });
      });
    return true;
  }

  if (
    req.method === 'POST' &&
    pathname.startsWith('/api/sessions/') &&
    pathname.endsWith('/agent')
  ) {
    const sessionId = decodeURIComponent(
      pathname.slice('/api/sessions/'.length, -'/agent'.length)
    ).replace(/\/+$/, '');
    readJson(req)
      .then((body) => {
        const session = store.getSession(sessionId);
        if (!session) {
          sendJson(res, 404, { error: 'session not found' });
          return;
        }
        const agent = getAgent(String(body?.agentId || '').trim());
        if (!agent) {
          sendJson(res, 400, { error: 'agent not found' });
          return;
        }
        store.updateSessionNode(session.id, { agentId: agent.id });
        runner.publishGlobal({
          type: 'session.agent',
          sessionId: session.id,
          agentId: agent.id,
        });
        sendJson(res, 200, {
          ok: true,
          agent: { id: agent.id, name: agent.name },
        });
      })
      .catch((error) =>
        sendJson(res, error.status || 400, { error: error.message })
      );
    return true;
  }

  if (
    req.method === 'GET' &&
    pathname.startsWith('/api/sessions/') &&
    pathname.endsWith('/system')
  ) {
    const sessionId = decodeURIComponent(
      pathname.slice('/api/sessions/'.length, -'/system'.length)
    ).replace(/\/+$/, '');
    const agentId = String(url.searchParams.get('agentId') || '').trim();
    const description = sessionId
      ? runner.describeSession(sessionId, { agentId })
      : null;
    if (!description) {
      sendJson(res, 404, { error: 'session not found' });
      return true;
    }
    sendJson(res, 200, { ok: true, ...description });
    return true;
  }

  {
    const requestMatch = pathname.match(
      /^\/api\/sessions\/([^/]+)\/messages\/(\d+)\/requests\/(\d+)$/
    );
    if (req.method === 'GET' && requestMatch) {
      const sessionId = decodeURIComponent(requestMatch[1]);
      const request = store.getChatRequest(
        sessionId,
        Number(requestMatch[2]),
        Number(requestMatch[3])
      );
      if (!request) {
        sendJson(res, 404, { error: 'request not found' });
        return true;
      }
      sendJson(res, 200, { ok: true, request });
      return true;
    }
  }

  if (req.method === 'GET' && pathname.startsWith('/api/sessions/')) {
    const sessionId = decodeURIComponent(
      pathname.slice('/api/sessions/'.length)
    );
    const session = sessionId ? store.getSession(sessionId) : null;
    if (!session) {
      sendJson(res, 404, { error: 'session not found' });
      return true;
    }
    sendJson(res, 200, { session });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/sessions/clear') {
    readJson(req)
      .then((body) => {
        const sessionId = String(body?.sessionId || '').trim();
        const session = sessionId ? store.getSession(sessionId) : null;
        if (!session) {
          sendJson(res, 404, { error: 'session not found' });
          return;
        }
        runner.cancelSessionRuns([session.id]);
        const cleared = store.clearSession(session.id);
        sendJson(res, 200, { ok: cleared });
      })
      .catch((error) =>
        sendJson(res, error.status || 400, { error: error.message })
      );
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/sessions/fork') {
    readJson(req)
      .then((body) => {
        const sourceId = String(body?.sessionId || '');
        const source = sourceId ? store.getSession(sourceId) : null;
        if (!source) {
          sendJson(res, 404, { error: 'session not found' });
          return;
        }
        const title =
          String(body?.title || '').trim() ||
          store.nextSessionTitle(body?.name || source.title);
        const session = store.forkSession(sourceId, {
          title,
          frozen: body?.frozen === true,
          subagent: body?.subagent === true,
          copyMessages: body?.copyMessages !== false,
        });
        sendJson(res, 200, { session });
      })
      .catch((error) =>
        sendJson(res, error.status || 400, { error: error.message })
      );
    return true;
  }

  if (
    req.method === 'POST' &&
    pathname.startsWith('/api/managers/') &&
    pathname.endsWith('/reset')
  ) {
    const managerId = decodeURIComponent(
      pathname.slice('/api/managers/'.length, -'/reset'.length)
    ).replace(/\/+$/, '');
    if (!managerId) {
      sendJson(res, 400, { error: 'managerId is required' });
      return true;
    }
    const manager = store.getSessionMeta(managerId);
    if (!manager || manager.nodeRole !== 'manager') {
      sendJson(res, 404, { error: 'manager not found' });
      return true;
    }
    const group = store.managerGroupIds(managerId);
    runner.cancelSessionRuns(group.sessionIds);
    processTools.forgetJobsForProject(manager.projectId);
    for (const sessionId of group.sessionIds) {
      systemNodeService.unwatchWorkNode?.(sessionId);
    }
    const reset = store.resetManagerGroup(managerId);
    ticketService.removeForManager(managerId);

    try {
      const state = canvasStore.state();
      const ids = new Set([
        ...(Array.isArray(reset.workSessionIds) ? reset.workSessionIds : []),
        ...(Array.isArray(reset.systemNodeIds) ? reset.systemNodeIds : []),
      ]);
      for (const nodeId of ids) delete state.nodes[nodeId];
      canvasStore.save(state);
    } catch (error) {
      console.error('clean reset canvas failed', error);
    }

    runner.publishGlobal({ type: 'worknodes.changed', managerId });
    runner.publishGlobal({ type: 'systemnodes.changed', managerId });
    sendJson(res, 200, {
      ok: true,
      managerId,
      workSessionIds: reset.workSessionIds,
      systemNodeIds: reset.systemNodeIds,
    });
    return true;
  }

  if (req.method === 'DELETE' && pathname.startsWith('/api/managers/')) {
    const managerId = decodeURIComponent(
      pathname.slice('/api/managers/'.length)
    ).replace(/\/+$/, '');
    if (!managerId) {
      sendJson(res, 400, { error: 'managerId is required' });
      return true;
    }
    const manager = store.getSessionMeta(managerId);
    if (!manager || manager.nodeRole !== 'manager') {
      sendJson(res, 404, { error: 'manager not found' });
      return true;
    }
    const group = store.managerGroupIds(managerId);
    runner.cancelSessionRuns(group.sessionIds);
    processTools.forgetJobsForProject(manager.projectId);
    for (const sessionId of group.sessionIds) {
      systemNodeService.unwatchWorkNode?.(sessionId);
    }
    store.deleteManagerGroup(managerId);
    ticketService.removeForManager(managerId);

    try {
      const state = canvasStore.state();
      const ids = new Set([...group.sessionIds, ...group.systemNodeIds]);
      for (const nodeId of ids) delete state.nodes[nodeId];
      canvasStore.save(state);
    } catch (error) {
      console.error('clean manager group canvas failed', error);
    }

    runner.publishGlobal({ type: 'worknodes.changed', managerId });
    runner.publishGlobal({ type: 'systemnodes.changed', managerId });
    sendJson(res, 200, {
      ok: true,
      managerId,
      sessionIds: group.sessionIds,
      systemNodeIds: group.systemNodeIds,
    });
    return true;
  }

  if (req.method === 'DELETE' && pathname.startsWith('/api/sessions/')) {
    const sessionId = decodeURIComponent(
      pathname.slice('/api/sessions/'.length)
    );
    if (!sessionId) {
      sendJson(res, 400, { error: 'sessionId is required' });
      return true;
    }
    const ids = store.sessionSubtreeIds(sessionId);
    runner.cancelSessionRuns(ids);
    store.deleteSessionsTree(sessionId);
    sendJson(res, 200, { ok: true, ids });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/skills') {
    const sessionId = String(url.searchParams.get('sessionId') || '');
    let disabled = sessionMcpDisabled(sessionId);
    const rawDisabled = url.searchParams.get('disabled');
    if (rawDisabled) {
      try {
        const parsed = JSON.parse(rawDisabled);
        if (Array.isArray(parsed)) disabled = parsed.map(String);
      } catch {
        /* ignore malformed disabled list */
      }
    }
    void mcpManager.ensureConnections();
    sendJson(res, 200, {
      skills: filterSkillsForSession(
        sessionId,
        skillService.list({ mcpDisabled: disabled })
      ),
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/send') {
    readJson(req)
      .then(async (body) => {
        const sessionId = String(body?.chatId || '');
        const resolved = await skillService.resolveMany(
          body?.skills,
          sessionMcpDisabled(sessionId)
        );
        const session = store.getSession(sessionId);
        let managerTicket = null;
        if (session?.nodeRole === 'manager') {
          systemNodeService.watchWorkNode(session);
          try {
            managerTicket = ticketService.beginManagerTurn(
              session.id,
              String(body?.text || '')
            );
          } catch (error) {
            console.error('begin manager ticket turn failed', error);
          }
        }
        const agent =
          getAgent(body?.agentId || session?.agentId) ||
          getAgent(DEFAULT_AGENT_ID);
        const result = runner.startRun({
          sessionId,
          text: String(body?.text || ''),
          images: Array.isArray(body?.images) ? body.images : [],
          runId: String(body?.requestId || ''),
          skillsText: resolved.text,
          agentConfig: agent,
          reasoningEffort: normalizeReasoningEffort(
            body?.reasoningEffort || store.loadSettings().reasoningEffort
          ),
        });
        if (session?.nodeRole === 'manager') {
          watchManagerReply(
            session,
            result.runId,
            result.agentSeq,
            managerTicket
          );
        }
        sendJson(res, 200, result);
      })
      .catch((error) => {
        const status =
          error.code === 'busy'
            ? 409
            : error.code === 'not_found'
              ? 404
              : 400;
        sendJson(res, status, { error: error.message, code: error.code });
      });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/cancel') {
    readJson(req)
      .then((body) => {
        const cancelled = runner.cancelRun(body?.runId);
        sendJson(res, 200, { cancelled });
      })
      .catch((error) =>
        sendJson(res, error.status || 400, { error: error.message })
      );
    return true;
  }

  if (req.method === 'POST' && pathname.startsWith('/api/approvals/')) {
    const approvalId = decodeURIComponent(
      pathname.slice('/api/approvals/'.length)
    );
    readJson(req)
      .then((body) => {
        const ok = runner.resolveApproval(
          approvalId,
          body?.approved === true
        );
        sendJson(res, ok ? 200 : 404, { ok });
      })
      .catch((error) =>
        sendJson(res, error.status || 400, { error: error.message })
      );
    return true;
  }

  if (
    req.method === 'POST' &&
    pathname.startsWith('/api/questions/') &&
    pathname.endsWith('/heartbeat')
  ) {
    const questionId = decodeURIComponent(
      pathname.slice('/api/questions/'.length, -'/heartbeat'.length)
    );
    const ok = runner.heartbeatQuestion(questionId);
    sendJson(res, ok ? 200 : 404, { ok });
    return true;
  }

  if (req.method === 'POST' && pathname.startsWith('/api/questions/')) {
    const questionId = decodeURIComponent(
      pathname.slice('/api/questions/'.length)
    );
    readJson(req)
      .then((body) => {
        const ok = runner.resolveQuestions(questionId, body);
        sendJson(res, ok ? 200 : 404, { ok });
      })
      .catch((error) =>
        sendJson(res, error.status || 400, { error: error.message })
      );
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/pairing') {
    void respondPairing(res);
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/system-nodes') {
    const managerId = String(url.searchParams.get('managerId') || '');
    const summary = url.searchParams.get('summary') === '1';
    let nodes = systemNodeService.list(managerId);
    if (summary) nodes = nodes.map(systemNodeSummary);
    sendJson(res, 200, { nodes });
    return true;
  }

  if (req.method === 'GET' && pathname.startsWith('/api/system-nodes/')) {
    const nodeId = decodeURIComponent(
      pathname.slice('/api/system-nodes/'.length)
    );
    const node = systemNodeService.get(nodeId);
    if (!node) {
      sendJson(res, 404, { error: 'system node not found' });
      return true;
    }
    sendJson(res, 200, { node });
    return true;
  }

  if (
    req.method === 'POST' &&
    pathname.startsWith('/api/system-nodes/') &&
    pathname.endsWith('/action')
  ) {
    const nodeId = decodeURIComponent(
      pathname.slice('/api/system-nodes/'.length, -'/action'.length)
    );
    readJson(req)
      .then((body) => {
        const node = systemNodeService.action(
          nodeId,
          body?.action,
          body || {}
        );
        sendJson(res, 200, { ok: true, node });
      })
      .catch((error) =>
        sendJson(res, error.status || 400, { error: error.message })
      );
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/agents') {
    sendJson(res, 200, { agents: loadAgents() });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/catalog') {
    void mcpManager.ensureConnections();
    const allTools = tools.definitions();
    const catalogTools = allTools.filter(
      (definition) =>
        !String(definition.function?.name || '').startsWith('mcp__')
    );
    sendJson(res, 200, {
      tools: catalogTools,
      agentTools: allTools.map((definition) => ({
        name: definition.function?.name || '',
        description: definition.function?.description || '',
      })),
      skills: skillService.list({}),
      mcp: mcpManager.catalogEntries(),
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/mcp/state') {
    void mcpManager.ensureConnections();
    sendJson(res, 200, mcpManager.getState());
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/mcp/events') {
    openMcpEventStream(req, res);
    return true;
  }

  const mcpMatch = pathname.match(/^\/api\/mcp\/servers\/([^/]+)(?:\/(.+))?$/);
  if (mcpMatch) {
    let serverId = '';
    try {
      serverId = decodeURIComponent(mcpMatch[1]);
    } catch {
      sendJson(res, 400, { error: 'bad server id' });
      return true;
    }
    const action = mcpMatch[2] || '';
    const method = req.method;

    if (method === 'GET' && !action) {
      const snapshot = mcpManager.snapshot(serverId);
      if (!snapshot) {
        sendJson(res, 404, { error: 'MCP 服务器不存在' });
        return true;
      }
      sendJson(res, 200, snapshot);
      return true;
    }

    if (method === 'PUT' && !action) {
      readJson(req)
        .then((body) => {
          const input = body?.server && typeof body.server === 'object'
            ? body.server
            : body;
          sendJson(res, 200, mcpManager.updateServer(serverId, input));
        })
        .catch((error) => sendJson(res, error.status || 400, { error: error.message }));
      return true;
    }

    if (method === 'DELETE' && !action) {
      try {
        sendJson(res, 200, mcpManager.removeServer(serverId));
      } catch (error) {
        sendJson(res, 400, { error: error.message });
      }
      return true;
    }

    if (method === 'POST' && action === 'reconnect') {
      mcpManager
        .reconnect(serverId)
        .then((snapshot) => sendJson(res, 200, snapshot))
        .catch((error) => sendJson(res, 400, { error: error.message }));
      return true;
    }

    if (method === 'POST' && action === 'refresh') {
      mcpManager
        .refresh(serverId)
        .then((payload) => sendJson(res, 200, payload))
        .catch((error) => sendJson(res, 400, { error: error.message }));
      return true;
    }

    if (method === 'POST' && action === 'tools/call') {
      readJson(req)
        .then(async (body) => {
          const name = String(body?.name || '');
          const args =
            body?.arguments && typeof body.arguments === 'object'
              ? body.arguments
              : {};
          if (!name) throw new Error('tool name is required');
          const result = await mcpManager.callTool(serverId, name, args);
          sendJson(res, 200, result);
        })
        .catch((error) => sendJson(res, 400, { error: error.message }));
      return true;
    }

    if (method === 'POST' && action === 'resources/read') {
      readJson(req)
        .then(async (body) => {
          const uri = String(body?.uri || '').trim();
          if (!uri) throw new Error('resource uri is required');
          const result = await mcpManager.readResource(serverId, uri);
          sendJson(res, 200, result);
        })
        .catch((error) => sendJson(res, 400, { error: error.message }));
      return true;
    }

    if (method === 'POST' && action === 'prompts/get') {
      readJson(req)
        .then(async (body) => {
          const name = String(body?.name || '').trim();
          const args =
            body?.arguments && typeof body.arguments === 'object'
              ? body.arguments
              : {};
          if (!name) throw new Error('prompt name is required');
          const result = await mcpManager.getPrompt(serverId, name, args);
          sendJson(res, 200, result);
        })
        .catch((error) => sendJson(res, 400, { error: error.message }));
      return true;
    }

    if (method === 'POST' && action === 'logs/clear') {
      sendJson(res, 200, mcpManager.clearLogs(serverId));
      return true;
    }

    sendJson(res, 404, { error: 'not found' });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/canvas') {
    const summary = url.searchParams.get('summary') === '1';
    let systemNodes = systemNodeService.list();
    if (summary) {
      systemNodes = systemNodes.map(systemNodeSummary);
    }
    sendJson(res, 200, {
      ...canvasStore.state(),
      systemNodes,
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/canvas') {
    readJson(req)
      .then((body) => {
        sendJson(res, 200, { ok: true, canvas: canvasStore.save(body) });
      })
      .catch((error) => sendJson(res, 400, { error: error.message }));
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/knowledge') {
    const managerId = String(url.searchParams.get('managerId') || '').trim();
    try {
      sendJson(res, 200, { ok: true, ...knowledgeService.list(managerId) });
    } catch (error) {
      sendJson(res, 400, { error: error.message });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/knowledge') {
    readJson(req)
      .then((body) => {
        const managerId = String(body?.managerId || '').trim();
        const key = String(body?.key || '').trim();
        if (!managerId) throw new Error('managerId is required');
        if (!key) throw new Error('key is required');
        const value = Object.prototype.hasOwnProperty.call(body, 'data')
          ? body.data
          : Object.prototype.hasOwnProperty.call(body, 'summary') ||
              Object.prototype.hasOwnProperty.call(body, 'content')
            ? {
                summary: body.summary,
                content: body.content,
                category: body.category,
                tags: body.tags,
                format: body.format,
              }
            : body.value;
        const result = knowledgeService.update(managerId, key, value, {
          type: 'human',
        });
        sendJson(res, 200, { ok: true, ...result });
      })
      .catch((error) => sendJson(res, 400, { error: error.message }));
    return true;
  }

  if (req.method === 'DELETE' && pathname === '/api/knowledge') {
    const managerId = String(url.searchParams.get('managerId') || '').trim();
    const key = String(url.searchParams.get('key') || '').trim();
    try {
      if (!managerId) throw new Error('managerId is required');
      if (!key) throw new Error('key is required');
      const result = knowledgeService.remove(managerId, key);
      sendJson(res, 200, { ok: true, ...result });
    } catch (error) {
      sendJson(res, 400, { error: error.message });
    }
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/git/graph') {
    const managerId = String(url.searchParams.get('managerId') || '').trim();
    const manager = managerId ? store.getSession(managerId) : null;
    if (!manager || manager.nodeRole !== 'manager') {
      sendJson(res, 404, { error: 'manager not found' });
      return true;
    }
    try {
      const project = store.getProject(manager.projectId);
      const directories = Array.isArray(project?.directories)
        ? project.directories
        : [];
      const force = url.searchParams.get('force') === '1';
      sendJson(
        res,
        200,
        gitGraphWithLinks(
          managerId,
          cachedReadGitGraph(directories, force)
        )
      );
    } catch (error) {
      sendJson(res, 500, { error: error.message });
    }
    return true;
  }

  if (req.method === 'GET' && pathname.startsWith('/api/tasks/')) {
    const taskId = decodeURIComponent(
      pathname.slice('/api/tasks/'.length)
    );
    for (const ticket of ticketService.list()) {
      const task = (ticket.tasks || []).find((item) => item.id === taskId);
      if (!task) continue;
      sendJson(res, 200, {
        ok: true,
        task: taskView(ticket, task, false),
      });
      return true;
    }
    sendJson(res, 404, { error: 'task not found' });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/tasks') {
    const managerId = String(url.searchParams.get('managerId') || '');
    const summary = url.searchParams.get('full') !== '1';
    const tasks = [];
    for (const ticket of ticketService.list(managerId)) {
      for (const task of ticket.tasks || []) {
        tasks.push(taskView(ticket, task, summary));
      }
    }
    tasks.sort((left, right) => (right.updatedAt || 0) - (left.updatedAt || 0));
    sendJson(res, 200, { ok: true, tasks });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/tickets') {
    readJson(req)
      .then(async (body) => {
        const managerId = String(body?.managerId || '').trim();
        if (!managerId) {
          sendJson(res, 400, { error: 'managerId is required' });
          return;
        }
        const ticket = body?.title
          ? await ticketService.submitForManager(managerId, body || {})
          : ticketService.ensureDraft(managerId);
        if (!ticket) {
          sendJson(res, 404, { error: 'manager not found' });
          return;
        }
        sendJson(res, 200, { ok: true, ticket });
      })
      .catch((error) => sendJson(res, 400, { error: error.message }));
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/tickets') {
    const managerId = String(url.searchParams.get('managerId') || '');
    const summary = url.searchParams.get('summary') === '1';
    const archivedLimit = url.searchParams.get('archivedLimit');
    if (archivedLimit !== null) {
      const page = ticketService.listPage(managerId, {
        archivedOffset: Number(url.searchParams.get('archivedOffset') || 0),
        archivedLimit: Number(archivedLimit) || 10,
        includeTicketId: url.searchParams.get('includeTicketId') || '',
      });
      sendJson(res, 200, {
        ok: true,
        tickets: page.tickets.map((ticket) => ticketView(ticket, summary)),
        archivedTotal: page.archivedTotal,
        archivedOffset: page.archivedOffset,
        archivedLimit: page.archivedLimit,
        hasMoreArchived: page.hasMoreArchived,
      });
      return true;
    }
    sendJson(res, 200, {
      ok: true,
      tickets: ticketService
        .list(managerId)
        .map((ticket) => ticketView(ticket, summary)),
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/tickets/archive') {
    const managerId = String(url.searchParams.get('managerId') || '');
    const page = ticketService.listPage(managerId, {
      archivedOnly: true,
      archivedOffset: Number(url.searchParams.get('offset') || 0),
      archivedLimit: Number(url.searchParams.get('limit') || 10),
    });
    sendJson(res, 200, {
      ok: true,
      tickets: page.tickets.map((ticket) => ticketView(ticket, true)),
      archivedTotal: page.archivedTotal,
      archivedOffset: page.archivedOffset,
      archivedLimit: page.archivedLimit,
      hasMoreArchived: page.hasMoreArchived,
    });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/reports/read') {
    readJson(req)
      .then((body) => {
        const result = ticketService.markReportRead(body?.reportId);
        if (!result) {
          sendJson(res, 404, { error: 'report not found' });
          return;
        }
        sendJson(res, 200, { ok: true, ...result });
      })
      .catch((error) =>
        sendJson(res, error.status || 400, { error: error.message })
      );
    return true;
  }

  if (
    req.method === 'GET' &&
    pathname.startsWith('/api/reports/') &&
    pathname !== '/api/reports/read'
  ) {
    const reportId = decodeURIComponent(
      pathname.slice('/api/reports/'.length)
    );
    for (const ticket of ticketService.list()) {
      const report = (ticket.reports || []).find(
        (item) => item.id === reportId
      );
      if (!report) continue;
      sendJson(res, 200, {
        ok: true,
        report: {
          ...report,
          scope:
            report.scope ||
            (report.actor?.role === 'task' ? 'task' : 'ticket'),
          taskId: report.taskId || report.actor?.taskId || '',
          excerpt: report.excerpt || reportExcerpt(report.summary),
          managerId: ticket.managerId,
          ticketId: ticket.id,
          ticketKey: ticket.key,
          ticketTitle: ticket.title,
          ticketStatus: ticket.status,
        },
      });
      return true;
    }
    sendJson(res, 404, { error: 'report not found' });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/reports') {
    const managerId = String(url.searchParams.get('managerId') || '');
    const summary = url.searchParams.get('summary') === '1';
    const limit = Math.max(
      1,
      Math.min(200, Number(url.searchParams.get('limit')) || 60)
    );
    const reports = [];
    for (const ticket of ticketService.list(managerId)) {
      for (const report of ticket.reports || []) {
        reports.push({
          ...report,
          ...(summary ? { summary: undefined, note: undefined } : {}),
          scope: report.scope || (report.actor?.role === 'task' ? 'task' : 'ticket'),
          taskId: report.taskId || report.actor?.taskId || '',
          excerpt:
            report.excerpt ||
            (summary
              ? String(report.summary || '').slice(0, 180)
              : reportExcerpt(report.summary)),
          managerId: ticket.managerId,
          ticketId: ticket.id,
          ticketKey: ticket.key,
          ticketTitle: ticket.title,
          ticketStatus: ticket.status,
        });
      }
    }
    reports.sort((left, right) => (right.at || 0) - (left.at || 0));
    sendJson(res, 200, { ok: true, reports: reports.slice(0, limit) });
    return true;
  }

  if (
    req.method === 'GET' &&
    pathname.startsWith('/api/tickets/detail/')
  ) {
    const ticketId = decodeURIComponent(
      pathname.slice('/api/tickets/detail/'.length)
    );
    const ticket = ticketService.get(ticketId);
    if (!ticket) {
      sendJson(res, 404, { error: 'ticket not found' });
      return true;
    }
    const summary = url.searchParams.get('summary') === '1';
    const reports = (ticket.reports || []).map((report) => ({
      ...report,
      ...(summary ? { summary: undefined, note: undefined } : {}),
      scope: report.scope || (report.actor?.role === 'task' ? 'task' : 'ticket'),
      taskId: report.taskId || report.actor?.taskId || '',
      excerpt:
        report.excerpt ||
        (summary
          ? String(report.summary || '').slice(0, 180)
          : reportExcerpt(report.summary)),
    }));
    const tasks = (ticket.tasks || []).map((task) => {
      if (!summary) return task;
      const { prompt, acceptance, ...rest } = task;
      return rest;
    });
    sendJson(res, 200, {
      ok: true,
      ticket: { ...ticket, reports, tasks },
    });
    return true;
  }

  if (
    req.method === 'DELETE' &&
    pathname.startsWith('/api/tickets/') &&
    !pathname.startsWith('/api/tickets/detail/')
  ) {
    const ticketId = decodeURIComponent(
      pathname.slice('/api/tickets/'.length)
    ).replace(/\/+$/, '');
    if (!ticketId) {
      sendJson(res, 400, { error: 'ticketId is required' });
      return true;
    }
    try {
      const result = ticketService.deleteTicket(ticketId);
      sendJson(res, 200, result);
    } catch (error) {
      sendJson(res, 404, { error: error.message });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/tickets/retry') {
    readJson(req)
      .then((body) => {
        const ticketId = String(body?.ticketId || '').trim();
        const sessionId = String(body?.sessionId || '').trim();
        const ticket = ticketService.retry(ticketId, sessionId, {
          note: String(body?.note || ''),
        });
        sendJson(res, 200, { ok: true, ticket });
      })
      .catch((error) => sendJson(res, 400, { error: error.message }));
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/tickets/continue') {
    readJson(req)
      .then((body) => {
        const ticketId = String(body?.ticketId || '').trim();
        const taskId = String(body?.taskId || '').trim();
        const message = String(body?.text || '').trim();
        const result = ticketService.continueTicket(ticketId, {
          text: message,
          taskId,
        });
        if (!result?.ok) {
          sendJson(
            res,
            result?.notFound ? 404 : result?.busy ? 409 : 400,
            { error: result?.error || 'continue failed', busy: result?.busy === true }
          );
          return;
        }
        sendJson(res, 200, result);
      })
      .catch((error) => sendJson(res, 400, { error: error.message }));
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/archive') {
    const sessionId = String(url.searchParams.get('sessionId') || '');
    const session = sessionId ? store.getSession(sessionId) : null;
    if (!session) {
      sendJson(res, 404, { error: 'session not found' });
      return true;
    }
    const ids = store.sessionSubtreeIds(sessionId);
    const idSet = new Set(ids);
    const chats = store.loadChats();
    const subagents = chats.sessions
      .filter(
        (item) =>
          item.id !== sessionId &&
          item.subagent &&
          item.archivedAt &&
          idSet.has(item.id)
      )
      .map((item) => {
        const lastAgent = [...item.msgs]
          .reverse()
          .find((msg) => msg.role === 'Agent');
        return {
          id: item.id,
          title: item.title,
          parentSessionId: item.parentSessionId || null,
          archivedAt: item.archivedAt,
          status: item.archivedStatus || 'done',
          messages: item.msgs.length,
          preview: String(lastAgent?.text || '').slice(0, 500),
        };
      })
      .sort((left, right) => (right.archivedAt || 0) - (left.archivedAt || 0));
    sendJson(res, 200, {
      session: { id: session.id, title: session.title },
      subagents,
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/background/events') {
    openBackgroundEventStream(req, res);
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/runs') {
    sendJson(res, 200, { runs: store.listActiveRuns() });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/runs/active') {
    const sessionId = String(url.searchParams.get('sessionId') || '');
    if (!sessionId) {
      sendJson(res, 400, { error: 'sessionId is required' });
      return true;
    }
    sendJson(res, 200, {
      runId: runner.activeRunForSession(sessionId) || null,
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/events') {
    const sessionId = String(url.searchParams.get('sessionId') || '');
    if (!sessionId) {
      sendJson(res, 400, { error: 'sessionId is required' });
      return true;
    }
    const after =
      Number(url.searchParams.get('after')) ||
      Number(req.headers['last-event-id']) ||
      0;
    openEventStream(req, res, sessionId, after);
    return true;
  }

  return false;
}

function openEventStream(req, res, sessionId, after) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': connected\n\n');

  let lastSeq = Number(after) || 0;
  let replaying = true;
  let closed = false;
  const buffered = [];

  const sendEvent = (event) => {
    if (closed) return;
    if (!event.live && event.seq <= lastSeq) return;
    // 重放历史事件时，已经处理过或随进程重启丢失的审批不再弹出。
    if (
      event.type === 'tool.approval' &&
      !runner.isApprovalPending(event.payload?.id)
    ) {
      return;
    }
    const data = {
      ...(event.live ? {} : { seq: event.seq }),
      type: event.type,
      requestId: event.runId,
      ...event.payload,
    };
    if (event.live) {
      res.write(`data: ${JSON.stringify(data)}\n\n`);
      return;
    }
    res.write(`id: ${event.seq}\n`);
    res.write(`data: ${JSON.stringify(data)}\n\n`);
    lastSeq = event.seq;
  };

  const unsubscribe = runner.subscribe(sessionId, (event) => {
    if (replaying) {
      buffered.push(event);
      return;
    }
    sendEvent(event);
  });

  try {
    for (const event of store.listEvents(sessionId, lastSeq)) {
      sendEvent(event);
    }
  } catch (error) {
    console.error('event replay failed', error);
  }
  replaying = false;
  for (const event of buffered) sendEvent(event);

  const heartbeat = setInterval(() => {
    if (!closed) res.write(': ping\n\n');
  }, 15000);

  req.on('close', () => {
    closed = true;
    clearInterval(heartbeat);
    unsubscribe();
    res.end();
  });
}

function openBackgroundEventStream(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': connected\n\n');

  let closed = false;
  const send = (event) => {
    if (closed) return;
    res.write(
      `data: ${JSON.stringify({
        type: event.type,
        ...event.payload,
      })}\n\n`
    );
  };
  const unsubscribe = runner.subscribeBackground(send);
  const heartbeat = setInterval(() => {
    if (!closed) res.write(': ping\n\n');
  }, 15000);

  req.on('close', () => {
    closed = true;
    clearInterval(heartbeat);
    unsubscribe();
    res.end();
  });
}

function openMcpEventStream(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': connected\n\n');

  let closed = false;
  const send = (event) => {
    if (closed) return;
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };
  send({ type: 'state', state: mcpManager.getState() });
  const unsubscribe = mcpManager.subscribe(send);

  const heartbeat = setInterval(() => {
    if (!closed) res.write(': ping\n\n');
  }, 15000);

  req.on('close', () => {
    closed = true;
    clearInterval(heartbeat);
    unsubscribe();
    res.end();
  });
}

function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405);
    res.end();
    return;
  }

  let pathname = url.pathname;
  try {
    pathname = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('bad path');
    return;
  }
  let filePath = null;

  if (STATIC_FILES.has(pathname)) {
    filePath = path.join(STATIC_DIR, STATIC_FILES.get(pathname));
  } else if (pathname.startsWith('/assets/')) {
    const relative = pathname.slice('/assets/'.length);
    const candidate = path.resolve(ASSETS_DIR, relative);
    if (candidate.startsWith(`${ASSETS_DIR}${path.sep}`)) {
      filePath = candidate;
    }
  } else if (pathname.startsWith('/vendor/')) {
    const vendorRoot = path.join(STATIC_DIR, 'vendor');
    const relative = pathname.slice('/vendor/'.length);
    const candidate = path.resolve(vendorRoot, relative);
    if (candidate.startsWith(`${vendorRoot}${path.sep}`)) {
      filePath = candidate;
    }
  }

  if (!filePath) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found');
    return;
  }

  fs.stat(filePath, (statError, stat) => {
    if (statError || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const etag = `W/"${stat.size.toString(16)}-${Math.trunc(
      stat.mtimeMs
    ).toString(16)}"`;
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-store' : 'no-cache',
      ETag: etag,
      'Last-Modified': stat.mtime.toUTCString(),
      'X-Content-Type-Options': 'nosniff',
    };
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    fs.readFile(filePath, (error, data) => {
      if (error) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('not found');
        return;
      }
      headers['Content-Length'] = data.length;
      res.writeHead(200, headers);
      if (req.method === 'HEAD') res.end();
      else res.end(data);
    });
  });
}

function makeServer({ auth = null } = {}) {
  return http.createServer((req, res) => {
    if (auth && !authorized(req, auth)) {
      res.writeHead(401, {
        'WWW-Authenticate': 'Basic realm="YAH", charset="UTF-8"',
        'Content-Type': 'text/plain; charset=utf-8',
      });
      res.end('authentication required');
      return;
    }

    let url;
    try {
      url = new URL(req.url, `http://${HOST}`);
    } catch {
      sendJson(res, 400, { error: 'bad url' });
      return;
    }

    if (url.pathname.startsWith('/api/')) {
      if (handleApi(req, res, url)) return;
      sendJson(res, 404, { error: 'not found' });
      return;
    }

    serveStatic(req, res, url);
  });
}

let remoteServer = null;
let lanServer = null;
const localServer = makeServer();

function startRemote() {
  if (!REMOTE_PASSWORD) {
    console.log('YAH remote disabled (set YAH_REMOTE_PASSWORD to enable)');
    return;
  }
  remoteServer = makeServer({
    auth: { user: REMOTE_USER, password: REMOTE_PASSWORD },
  });
  remoteServer.on('error', (error) => {
    console.error('remote server error', error);
  });
  remoteServer.listen(REMOTE_PORT, HOST, () => {
    console.log(`YAH remote: http://${HOST}:${REMOTE_PORT}`);
  });
}

function startLan() {
  if (!LAN_ENABLED) {
    console.log('YAH LAN disabled (YAH_LAN=0)');
    return;
  }
  lanServer = makeServer({
    auth: { user: LAN_USER, password: LAN_PASSWORD },
  });
  lanServer.on('error', (error) => {
    console.error('LAN server error', error);
  });
  lanServer.listen(LAN_PORT, LAN_HOST, () => {
    console.log(`YAH LAN: http://${LAN_HOST}:${LAN_PORT}`);
  });
}

localServer.on('error', (error) => {
  console.error('local server error', error);
  process.exitCode = 1;
});

localServer.listen(LOCAL_PORT, HOST, () => {
  store.init({
    getPath: (name) => (name === 'userData' ? DATA_DIR : APP_DATA),
  });
  store.loadChats();
  const interruptedRuns = store.interruptRuns();
  store.archiveUnfinishedSubagents();
  try {
    const cleaned = store.cleanupOrphans();
    const orphanIds = new Set([
      ...(Array.isArray(cleaned.workSessionIds) ? cleaned.workSessionIds : []),
      ...(Array.isArray(cleaned.systemNodeIds) ? cleaned.systemNodeIds : []),
    ]);
    if (orphanIds.size > 0) {
      const canvas = canvasStore.state();
      for (const id of orphanIds) delete canvas.nodes[id];
      canvasStore.save(canvas);
      console.log(
        `cleaned ${cleaned.workSessionIds.length} orphan sessions and ${cleaned.systemNodeIds.length} orphan system nodes`
      );
    }
  } catch (error) {
    console.error('cleanup orphans failed', error);
  }
  setTimeout(() => scheduleEnsureChatGitRepos(store.loadChats({ summary: true })), 1000);
  systemNodeService.start();
  ticketService.start({ interruptedRuns });
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(PID_FILE, String(process.pid), 'utf8');
  pidWritten = true;
  mcpManager.start();
  console.log(`YAH local: http://${HOST}:${LOCAL_PORT}`);
  startRemote();
  startLan();
});

function shutdown() {
  systemNodeService.stop();
  ticketService.stop();
  mcpManager.closeAll();
  try {
    if (remoteServer) remoteServer.close();
  } catch {
    /* ignore */
  }
  try {
    if (lanServer) lanServer.close();
  } catch {
    /* ignore */
  }
  try {
    localServer.close();
  } catch {
    /* ignore */
  }
  store.close();
  if (pidWritten) {
    try {
      fs.unlinkSync(PID_FILE);
    } catch {
      /* ignore */
    }
  }
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('exit', () => {
  if (!pidWritten) return;
  try {
    fs.unlinkSync(PID_FILE);
  } catch {
    /* ignore */
  }
});
