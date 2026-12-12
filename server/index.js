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
const worknodeTools = require('../src/tools/worknode');
const { createCanvasStore } = require('../src/canvas-store');
const runner = require('./runner');
const llm = require('./llm');
const usage = require('./usage');
const { McpManager } = require('./mcp/manager');
const { createSkillService } = require('./skills');
const { loadAgents, getAgent } = require('./agents');
const { createSystemNodeService } = require('./system-nodes');
const { createTicketService, reportExcerpt } = require('./tickets');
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

function ensureChatGitRepos(chats) {
  const directories = new Set();
  for (const project of chats?.projects || []) {
    for (const directory of project.directories || []) {
      directories.add(directory);
    }
  }
  for (const session of chats?.sessions || []) {
    if (session.nodeRole !== 'manager') continue;
    for (const directory of session.nodeConfig?.directories || []) {
      directories.add(directory);
    }
  }
  ensureYahDirs([...directories]);
  gitWorktrees.ensureRepositories([...directories]);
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
  createWorkNode: (manager, options) =>
    worknodeTools.createManagedWorkNode(manager, options),
  createEngineer: (manager, index) =>
    worknodeTools.createGroupEngineer(manager, index),
  closeEngineer: (manager, id) =>
    worknodeTools.worknodeClose({ id }, { sessionId: manager.id }),
  ensureWorktree: (manager, session) =>
    worknodeTools.ensureSessionWorktree(manager, session),
  prepareTestWorktree: gitWorktrees.prepareTestWorktree,
  commitWorktree: gitWorktrees.commitWorktree,
  branchSummary: gitWorktrees.branchSummary,
  getAgent: (agentId) => getAgent(agentId),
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
  mergeTaskBranches: gitWorktrees.mergeBranches,
  prepareWorktree: gitWorktrees.prepareWorktree,
  branchSummary: gitWorktrees.branchSummary,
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
  ['/mountain-nav.js', 'mountain-nav.js'],
  ['/renderer.js', 'renderer.js'],
  ['/mcp-ui.js', 'mcp-ui.js'],
  ['/tickets.html', 'tickets.html'],
  ['/ticket.html', 'ticket.html'],
  ['/tasks.html', 'tasks.html'],
  ['/tasks-window.js', 'tasks-window.js'],
  ['/tickets.css', 'tickets.css'],
  ['/tickets-window.js', 'tickets-window.js'],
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
    sessionModels: {},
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
        next.sessionModels = {};
        store.saveSettings(next);
        sendJson(res, 200, settingsView());
      })
      .catch((error) =>
        sendJson(res, error.status || 400, { error: error.message })
      );
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/llm-config') {
    try {
      sendJson(res, 200, llm.view());
    } catch (error) {
      sendJson(res, 500, {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    return true;
  }

  if (req.method === 'PUT' && pathname === '/api/llm-config') {
    readJson(req)
      .then((body) => sendJson(res, 200, llm.save(body)))
      .catch((error) =>
        sendJson(res, error.status || 400, {
          ok: false,
          error: error.message,
        })
      );
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/chats') {
    const chats = store.loadChats();
    for (const session of chats.sessions) {
      ensureAgentsMd(session, chats);
    }
    const focusId = String(url.searchParams.get('focus') || '').trim();
    const focusApplied =
      Boolean(focusId) &&
      chats.sessions.some((session) => session.id === focusId);
    if (focusApplied) {
      for (const session of chats.sessions) {
        if (session.id === focusId) continue;
        session.msgs = [];
      }
    }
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
        setTimeout(() => ensureChatGitRepos(store.loadChats()), 50);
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

  if (req.method === 'POST' && pathname === '/api/skills/resolve') {
    readJson(req)
      .then(async (body) => {
        const sessionId = String(body?.sessionId || '');
        const allowed = sessionAllowedSkills(sessionId);
        const requested = Array.isArray(body?.skills)
          ? body.skills.filter((skill) => {
              if (!allowed) return true;
              const id = String(skill?.id || '');
              return (
                id.startsWith('system:') ||
                allowed.includes(id)
              );
            })
          : [];
        const result = await skillService.resolveMany(
          requested,
          sessionMcpDisabled(sessionId)
        );
        sendJson(res, 200, { ok: true, ...result });
      })
      .catch((error) => sendJson(res, 400, { error: error.message }));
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
    sendJson(res, 200, { nodes: systemNodeService.list(managerId) });
    return true;
  }

  if (req.method === 'GET' && pathname.startsWith('/api/system-nodes/')) {
    const nodeId = decodeURIComponent(
      pathname.slice('/api/system-nodes/'.length)
    );
    const node = systemNodeService
      .list()
      .find((item) => item.id === nodeId);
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

  if (req.method === 'POST' && pathname === '/api/agents') {
    sendJson(res, 403, { error: 'agent profiles are read-only' });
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

  if (req.method === 'POST' && pathname === '/api/mcp/reload') {
    mcpManager
      .reload()
      .then((state) => sendJson(res, 200, state))
      .catch((error) => sendJson(res, 400, { error: error.message }));
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/mcp/servers') {
    readJson(req)
      .then((body) => {
        if (typeof body?.json === 'string' && body.json.trim()) {
          sendJson(res, 200, mcpManager.importServers(body.json));
          return;
        }
        const input = body?.server && typeof body.server === 'object'
          ? body.server
          : body;
        sendJson(res, 200, mcpManager.addServer(input));
      })
      .catch((error) => sendJson(res, error.status || 400, { error: error.message }));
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
      systemNodes = systemNodes.map((node) => {
        const payload = node.payload || {};
        return {
          ...node,
          payload: {
            ...payload,
            steps: [],
            humanReport: undefined,
            reportMarkdown: undefined,
          },
        };
      });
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
      sendJson(res, 200, readGitGraph(directories));
    } catch (error) {
      sendJson(res, 500, { error: error.message });
    }
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/tasks') {
    const managerId = String(url.searchParams.get('managerId') || '');
    const tasks = [];
    for (const ticket of ticketService.list(managerId)) {
      for (const task of ticket.tasks || []) {
        tasks.push({
          id: task.id,
          ticketId: ticket.id,
          ticketKey: ticket.key,
          ticketTitle: ticket.title,
          ticketStatus: ticket.status,
          title: task.title,
          status: task.status,
          agentId: task.agentId,
          agentName: task.agentName,
          sessionId: task.sessionId,
          prompt: task.prompt,
          acceptance: task.acceptance,
          reason: task.reason,
          result: task.result,
          branches: Array.isArray(task.branches) ? task.branches : [],
          directories: Array.isArray(task.directories) ? task.directories : [],
          reports: (ticket.reports || [])
            .filter((report) => {
              const scope =
                report.scope ||
                (report.actor?.role === 'task' ? 'task' : 'ticket');
              return (
                scope === 'task' &&
                (report.taskId === task.id ||
                  report.actor?.sessionId === task.sessionId)
              );
            })
            .map((report) => ({
              ...report,
              scope: 'task',
              excerpt: report.excerpt || reportExcerpt(report.summary),
            })),
          runs: Array.isArray(task.runs) ? task.runs.length : 0,
          createdAt: task.createdAt,
          updatedAt: task.updatedAt,
          startedAt: task.startedAt,
          doneAt: task.doneAt,
        });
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
    const tickets = ticketService.list(managerId).map((ticket) => ({
      id: ticket.id,
      key: ticket.key,
      title: ticket.title,
      titlePending: ticket.titlePending === true,
      description: ticket.description,
      acceptance: ticket.acceptance,
      status: ticket.status,
      progress: ticket.progress,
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
      updatedAt: ticket.updatedAt,
    }));
    sendJson(res, 200, { ok: true, tickets });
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

  if (req.method === 'GET' && pathname === '/api/reports') {
    const managerId = String(url.searchParams.get('managerId') || '');
    const limit = Math.max(
      1,
      Math.min(200, Number(url.searchParams.get('limit')) || 60)
    );
    const reports = [];
    for (const ticket of ticketService.list(managerId)) {
      for (const report of ticket.reports || []) {
        reports.push({
          ...report,
          scope: report.scope || (report.actor?.role === 'task' ? 'task' : 'ticket'),
          taskId: report.taskId || report.actor?.taskId || '',
          excerpt: report.excerpt || reportExcerpt(report.summary),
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
    const reports = (ticket.reports || []).map((report) => ({
      ...report,
      scope: report.scope || (report.actor?.role === 'task' ? 'task' : 'ticket'),
      taskId: report.taskId || report.actor?.taskId || '',
      excerpt: report.excerpt || reportExcerpt(report.summary),
    }));
    sendJson(res, 200, { ok: true, ticket: { ...ticket, reports } });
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
    const jobs = store.listArchivedJobs(ids);
    sendJson(res, 200, {
      session: { id: session.id, title: session.title },
      subagents,
      jobs,
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/archive/job') {
    const sessionId = String(url.searchParams.get('sessionId') || '');
    const jobId = String(url.searchParams.get('id') || '');
    const session = sessionId ? store.getSession(sessionId) : null;
    if (!session) {
      sendJson(res, 404, { error: 'session not found' });
      return true;
    }
    const job = jobId ? store.getArchivedJob(jobId) : null;
    if (!job || !store.sessionSubtreeIds(sessionId).includes(job.sessionId)) {
      sendJson(res, 404, { error: 'archived task not found' });
      return true;
    }
    sendJson(res, 200, { job });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/background/events') {
    openBackgroundEventStream(req, res);
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/background') {
    const sessionId = String(url.searchParams.get('sessionId') || '');
    let projectId = String(url.searchParams.get('projectId') || '');
    if (!projectId && sessionId) {
      projectId = store.getSessionMeta(sessionId)?.projectId || '';
    }
    sendJson(res, 200, { jobs: processTools.listJobs(projectId) });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/background/stop') {
    readJson(req)
      .then((body) => {
        const sessionId = String(body?.sessionId || '');
        let projectId = String(body?.projectId || '');
        if (!projectId && sessionId) {
          projectId = store.getSessionMeta(sessionId)?.projectId || '';
        }
        if (!projectId) {
          sendJson(res, 400, { error: 'projectId is required' });
          return;
        }
        const job = processTools.cancelJob(body?.id, projectId);
        if (!job) {
          sendJson(res, 404, { error: 'background task not found' });
          return;
        }
        sendJson(res, 200, { ok: true, job: processTools.jobSummary(job) });
      })
      .catch((error) =>
        sendJson(res, error.status || 400, { error: error.message })
      );
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/background/stop-project') {
    readJson(req)
      .then((body) => {
        const projectId = String(body?.projectId || '').trim();
        if (!projectId) {
          sendJson(res, 400, { error: 'projectId is required' });
          return;
        }
        const cancelled = processTools.forgetJobsForProject(projectId);
        sendJson(res, 200, { ok: true, cancelled });
      })
      .catch((error) =>
        sendJson(res, error.status || 400, { error: error.message })
      );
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

  if (req.method === 'GET' && pathname === '/api/events/last') {
    const sessionId = String(url.searchParams.get('sessionId') || '');
    if (!sessionId) {
      sendJson(res, 400, { error: 'sessionId is required' });
      return true;
    }
    sendJson(res, 200, { seq: store.lastEventSeq(sessionId) });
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

  fs.readFile(filePath, (error, data) => {
    if (error) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-store' : 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') res.end();
    else res.end(data);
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
  store.interruptRuns();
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
  setTimeout(() => ensureChatGitRepos(store.loadChats()), 1000);
  systemNodeService.start();
  ticketService.start();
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
