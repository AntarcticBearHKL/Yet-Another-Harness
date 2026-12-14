'use strict';

const canvasDom = {
  overlay: document.getElementById('canvas'),
  stage: document.getElementById('canvas-stage'),
  grid: document.getElementById('canvas-grid'),
  world: document.getElementById('canvas-world'),
  zoomLayer: document.getElementById('canvas-zoom'),
  nodes: document.getElementById('canvas-nodes'),
  marquee: document.getElementById('canvas-marquee'),
  empty: document.getElementById('canvas-empty'),
  zoomIndicator: document.getElementById('canvas-zoom-indicator'),
};

const CANVAS_GROUP_WIDTH = 300;
const CANVAS_GROUP_HEIGHT = 120;
const CANVAS_MANAGER_LEFT_WIDTH = 200;
const CANVAS_MANAGER_RIGHT_WIDTH = 240;
// The group is one solid frame; 1px keeps the columns inside its border.
const CANVAS_MANAGER_GROUP_PADDING = 1;
const CANVAS_MANAGER_COLUMN_GAP = 32;
const CANVAS_MANAGER_COLUMNS = 3;
const CANVAS_MANAGER_COLUMN_LABELS = {
  left: '团队',
  middle: '面板',
  right: '交互',
};
const CANVAS_GROUP_DRAG_GAP = 16;
const CANVAS_DRAG_STEP = 12;
const CANVAS_MIN_ZOOM = 0.2;
const CANVAS_MAX_ZOOM = 3;

function canvasWorkspaceMode() {
  return Boolean(state?.homeWindow);
}
const CANVAS_MANAGER_ICON =
  '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8"/><circle cx="12" cy="12" r="2.6"/>';

const canvasState = {
  open: false,
  loaded: false,
  loading: false,
  view: { x: 0, y: 0, k: 1 },
  nodes: {},
  systemNodes: [],
  visibleIds: new Set(),
  selectedId: null,
  selectedChildId: null,
  selectedIds: new Set(),
  groupDrag: null,
  marquee: null,
  pan: null,
  running: new Set(),
  runsTimer: null,
  runsRequest: 0,
  runsDirty: false,
  pendingWorknodes: false,
  pendingReload: false,
  displaySignature: '',
  systemNodesTimer: null,
  worknodesTimer: null,
  saveInFlight: false,
  saveTimer: null,
  zoomTimer: null,
  request: 0,
  reloadRequest: 0,
  suppressClick: false,
  workspaceProjectId: null,
  workspaceTicketId: null,
  workspaceTaskId: null,
  workspaceDetailTab: 'overview',
  workspaceTabMotion: '',
  homeTicketId: null,
  workspacePage: 'interactions',
  workspaceContext: null,
  workspacePages: new Map(),
  workspaceComposers: new Map(),
  inlineChatSessionId: null,
  inlineDetailOpen: false,
  inlineHost: null,
  inlineFrames: [],
  inlineActiveFrame: null,
  inlineEmpty: null,
};

function canvasNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function canvasClamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function canvasNormalizeView(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    x: canvasNumber(source.x, 0),
    y: canvasNumber(source.y, 0),
    k: canvasClamp(canvasNumber(source.k, 1), CANVAS_MIN_ZOOM, CANVAS_MAX_ZOOM),
  };
}

function canvasAgentName(session) {
  const agent = state.agents.find(
    (item) => item.id === (session?.agentId || DEFAULT_AGENT_ID)
  );
  return agent?.name || session?.agentId || 'Build';
}

/* ------------------------------- 分组模型 ------------------------------- */

function canvasGroupIndex() {
  const sessions = Array.isArray(state.sessions)
    ? state.sessions.filter((session) => !session.archivedAt)
    : [];
  const byId = new Map(sessions.map((session) => [session.id, session]));
  let dirty = false;
  for (const session of sessions) {
    if (session.parentSessionId) continue;
    const storedParent = canvasState.nodes[session.id]?.parentSessionId;
    if (storedParent && byId.has(storedParent)) {
      session.parentSessionId = storedParent;
      continue;
    }
    if (!session.subagent) continue;
    const index = sessions.indexOf(session);
    for (let i = index - 1; i >= 0; i -= 1) {
      if (!sessions[i].subagent) {
        session.parentSessionId = sessions[i].id;
        dirty = true;
        break;
      }
    }
  }
  const rootFor = (session) => {
    let current = session;
    const seen = new Set();
    while (
      current?.parentSessionId &&
      byId.has(current.parentSessionId) &&
      !seen.has(current.id)
    ) {
      seen.add(current.id);
      current = byId.get(current.parentSessionId);
    }
    return current || session;
  };
  const roots = [];
  const childrenByRoot = new Map();
  for (const session of sessions) {
    const root = rootFor(session);
    if (root.id === session.id) {
      roots.push(session);
    } else {
      let list = childrenByRoot.get(root.id);
      if (!list) {
        list = [];
        childrenByRoot.set(root.id, list);
      }
      list.push(session);
    }
  }
  return { sessions, roots, childrenByRoot, rootFor, dirty };
}

function ensureCanvasGroups() {
  const index = canvasGroupIndex();
  const { sessions, roots } = index;
  const ids = new Set(sessions.map((session) => session.id));
  const managerIds = new Set(
    sessions
      .filter((session) => session.nodeRole === 'manager')
      .map((session) => session.id)
  );
  let dirty = index.dirty;
  for (const id of Object.keys(canvasState.nodes)) {
    const isSession = ids.has(id);
    const isSystemNode = canvasState.systemNodes.some(
      (node) =>
        node.id === id &&
        node.status !== 'archived' &&
        node.status !== 'closed' &&
        managerIds.has(node.managerId)
    );
    if (!isSession && !isSystemNode) {
      delete canvasState.nodes[id];
      dirty = true;
    }
  }
  for (const session of sessions) {
    if (!session.parentSessionId) continue;
    let node = canvasState.nodes[session.id];
    if (!node) {
      node = canvasState.nodes[session.id] = {
        x: 0,
        y: 0,
        width: CANVAS_GROUP_WIDTH,
        height: CANVAS_GROUP_HEIGHT,
        parentSessionId: session.parentSessionId,
      };
      dirty = true;
    } else if (node.parentSessionId !== session.parentSessionId) {
      node.parentSessionId = session.parentSessionId;
      dirty = true;
    }
  }
  let rootIndex = 0;
  for (const root of roots) {
    let node = canvasState.nodes[root.id];
    if (!node) {
      const col = rootIndex % 3;
      const row = Math.floor(rootIndex / 3);
      node = canvasState.nodes[root.id] = {
        x: 80 + col * 480,
        y: 80 + row * 360,
        width: CANVAS_GROUP_WIDTH,
        height: CANVAS_GROUP_HEIGHT,
        parentSessionId: null,
      };
      dirty = true;
    } else if (node.parentSessionId) {
      node.parentSessionId = null;
      dirty = true;
    }
    rootIndex += 1;
  }
  if (dirty) scheduleCanvasSave();
  return index;
}

function canvasGroupSessionIds(rootId) {
  const index = canvasGroupIndex();
  return index.sessions
    .filter((session) => index.rootFor(session).id === rootId)
    .map((session) => session.id);
}

function renderCanvasMarquee(marquee) {
  if (!canvasDom.marquee) return;
  const left = Math.min(marquee.startX, marquee.currentX);
  const top = Math.min(marquee.startY, marquee.currentY);
  const width = Math.abs(marquee.currentX - marquee.startX);
  const height = Math.abs(marquee.currentY - marquee.startY);
  canvasDom.marquee.style.left = `${left}px`;
  canvasDom.marquee.style.top = `${top}px`;
  canvasDom.marquee.style.width = `${width}px`;
  canvasDom.marquee.style.height = `${height}px`;
  canvasDom.marquee.classList.remove('hidden');
}

function updateCanvasMarqueeSelection(marquee) {
  if (!canvasDom.stage) return;
  const stageRect = canvasDom.stage.getBoundingClientRect();
  const left = stageRect.left + Math.min(marquee.startX, marquee.currentX);
  const top = stageRect.top + Math.min(marquee.startY, marquee.currentY);
  const right = stageRect.left + Math.max(marquee.startX, marquee.currentX);
  const bottom = stageRect.top + Math.max(marquee.startY, marquee.currentY);
  const selected = new Set(marquee.additive ? marquee.base : []);
  for (const group of canvasDom.nodes.querySelectorAll('.canvas-group')) {
    const rect = group.getBoundingClientRect();
    const intersects =
      rect.left < right &&
      rect.right > left &&
      rect.top < bottom &&
      rect.bottom > top;
    if (intersects && group.dataset.sessionId) {
      selected.add(group.dataset.sessionId);
    }
  }
  canvasState.selectedIds = selected;
  canvasState.selectedId = selected.size === 1 ? [...selected][0] : null;
  canvasState.selectedChildId = null;
  canvasApplySelection();
}

function startCanvasMarquee(event) {
  if (!canvasDom.stage) return;
  const rect = canvasDom.stage.getBoundingClientRect();
  const startX = event.clientX - rect.left;
  const startY = event.clientY - rect.top;
  canvasState.marquee = {
    startX,
    startY,
    currentX: startX,
    currentY: startY,
    moved: false,
    pointerId: event.pointerId,
    additive: event.shiftKey,
    base: event.shiftKey ? new Set(canvasState.selectedIds) : new Set(),
  };
  if (!event.shiftKey) canvasClearSelection();
  canvasDom.stage.classList.add('marquee');
  try {
    canvasDom.stage.setPointerCapture(event.pointerId);
  } catch {
    /* ignore */
  }
  event.preventDefault();
}

function updateCanvasMarquee(event) {
  const marquee = canvasState.marquee;
  if (!marquee || !canvasDom.stage) return;
  const rect = canvasDom.stage.getBoundingClientRect();
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;
  if (
    !marquee.moved &&
    Math.abs(x - marquee.startX) + Math.abs(y - marquee.startY) < 3
  ) {
    return;
  }
  marquee.moved = true;
  marquee.currentX = x;
  marquee.currentY = y;
  renderCanvasMarquee(marquee);
  updateCanvasMarqueeSelection(marquee);
  event.preventDefault();
}

function finishCanvasMarquee() {
  const marquee = canvasState.marquee;
  if (!marquee) return;
  if (marquee.moved) {
    canvasState.suppressClick = true;
    setTimeout(() => {
      canvasState.suppressClick = false;
    }, 80);
  }
  canvasState.marquee = null;
  canvasDom.marquee?.classList.add('hidden');
  canvasDom.stage?.classList.remove('marquee');
  try {
    canvasDom.stage?.releasePointerCapture(marquee.pointerId);
  } catch {
    /* ignore */
  }
}

async function loadCanvasRuns() {
  if (!canvasOverlayOpen() || canvasWorkspaceMode()) return;
  const request = ++canvasState.runsRequest;
  try {
    const data = await api.loadActiveRuns();
    if (request !== canvasState.runsRequest) return;
    const next = new Set(
      (Array.isArray(data?.runs) ? data.runs : [])
        .map((run) => String(run?.sessionId || ''))
        .filter(Boolean)
    );
    const changed =
      next.size !== canvasState.running.size ||
      [...next].some((id) => !canvasState.running.has(id));
    canvasState.running = next;
    if (changed) canvasState.runsDirty = true;
    if (
      canvasState.runsDirty &&
      canvasOverlayOpen() &&
      !canvasState.groupDrag &&
      !canvasState.marquee
    ) {
      canvasState.runsDirty = false;
      renderCanvas();
    }
  } catch {
    /* ignore polling failures */
  }
}

function scheduleCanvasRunsPoll() {
  if (!canvasOverlayOpen() || canvasWorkspaceMode()) return;
  if (canvasState.runsTimer) return;
  canvasState.runsTimer = setTimeout(async () => {
    canvasState.runsTimer = null;
    if (!canvasOverlayOpen()) return;
    if (!document.hidden) await loadCanvasRuns();
    scheduleCanvasRunsPoll();
  }, 1500);
}

/* -------------------------------- 组渲染 -------------------------------- */

function buildCanvasChild(child, root) {
  const childEl = el('div', 'canvas-child');
  childEl.dataset.sessionId = child.id;
  if (
    canvasState.selectedIds.size <= 1 &&
    canvasState.selectedChildId === child.id
  ) {
    childEl.classList.add('selected');
  }
  childEl.append(
    el('span', 'canvas-child-title', child.title || '未命名对话')
  );
  const arrow = el('span', 'canvas-child-arrow');
  arrow.setAttribute('aria-hidden', 'true');
  arrow.innerHTML =
    '<svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>';
  childEl.append(arrow);
  childEl.title = child.title || '未命名对话';

  childEl.addEventListener('click', (event) => {
    event.stopPropagation();
    if (canvasState.suppressClick) {
      canvasState.suppressClick = false;
      return;
    }
    if (canvasWorkspaceMode()) {
      openCanvasSession(child.id);
      return;
    }
    if (event.shiftKey) {
      canvasToggleGroupSelection(root.id);
      return;
    }
    canvasSelectGroup(root.id, child.id);
  });
  childEl.addEventListener('dblclick', (event) => {
    event.preventDefault();
    event.stopPropagation();
    openCanvasSession(child.id);
  });
  childEl.addEventListener('contextmenu', (event) => {
    event.preventDefault();
  });
  return childEl;
}

function buildCanvasColumn(title, rows) {
  const column = el('section', 'canvas-column');
  const head = el('div', 'canvas-column-head');
  head.append(el('span', 'canvas-column-title', title));
  const list = el('div', 'canvas-column-list');
  if (rows.length > 0) {
    rows.forEach((row) => list.append(row));
  } else {
    list.append(el('div', 'canvas-column-empty', '无'));
  }
  column.append(head, list);
  return column;
}

function canvasManagerTeam(manager, sessions = state.sessions) {
  return sessions.filter(
    (session) =>
      session &&
      session.managerId === manager.id &&
      session.nodeRole !== 'manager' &&
      session.nodeConfig?.ticketArchitect !== true &&
      session.nodeConfig?.ticketTask !== true &&
      session.nodeConfig?.knowledge !== true &&
      !session.subagent &&
      !session.archivedAt
  );
}

function buildCanvasManagerPanel(manager, team, node) {
  const panelEl = el('article', 'canvas-manager-panel');
  panelEl.dataset.sessionId = manager.id;
  if (canvasState.selectedIds.has(manager.id)) {
    panelEl.classList.add('selected');
  }
  const running = [manager, ...team].some((session) =>
    canvasState.running.has(session.id)
  );
  if (running) panelEl.classList.add('running');

  const head = el('header', 'canvas-management-card-head');
  if (!canvasWorkspaceMode()) {
    const icon = el('span', 'canvas-management-card-icon');
    icon.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${CANVAS_MANAGER_ICON}</svg>`;
    head.append(icon);
  }
  head.append(
    el('span', 'canvas-management-card-title', manager.title || '项目经理')
  );
  panelEl.append(head);

  panelEl.title = manager.title || '项目经理';
  panelEl.addEventListener('click', (event) => {
    if (
      event.target instanceof Element &&
      event.target.closest('button')
    ) {
      return;
    }
    if (canvasState.suppressClick) {
      canvasState.suppressClick = false;
      return;
    }
    if (canvasWorkspaceMode()) {
      openCanvasSession(manager.id);
      return;
    }
    if (event.shiftKey) {
      canvasToggleGroupSelection(manager.id);
      return;
    }
    canvasSelectGroup(manager.id, null);
  });
  panelEl.addEventListener('dblclick', (event) => {
    if (
      event.target instanceof Element &&
      event.target.closest('button')
    ) {
      return;
    }
    event.preventDefault();
    openCanvasSession(manager.id);
  });
  panelEl.addEventListener('contextmenu', (event) => {
    event.preventDefault();
  });
  return panelEl;
}

const CANVAS_SYSTEM_ICONS = {
  orchestrator:
    '<path d="M4 12a8 8 0 0 1 14-5M20 12a8 8 0 0 1-14 5"/><path d="M18 3v4h-4M6 21v-4h4"/>',
  report:
    '<path d="M6 3h9l3 3v15H6z"/><path d="M9 8h6M9 12h6M9 16h4"/>',
  approval:
    '<path d="M12 3l7 3v6c0 4-3 7-7 9-4-2-7-5-7-9V6l7-3Z"/><path d="M9 12l2 2 4-5"/>',
  questionnaire:
    '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 4 2c-1 .8-1.5 1.3-1.5 2.5"/><path d="M12 17h.01"/>',
  background:
    '<rect x="3" y="4" width="18" height="14" rx="2"/><path d="M7 9l3 3-3 3M12 15h5"/>',
};

function canvasSystemNodeStatus(node) {
  const status = String(node?.status || '');
  if (node?.type === 'orchestrator') {
    if (status === 'running') return { label: '运行中', tone: 'running' };
    if (status === 'paused') return { label: '已暂停', tone: 'idle' };
    return { label: status || '空闲', tone: 'error' };
  }
  if (node?.type === 'report') {
    const counts = node.payload?.counts || {};
    if (status === 'ready') return { label: '待阅读', tone: 'done' };
    if (status === 'read') return { label: '已阅读', tone: 'idle' };
    if (status === 'archived') return { label: '已归档', tone: 'idle' };
    return {
      label: `收集中 ${counts.merged || 0}/${counts.total || 0}`,
      tone: 'running',
    };
  }
  if (node?.type === 'approval') {
    if (status === 'pending') return { label: '待批准', tone: 'waiting' };
    if (status === 'approved') return { label: '已批准', tone: 'done' };
    if (status === 'denied') return { label: '已拒绝', tone: 'error' };
    if (status === 'expired') return { label: '已过期', tone: 'idle' };
    return { label: status || '审批', tone: 'idle' };
  }
  if (node?.type === 'questionnaire') {
    if (status === 'pending') return { label: '待回答', tone: 'waiting' };
    if (status === 'answered') return { label: '已回答', tone: 'done' };
    if (status === 'dismissed') return { label: '已关闭', tone: 'idle' };
    if (status === 'expired') return { label: '已过期', tone: 'idle' };
    return { label: status || '问卷', tone: 'idle' };
  }
  if (node?.type === 'background') {
    const jobs = Array.isArray(node.payload?.jobs) ? node.payload.jobs : [];
    const running = Number(node.payload?.running) || 0;
    if (running > 0) return { label: `${running} 个运行中`, tone: 'running' };
    if (jobs.length > 0) return { label: '已停止', tone: 'idle' };
    return { label: '空闲', tone: 'idle' };
  }
  return { label: status || '系统', tone: 'idle' };
}

function canvasSystemNodeType(node) {
  if (node?.type === 'orchestrator') return '调度器';
  if (node?.type === 'report') return 'Report Hub';
  if (node?.type === 'approval') return '审批';
  if (node?.type === 'questionnaire') return '问卷';
  if (node?.type === 'background') return 'BACKGROUND';
  return '系统';
}

function canvasSystemNodeSummary(node) {
  if (node?.type === 'orchestrator') {
    const payload = node.payload || {};
    const boards = Array.isArray(payload.boardIds) ? payload.boardIds.length : 0;
    const engineers = Number(payload.engineerCount) || 3;
    return `${engineers} 个工程师 · ${
      boards ? `${boards} 个 mission` : '等待项目经理下达 mission'
    }`;
  }
  if (node?.type === 'report') {
    const counts = node.payload?.counts || {};
    return `${counts.merged || 0}/${counts.total || 0} 已合并 · ${
      counts.blocked || 0
    } 阻塞`;
  }
  if (node?.type === 'approval') {
    const payload = node.payload || {};
    const source = payload.blockedBy?.title || '';
    const detail = payload.path || payload.tool || '等待批准';
    return source ? `${source} · ${detail}` : detail;
  }
  if (node?.type === 'questionnaire') {
    const payload = node.payload || {};
    const questions = Array.isArray(payload.questions) ? payload.questions : [];
    const source = payload.blockedBy?.title || '';
    const detail = questions[0]?.question || '等待回答';
    return source ? `${source} · ${detail}` : detail;
  }
  if (node?.type === 'background') {
    const jobs = Array.isArray(node.payload?.jobs) ? node.payload.jobs : [];
    const running = Number(node.payload?.running) || 0;
    return jobs.length
      ? `${running} 运行中 · 共 ${jobs.length} 个服务`
      : '还没有后台服务';
  }
  return '';
}

async function systemNodeAction(nodeId, action, payload = {}) {
  try {
    await requestJson(`/api/system-nodes/${encodeURIComponent(nodeId)}/action`, {
      method: 'POST',
      body: { action, ...payload },
    });
    if (action === 'delete' || action === 'remove') {
      document.querySelector('.system-node-page')?.remove();
      if (state.systemNodeWindow) {
        api.close();
        return true;
      }
    }
    await reloadCanvas();
    return true;
  } catch (error) {
    console.error('system node action failed', error);
    return false;
  }
}

function systemNodeButton(label, action) {
  const button = el('button', 'system-node-action', label);
  button.type = 'button';
  button.addEventListener('pointerdown', (event) => event.stopPropagation());
  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    void action();
  });
  return button;
}

function systemNodeSteps(node) {
  const steps = Array.isArray(node?.payload?.steps)
    ? node.payload.steps
    : [];
  if (steps.length === 0) return null;
  const section = el('section', 'system-node-steps-section');
  section.append(el('div', 'system-node-section-label', '执行步骤'));
  const list = el('div', 'system-node-steps');
  for (const step of steps.slice(-100)) {
    const row = el('div', 'system-node-step');
    row.append(el('span', `system-node-step-dot ${step.kind || ''}`));
    const body = el('div', 'system-node-step-body');
    body.append(el('div', 'system-node-step-message', step.message || ''));
    const meta = [];
    if (step.at) meta.push(new Date(step.at).toLocaleTimeString());
    if (step.taskId) meta.push(step.taskId);
    if (meta.length) {
      body.append(el('div', 'system-node-step-meta', meta.join(' · ')));
    }
    row.append(body);
    list.append(row);
  }
  section.append(list);
  return section;
}

function canvasReportTitle(node) {
  const goal = String(node?.payload?.goal || '').trim();
  if (goal && goal !== 'Mission') return goal;
  const title = String(node?.title || '报告')
    .replace(/^报告\s*·\s*/, '')
    .trim();
  return title || '报告';
}

function canvasReportSubtitle(node) {
  let titles = Array.isArray(node?.payload?.taskTitles)
    ? node.payload.taskTitles.map(String).filter(Boolean)
    : [];
  if (titles.length === 0) {
    const markdown = String(node?.payload?.reportMarkdown || '');
    titles = [...markdown.matchAll(/^##\s+\d+\.\s+(.+)$/gm)]
      .map((match) => match[1].trim())
      .filter(Boolean);
  }
  if (titles.length === 0) return '';
  const shown = titles.slice(0, 3).join(' · ');
  const extra = titles.length > 3 ? ` 等 ${titles.length} 个任务` : '';
  return `任务：${shown}${extra}`;
}

function canvasReportMarkdown(markdown) {
  return String(markdown || '')
    .replace(/^\s*#{1,6}\s+[^\n]*\n+/, '')
    .replace(/^\s*状态：[^\n]*阻塞。[ \t]*\r?\n?/m, '');
}

const SCHEDULER_STAGES = [
  ['design', '需求'],
  ['backlog', 'Backlog'],
  ['progress', '进行中'],
  ['blocked', '阻塞'],
  ['testing', '测试'],
  ['verified', '待合并'],
  ['merged', '已合并'],
];

const SCHEDULER_EVENT_LABELS = {
  dispatch: '派活',
  unblock: '恢复',
  blocked: '阻塞',
  error: '错误',
  report: '报告',
  control: '控制',
  questionnaire: '问卷',
  delivery: '投递',
  scan: '扫描',
  result: '结果',
};

function schedulerTimeAgo(at) {
  const value = Number(at) || 0;
  if (!value) return '';
  const seconds = Math.max(0, Math.round((Date.now() - value) / 1000));
  if (seconds < 5) return '刚刚';
  if (seconds < 60) return `${seconds} 秒前`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  return `${Math.round(hours / 24)} 天前`;
}

function schedulerClock(at) {
  if (!at) return '';
  return new Date(at).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function schedulerTaskStage(task) {
  if (task?.kind === 'design') return 'design';
  if (task?.column === 'finished') return 'testing';
  return ['backlog', 'progress', 'blocked', 'verified', 'merged'].includes(
    task?.column
  )
    ? task.column
    : 'backlog';
}

function schedulerCounts(tasks) {
  const counts = {
    design: 0,
    backlog: 0,
    progress: 0,
    blocked: 0,
    testing: 0,
    verified: 0,
    merged: 0,
  };
  for (const task of tasks) {
    counts[schedulerTaskStage(task)] += 1;
  }
  return counts;
}

function schedulerRoleLabel(task, roleMap) {
  if (task?.kind === 'design') return roleMap?.lead || '架构师';
  const role = String(task?.role || '').trim();
  if (!role) return '工程师';
  return roleMap?.[role] || role;
}

function schedulerAttention(task, roleMap) {
  if (!task) return null;
  if (task.column === 'blocked' || task.designState === 'blocked') {
    return {
      tone: 'error',
      title: task.title || '未命名任务',
      detail: String(task.blockedReason || '').trim() || '任务被阻塞',
    };
  }
  if (task.kind === 'design' && task.column === 'design') {
    if (task.designState === 'done' || task.designState === 'working') {
      return null;
    }
    return {
      tone: 'waiting',
      title: task.title || '需求清单',
      detail: '等待架构师接手',
    };
  }
  if (task.column === 'finished') {
    return {
      tone: 'testing',
      title: task.title || '未命名任务',
      detail: task.testNodeId ? '测试员正在验证' : '等待测试员验证',
    };
  }
  if (task.column === 'verified') {
    return {
      tone: 'success',
      title: task.title || '未命名任务',
      detail: '等待架构师合并',
    };
  }
  return null;
}

function schedulerActiveDetail(task, roleMap) {
  const role = schedulerRoleLabel(task, roleMap);
  if (task.column === 'finished') {
    return `${role}已完成 · ${task.testNodeId ? '测试员验证中' : '等待测试'}`;
  }
  if (task.column === 'verified') return `${role}已完成 · 等待合并`;
  if (task.kind === 'design') return role;
  return role;
}

function schedulerEventKind(step) {
  const kind = String(step?.kind || '').trim();
  if (kind) return kind;
  const message = String(step?.message || '');
  if (message.includes('Mission')) return 'dispatch';
  if (message.includes('启动')) return 'startup';
  if (message.includes('阻塞')) return 'blocked';
  if (message.includes('报告')) return 'report';
  return 'info';
}

function schedulerEventLabel(kind) {
  if (kind === 'startup') return '启动';
  return SCHEDULER_EVENT_LABELS[kind] || '事件';
}

function buildSchedulerContent(node, boardState, page) {
  const payload = node.payload || {};
  const roleMap = payload.roleMap || {};
  const boardId =
    boardState?.activeBoardId || (Array.isArray(payload.boardIds) ? payload.boardIds[0] : '');
  const board =
    boardState?.board ||
    (Array.isArray(boardState?.iterations)
      ? boardState.iterations.find((item) => item.id === boardId)
      : null) ||
    null;
  const tasks = Array.isArray(boardState?.tasks) ? boardState.tasks : [];
  const counts = schedulerCounts(tasks);
  const goal = String(
    board?.goal || payload.goals?.[boardId] || ''
  ).trim();
  const status = canvasSystemNodeStatus(node);
  const lastScanAt = Number(payload.lastScanAt) || 0;
  const hasMission = Boolean(
    goal || (Array.isArray(payload.boardIds) && payload.boardIds.length > 0)
  );
  const engineerCount = Math.max(1, Number(payload.engineerCount) || 3);
  const workerCount = Math.max(1, Number(payload.workerCount) || engineerCount - 1);
  const attention = tasks
    .map((task) => schedulerAttention(task, roleMap))
    .filter(Boolean);
  const activeTasks = tasks.filter((task) => {
    if (task.kind === 'design') return task.designState === 'working';
    return ['progress', 'finished', 'verified'].includes(task.column);
  });
  const events = (Array.isArray(payload.steps) ? payload.steps : [])
    .filter(
      (step) =>
        step?.message &&
        step.kind !== 'scan' &&
        !String(step.message).startsWith('扫描 ')
    )
    .slice()
    .sort((left, right) => (right.at || 0) - (left.at || 0))
    .slice(0, 18);
  const workTasks = tasks.filter((task) => task.kind !== 'design');
  const done = counts.merged;
  const total = tasks.length;
  const totalWork = workTasks.length;
  const progress =
    totalWork > 0 ? Math.round((done / totalWork) * 100) : 0;
  const stale =
    status.tone === 'running' &&
    lastScanAt > 0 &&
    Date.now() - lastScanAt > 45_000;

  const root = el('div', 'scheduler-dashboard');

  const head = el('header', 'scheduler-head');
  const headMain = el('div', 'scheduler-head-main');
  headMain.append(el('div', 'scheduler-kicker', 'SCHEDULER'));
  const titleRow = el('div', 'scheduler-title-row');
  titleRow.append(el('h1', 'scheduler-title', '调度器'));
  titleRow.append(
    el('span', `scheduler-status ${status.tone}`, status.label)
  );
  headMain.append(titleRow);
  const subline = el('div', 'scheduler-subline');
  subline.append(
    el(
      'span',
      '',
      `1 架构师 · ${workerCount} 工程师 · WIP ${workerCount}`
    ),
    el('span', 'scheduler-sep', '·'),
    el(
      'span',
      stale ? 'scheduler-health warn' : 'scheduler-health',
      lastScanAt
        ? `上次扫描 ${schedulerTimeAgo(lastScanAt)}`
        : hasMission
          ? '等待第一次扫描'
          : '等待需求'
    )
  );
  headMain.append(subline);
  head.append(headMain);
  if (node.status === 'running' || node.status === 'paused') {
    const action = el(
      'button',
      'scheduler-action',
      node.status === 'paused' ? '恢复调度' : '暂停调度'
    );
    action.type = 'button';
    action.addEventListener('click', async () => {
      action.disabled = true;
      action.textContent = '处理中…';
      const ok = await systemNodeAction(
        node.id,
        node.status === 'paused' ? 'resume' : 'pause'
      );
      if (ok && page?.isConnected) {
        await refreshSchedulerPage(page);
        return;
      }
      action.disabled = false;
      action.textContent = node.status === 'paused' ? '恢复调度' : '暂停调度';
    });
    head.append(action);
  }
  root.append(head);

  const summary = el('div', 'scheduler-summary');
  for (const [label, value, tone] of [
    ['任务', total, ''],
    ['进行中', counts.progress, 'progress'],
    ['需处理', attention.length, attention.length > 0 ? 'warn' : ''],
    ['已合并', `${done}/${totalWork}`, done > 0 ? 'success' : ''],
  ]) {
    const stat = el('div', `scheduler-stat ${tone}`.trim());
    stat.append(el('span', 'scheduler-stat-label', label));
    stat.append(el('span', 'scheduler-stat-value', String(value)));
    summary.append(stat);
  }
  root.append(summary);

  const mission = el('section', 'scheduler-mission');
  const missionHead = el('div', 'scheduler-section-head');
  missionHead.append(el('span', 'scheduler-section-title', '当前 Mission'));
  missionHead.append(
    el(
      'span',
      'scheduler-section-note',
      hasMission ? board?.label || '当前迭代' : '等待需求'
    )
  );
  mission.append(missionHead);
  mission.append(
    el(
      'div',
      goal ? 'scheduler-mission-goal' : 'scheduler-mission-goal empty',
      goal || '调度器已就绪，等待项目经理写入需求。'
    )
  );
  const bar = el('div', 'scheduler-progress');
  const fill = el('span', 'scheduler-progress-fill');
  fill.style.width = `${progress}%`;
  bar.append(fill);
  mission.append(bar);
  mission.append(
    el('div', 'scheduler-mission-meta', `合并进度 ${progress}%`)
  );
  root.append(mission);

  const pipeline = el('section', 'scheduler-pipeline');
  for (const [key, label] of SCHEDULER_STAGES) {
    const stage = el('div', `scheduler-stage ${key}`);
    stage.append(el('span', 'scheduler-stage-count', String(counts[key])));
    stage.append(el('span', 'scheduler-stage-label', label));
    pipeline.append(stage);
  }
  root.append(pipeline);

  const attentionSection = el('section', 'scheduler-section');
  attentionSection.classList.toggle('is-empty', attention.length === 0);
  const attentionHead = el('div', 'scheduler-section-head');
  attentionHead.append(el('span', 'scheduler-section-title', '需要关注'));
  attentionHead.append(
    el('span', 'scheduler-section-note', String(attention.length))
  );
  attentionSection.append(attentionHead);
  if (attention.length === 0) {
    attentionSection.append(
      el('div', 'scheduler-empty-row', '当前没有阻塞或待处理的任务')
    );
  } else {
    for (const item of attention.slice(0, 6)) {
      const row = el('div', `scheduler-attention-row ${item.tone}`);
      row.append(el('span', `scheduler-tone-dot ${item.tone}`));
      const body = el('div', 'scheduler-attention-body');
      body.append(el('div', 'scheduler-attention-title', item.title));
      body.append(el('div', 'scheduler-attention-detail', item.detail));
      row.append(body);
      attentionSection.append(row);
    }
  }
  root.append(attentionSection);

  const activeSection = el('section', 'scheduler-section');
  activeSection.classList.toggle('is-empty', activeTasks.length === 0);
  const activeHead = el('div', 'scheduler-section-head');
  activeHead.append(el('span', 'scheduler-section-title', '执行中的任务'));
  activeHead.append(
    el('span', 'scheduler-section-note', String(activeTasks.length))
  );
  activeSection.append(activeHead);
  if (activeTasks.length === 0) {
    activeSection.append(
      el('div', 'scheduler-empty-row', '当前没有执行中的任务')
    );
  } else {
    for (const task of activeTasks.slice(0, 8)) {
      const stage = schedulerTaskStage(task);
      const row = el('div', 'scheduler-task-row');
      const stageNode = el(
        'span',
        `scheduler-task-stage ${stage}`,
        SCHEDULER_STAGES.find(([key]) => key === stage)?.[1] || stage
      );
      const body = el('div', 'scheduler-task-body');
      body.append(el('div', 'scheduler-task-title', task.title || '未命名任务'));
      body.append(
        el('div', 'scheduler-task-meta', schedulerActiveDetail(task, roleMap))
      );
      row.append(stageNode, body);
      activeSection.append(row);
    }
  }
  root.append(activeSection);

  const activitySection = el('section', 'scheduler-activity');
  const activityHead = el('div', 'scheduler-section-head');
  activityHead.append(el('span', 'scheduler-section-title', '调度记录'));
  activityHead.append(
    el('span', 'scheduler-section-note', String(events.length))
  );
  activitySection.append(activityHead);
  if (events.length === 0) {
    activitySection.append(
      el('div', 'scheduler-empty-row', '暂无可展示的调度事件')
    );
  } else {
    for (const step of events) {
      const kind = schedulerEventKind(step);
      const row = el('div', 'scheduler-event');
      row.append(
        el('span', 'scheduler-event-time', schedulerClock(step.at)),
        el('span', `scheduler-event-dot ${kind}`),
        el(
          'span',
          'scheduler-event-message',
          String(step.message || '')
        ),
        el('span', 'scheduler-event-meta', schedulerEventLabel(kind))
      );
      activitySection.append(row);
    }
  }
  root.append(activitySection);
  return root;
}

function buildSchedulerPage(node) {
  const page = el('div', 'scheduler-page');
  page.dataset.nodeId = node.id;
  page.append(el('div', 'scheduler-loading', '正在读取调度状态…'));
  void refreshSchedulerPage(page);
  return page;
}

async function refreshSchedulerPage(page) {
  if (!page) return;
  const nodeId = page.dataset.nodeId;
  const request = (Number(page.dataset.request) || 0) + 1;
  page.dataset.request = String(request);
  const scrollTop = page.scrollTop;
  try {
    const data = await requestJson(
      `/api/system-nodes/${encodeURIComponent(nodeId)}`
    );
    const node = data?.node;
    if (!node || node.type !== 'orchestrator') return;
    if (!page.isConnected || page.dataset.request !== String(request)) return;
    page.replaceChildren(buildSchedulerContent(node, null, page));
    page.scrollTop = scrollTop;
  } catch (error) {
    console.error('refresh scheduler failed', error);
    if (page.childElementCount === 0) {
      page.append(el('div', 'scheduler-error', '调度状态读取失败'));
    }
  }
}

function buildQuestionnaireCard(node) {
  const card = el('div', 'system-node-modal questionnaire-card');
  const shell = el('div', 'questionnaire-shell');
  const payload = node.payload || {};
  const questions = Array.isArray(payload.questions) ? payload.questions : [];

  if (node.status !== 'pending') {
    shell.append(el('div', 'questionnaire-progress', '已提交'));
    const answers = Array.isArray(payload.answers) ? payload.answers : [];
    const summary = el('div', 'questionnaire-answers');
    for (const [index, question] of questions.entries()) {
      const row = el('div', 'questionnaire-answer-row');
      row.append(
        el('div', 'questionnaire-answer-question', question.question)
      );
      const values = Array.isArray(answers[index])
        ? answers[index].map(String).filter(Boolean)
        : [];
      row.append(
        el(
          'div',
          'questionnaire-answer-value',
          values.length ? values.join('、') : '未回答'
        )
      );
      summary.append(row);
    }
    shell.append(summary);
    card.append(shell);
    return card;
  }

  if (questions.length === 0) {
    shell.append(el('div', 'questionnaire-progress', '0 / 0'));
    card.append(shell);
    return card;
  }

  const progress = el(
    'div',
    'questionnaire-progress',
    `1 / ${questions.length}`
  );
  const stage = el('div', 'questionnaire-stage');
  const controls = [];
  const fields = [];
  for (const [index, question] of questions.entries()) {
    const field = el('div', 'system-node-question');
    if (index === 0) field.classList.add('active');
    field.append(
      el('div', 'questionnaire-question-title', question.question)
    );
    const options = Array.isArray(question.options) ? question.options : [];
    const name = `system-node-q-${node.id}-${index}`;
    if (options.length > 0) {
      const group = el('div', 'questionnaire-options');
      for (const option of options) {
        const label = el('label', 'system-node-option');
        const input = document.createElement('input');
        input.type = question.multiple ? 'checkbox' : 'radio';
        input.name = name;
        input.value = option.label;
        label.append(input, el('span', '', option.label));
        if (option.description) {
          label.append(
            el('span', 'system-node-option-desc', option.description)
          );
        }
        group.append(label);
      }
      const customRow = el(
        'div',
        'system-node-option system-node-option-custom'
      );
      const customChoice = el('label', 'system-node-custom-choice');
      const customInput = document.createElement('input');
      customInput.type = question.multiple ? 'checkbox' : 'radio';
      customInput.name = name;
      customInput.value = '__custom__';
      customChoice.append(customInput, el('span', '', '自己输入'));
      const customText = el('input', 'system-node-custom-input');
      customText.type = 'text';
      customText.placeholder = '输入你自己的答案';
      customText.autocomplete = 'off';
      customText.addEventListener('input', () => {
        if (customText.value.trim()) customInput.checked = true;
      });
      customInput.addEventListener('change', () => {
        if (customInput.checked) customText.focus();
      });
      customRow.append(customChoice, customText);
      group.append(customRow);
      field.append(group);
      controls.push({
        index,
        kind: 'options',
        group,
        customInput,
        customText,
      });
    } else {
      const input = el('textarea', 'system-node-input');
      input.rows = 4;
      input.placeholder = '输入你的回答';
      field.append(input);
      controls.push({ index, kind: 'text', input });
    }
    fields.push(field);
    stage.append(field);
  }

  const nav = el('div', 'questionnaire-nav');
  const error = el('div', 'questionnaire-error hidden');
  const actions = el('div', 'questionnaire-actions');
  let current = 0;
  const show = (index) => {
    current = Math.max(0, Math.min(fields.length - 1, index));
    fields.forEach((field, fieldIndex) => {
      field.classList.toggle('active', fieldIndex === current);
    });
    progress.textContent = `${current + 1} / ${fields.length}`;
    prev.classList.toggle('hidden', current === 0);
    next.classList.toggle('hidden', current === fields.length - 1);
    submit.classList.toggle('hidden', current !== fields.length - 1);
    error.classList.add('hidden');
    error.textContent = '';
  };
  const prev = systemNodeButton('上一题', () => show(current - 1));
  const next = systemNodeButton('下一题', () => show(current + 1));
  const submit = systemNodeButton('提交回答', async () => {
    const answers = [];
    for (const control of controls) {
      if (control.kind === 'text') {
        answers[control.index] = [control.input.value.trim()].filter(Boolean);
        continue;
      }
      const values = [...control.group.querySelectorAll('input:checked')]
        .filter((input) => input.value !== '__custom__')
        .map((input) => input.value);
      if (control.customInput.checked) {
        const custom = control.customText.value.trim();
        if (!custom) {
          show(control.index);
          error.textContent = '请填写自己输入的答案，或取消选择。';
          error.classList.remove('hidden');
          control.customText.focus();
          return;
        }
        values.push(custom);
      }
      answers[control.index] = values;
    }
    await systemNodeAction(node.id, 'answer', { answers });
    closeSystemNodeWindow();
  });
  next.classList.add('primary');
  submit.classList.add('primary');
  prev.classList.add('ghost');
  actions.append(prev, next, submit);
  nav.append(error, actions);
  shell.append(progress, stage, nav);
  card.append(shell);
  show(0);
  return card;
}

function buildSystemNodeCard(node, options = {}) {
  const onClose =
    typeof options.onClose === 'function'
      ? options.onClose
      : closeSystemNodeModal;
  function closeSystemNodeModal() {
    onClose();
  }
  if (node.type === 'questionnaire') {
    return buildQuestionnaireCard(node);
  }
  if (node.type === 'orchestrator') {
    const page = el('div', 'system-node-modal orchestrator-log-page');
    page.append(buildSchedulerPage(node));
    return page;
  }
  if (node.type === 'report') {
    const reportCard = el(
      'div',
      'system-node-modal system-node-report-page'
    );
    const reportHead = el('header', 'system-node-report-head');
    reportHead.append(
      el('h1', 'system-node-report-title', canvasReportTitle(node))
    );
    const subtitle = canvasReportSubtitle(node);
    if (subtitle) {
      reportHead.append(
        el('div', 'system-node-report-subtitle', subtitle)
      );
    }
    reportCard.append(reportHead);
    const reportBody = el(
      'div',
      'system-node-report system-node-report-rendered system-node-report-body'
    );
    const markdown = canvasReportMarkdown(node.payload?.reportMarkdown);
    if (typeof window.renderMarkdownContent === 'function') {
      window.renderMarkdownContent(reportBody, markdown);
    } else {
      reportBody.textContent = markdown;
    }
    reportCard.append(reportBody);
    return reportCard;
  }
  if (node.type === 'background') {
    const page = el('div', 'system-node-modal system-node-background');
    const jobs = (node.payload?.jobs || []).filter(
      (job) => job.running
    );
    if (jobs.length === 0) {
      page.append(
        el(
          'div',
          'system-node-background-empty',
          '当前没有运行中的后台服务'
        )
      );
      return page;
    }
    const list = el('div', 'system-node-jobs system-node-jobs-flat');
    for (const job of jobs) {
      const row = el('div', 'system-node-job system-node-job-flat');
      const main = el('div', 'system-node-job-main');
      main.append(
        el(
          'div',
          'system-node-job-note',
          job.note || job.command || job.id || '后台服务'
        )
      );
      const meta = [];
      const creator = job.creatorTitle || job.creatorSessionId || '';
      if (creator) meta.push(`创建者：${creator}`);
      if (job.pid) meta.push(`PID ${job.pid}`);
      if (job.port) meta.push(`端口 ${job.port}`);
      if (meta.length) {
        main.append(
          el('div', 'system-node-job-meta', meta.join(' · '))
        );
      }
      if (job.command) {
        main.append(
          el('div', 'system-node-job-command', job.command)
        );
      }
      row.append(main);
      const stop = el('button', 'system-node-job-stop', '停止');
      stop.type = 'button';
      stop.addEventListener('click', async () => {
        stop.disabled = true;
        const ok = await systemNodeAction(node.id, 'stop', {
          jobId: job.id,
        });
        if (ok) window.openSystemNodePage?.(node.id);
        else stop.disabled = false;
      });
      row.append(stop);
      list.append(row);
    }
    page.append(list);
    return page;
  }
  const card = el('div', 'system-node-modal');
  const head = el('header', 'system-node-modal-head');
  head.append(el('div', 'system-node-modal-kicker', canvasSystemNodeType(node)));
  head.append(el('h3', 'system-node-modal-title', node.title || '系统 node'));
  const close = el('button', 'system-node-close', '×');
  close.type = 'button';
  close.addEventListener('click', closeSystemNodeModal);
  head.append(close);
  card.append(head);
  const status = canvasSystemNodeStatus(node);
  const meta = el('div', 'system-node-modal-meta');
  meta.append(el('span', `system-node-state ${status.tone}`, status.label));
  if (node.missionId) meta.append(el('span', '', `Mission ${node.missionId}`));
  card.append(meta);
  const steps = systemNodeSteps(node);
  if (steps) card.append(steps);

  if (node.type === 'approval') {
    const payload = node.payload || {};
    const info = el('div', 'system-node-fields');
    for (const [label, value] of [
      ['工具', payload.tool],
      ['路径', payload.path],
      ['允许目录', Array.isArray(payload.allowedDirs) ? payload.allowedDirs.join(' · ') : ''],
      ['发起者', payload.blockedBy?.title || payload.sourceTitle],
      ['原因', payload.reason],
    ]) {
      if (!value) continue;
      const row = el('div', 'system-node-field');
      row.append(el('span', 'system-node-field-label', label));
      row.append(el('span', 'system-node-field-value', String(value)));
      info.append(row);
    }
    card.append(info);
    if (node.status === 'pending') {
      const foot = el('div', 'system-node-modal-actions');
      foot.append(
        systemNodeButton('允许', async () => {
          await systemNodeAction(node.id, 'approve');
          closeSystemNodeModal();
        })
      );
      foot.append(
        systemNodeButton('拒绝', async () => {
          await systemNodeAction(node.id, 'deny');
          closeSystemNodeModal();
        })
      );
      card.append(foot);
    }
  } else if (node.type === 'background') {
    const jobs = Array.isArray(node.payload?.jobs) ? node.payload.jobs : [];
    const list = el('div', 'system-node-jobs');
    if (jobs.length === 0) {
      list.append(el('div', 'workspace-dashboard-empty', '还没有后台服务'));
    } else {
      for (const job of jobs) {
        const row = el(
          'div',
          `system-node-job${job.running ? ' running' : ''}`
        );
        const head = el('div', 'system-node-job-head');
        head.append(
          el(
            'span',
            'system-node-job-note',
            job.note ||
              job.creatorTitle ||
              job.command ||
              job.id ||
              '(无名称)'
          )
        );
        head.append(
          el(
            'span',
            `system-node-state ${job.running ? 'running' : 'idle'}`,
            job.running ? '运行中' : '已停止'
          )
        );
        row.append(head);
        const meta = [
          `创建者：${job.creatorTitle || job.creatorSessionId || '未知'}`,
          job.command,
        ]
          .filter(Boolean)
          .join(' · ');
        row.append(el('div', 'system-node-job-meta', meta));
        if (job.running) {
          row.append(
            systemNodeButton('停止', async () => {
              const ok = await systemNodeAction(node.id, 'stop', {
                jobId: job.id,
              });
              if (ok) window.openSystemNodePage?.(node.id);
            })
          );
        }
        list.append(row);
      }
    }
    card.append(list);
    const foot = el('div', 'system-node-modal-actions');
    foot.append(systemNodeButton('关闭', async () => closeSystemNodeModal()));
    card.append(foot);
  }
  return card;
}

function closeSystemNodeWindow() {
  if (api.isElectron) {
    api.close();
    return;
  }
  document.querySelector('.system-node-page')?.remove();
}

async function refreshOrchestratorLogPage(nodeId) {
  const page = document.querySelector(
    '.system-node-page.orchestrator-log-page .scheduler-page'
  );
  if (!page || page.dataset.nodeId !== nodeId) return;
  await refreshSchedulerPage(page);
}

function openSystemNodeWindow(nodeId) {
  const id = String(nodeId || '').trim();
  if (!id) return;
  if (canvasWorkspaceMode()) {
    openInlineNode(id);
    return;
  }
  if (api.isElectron) {
    if (api.openSystemNodeWindow) {
      void api.openSystemNodeWindow(id);
    } else {
      console.error('system node window is not available in this build');
    }
    return;
  }
  void openSystemNodePage(id);
}

async function openSystemNodePage(nodeId) {
  let node = null;
  try {
    const data = await requestJson(
      `/api/system-nodes/${encodeURIComponent(nodeId)}`
    );
    node = data?.node || null;
  } catch (error) {
    console.error('load system node failed', error);
  }
  if (!node) return;
  document.querySelector('.system-node-page')?.remove();
  const pageClass = ['system-node-page'];
  if (node.type === 'report') pageClass.push('report-page');
  if (node.type === 'orchestrator') pageClass.push('orchestrator-log-page');
  if (node.type === 'questionnaire') pageClass.push('questionnaire-page');
  if (node.type === 'background') pageClass.push('background-page');
  const page = el('div', pageClass.join(' '));
  page.dataset.nodeId = node.id;
  page.append(
    buildSystemNodeCard(node, {
      onClose: closeSystemNodeWindow,
    })
  );
  document.body.append(page);
  if (node.type === 'background') {
    let signature = JSON.stringify([node.status, node.payload?.jobs || []]);
    const timer = setInterval(async () => {
      if (!page.isConnected) {
        clearInterval(timer);
        return;
      }
      try {
        const data = await requestJson(
          `/api/system-nodes/${encodeURIComponent(nodeId)}`
        );
        const next = data?.node;
        if (!next || next.type !== 'background') return;
        const nextSignature = JSON.stringify([
          next.status,
          next.payload?.jobs || [],
        ]);
        if (nextSignature === signature) return;
        signature = nextSignature;
        page.replaceChildren(
          buildSystemNodeCard(next, { onClose: closeSystemNodeWindow })
        );
      } catch {
        /* ignore transient background page refresh errors */
      }
    }, 2000);
  }
}

function buildCanvasSystemNode(node) {
  const article = el(
    'article',
    `canvas-system-node type-${node.type} status-${node.status}`
  );
  article.dataset.nodeId = node.id;
  const compact =
    canvasWorkspaceMode() &&
    (node.type === 'orchestrator' || node.type === 'background');
  const head = el('header', 'canvas-management-card-head');
  if (!compact) {
    const icon = el('span', 'canvas-management-card-icon');
    icon.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${
      CANVAS_SYSTEM_ICONS[node.type] || ACTION_ICONS.folder
    }</svg>`;
    head.append(icon);
  }
  head.append(
    el('span', 'canvas-management-card-title', node.title || canvasSystemNodeType(node))
  );
  article.append(head);
  const titleOnly = node.type === 'orchestrator';
  if (!compact && !titleOnly) {
    const status = canvasSystemNodeStatus(node);
    const summary = canvasSystemNodeSummary(node);
    const subtitle = [status.label, summary].filter(Boolean).join(' · ');
    if (subtitle) {
      article.append(el('div', 'canvas-management-card-subtitle', subtitle));
    }
  }
  article.addEventListener('click', (event) => {
    event.stopPropagation();
    if (canvasState.suppressClick) {
      canvasState.suppressClick = false;
      return;
    }
    if (canvasWorkspaceMode()) {
      openSystemNodeWindow(node.id);
      return;
    }
    canvasState.selectedIds = new Set([node.id]);
    canvasState.selectedId = node.id;
    canvasState.selectedChildId = null;
    canvasApplySelection();
  });
  article.addEventListener('dblclick', (event) => {
    if (canvasState.suppressClick) {
      canvasState.suppressClick = false;
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    openSystemNodeWindow(node.id);
  });
  return article;
}

function openSystemNodeMenu(node, x, y) {
  const items = [
    {
      label: '打开面板',
      icon: '<path d="M5 12h14M13 6l6 6-6 6"/>',
      action: () => openSystemNodeWindow(node.id),
    },
  ];
  if (node.type === 'orchestrator') {
    items.push({
      label: node.status === 'paused' ? '恢复调度器' : '暂停调度器',
      icon: ACTION_ICONS.settings,
      action: () =>
        void systemNodeAction(
          node.id,
          node.status === 'paused' ? 'resume' : 'pause'
        ),
    });
    items.push({
      label: '关闭调度器',
      icon: ACTION_ICONS.close,
      danger: true,
      confirm: true,
      action: () => void systemNodeAction(node.id, 'close'),
    });
  } else if (node.type === 'report') {
    if (node.status === 'ready') {
      items.push({
        label: '标记已读',
        icon: ACTION_ICONS.archive,
        action: () => void systemNodeAction(node.id, 'read'),
      });
    }
    items.push({
      label: '归档报告',
      icon: ACTION_ICONS.archive,
      action: () => void systemNodeAction(node.id, 'archive'),
    });
    items.push({
      label: '删除报告',
      icon: ACTION_ICONS.trash,
      danger: true,
      confirm: true,
      action: () => void systemNodeAction(node.id, 'delete'),
    });
  }
  openActionMenu({ x, y, items });
}

function openSystemNodeMenuById(nodeId, x, y) {
  const node = canvasState.systemNodes.find((item) => item.id === nodeId);
  if (!node) return;
  openSystemNodeMenu(node, x, y);
}

function canvasSystemNodesFor(managerId) {
  const order = {
    orchestrator: 1,
    report: 2,
    approval: 3,
    questionnaire: 4,
    background: 5,
  };
  return canvasState.systemNodes
    .filter((node) => node.managerId === managerId)
    .filter(
      (node) => node.status !== 'archived' && node.status !== 'closed'
    )
    .slice()
    .sort((left, right) => {
      const leftOrder = order[left.type] ?? 9;
      const rightOrder = order[right.type] ?? 9;
      return leftOrder - rightOrder || (left.createdAt || 0) - (right.createdAt || 0);
    });
}

function managerGroupColumns(manager, team, systemNodes) {
  const order = {
    orchestrator: 1,
    background: 2,
    report: 3,
    approval: 4,
    questionnaire: 5,
  };
  const leftTypes = new Set(['orchestrator', 'background']);
  const rightTypes = new Set(['report', 'approval', 'questionnaire']);
  const byOrder = (left, right) =>
    (order[left.type] ?? 9) - (order[right.type] ?? 9) ||
    (left.createdAt || 0) - (right.createdAt || 0);
  const engineerRank = (session) => {
    const index = Number(session.nodeConfig?.engineerIndex) || 0;
    return index > 0 ? index : 999;
  };
  const teamSorted = team
    .slice()
    .sort(
      (left, right) =>
        engineerRank(left) - engineerRank(right) ||
        (left.createdAt || 0) - (right.createdAt || 0)
    );
  const leftSystemNodes = systemNodes
    .filter((node) => leftTypes.has(node.type))
    .sort(byOrder);
  const rightSystemNodes = systemNodes
    .filter((node) => rightTypes.has(node.type))
    .sort(byOrder);
  if (canvasWorkspaceMode()) {
    return {
      left: [...leftSystemNodes, manager, ...teamSorted],
      middle: [],
      right: rightSystemNodes,
    };
  }
  return {
    left: [manager, ...leftSystemNodes],
    middle: teamSorted,
    right: rightSystemNodes,
  };
}

function managerGroupColumnSpecs(manager, team, systemNodes) {
  const entries = managerGroupColumns(manager, team, systemNodes);
  return [
    {
      key: 'left',
      width: CANVAS_MANAGER_LEFT_WIDTH,
      entries: entries.left,
    },
    {
      key: 'middle',
      width: CANVAS_GROUP_WIDTH,
      entries: entries.middle,
    },
    {
      key: 'right',
      width: CANVAS_MANAGER_RIGHT_WIDTH,
      entries: entries.right,
    },
  ];
}

function layoutManagerGroupColumns(manager, team, systemNodes = []) {
  const managerNode = canvasState.nodes[manager.id];
  if (!managerNode) return null;
  const specs = managerGroupColumnSpecs(manager, team, systemNodes);
  const originX = Number(managerNode.x) || 0;
  const originY = Number(managerNode.y) || 0;
  const padding = CANVAS_MANAGER_GROUP_PADDING;
  let cursor = originX;
  const columns = specs.map((spec) => {
    const column = {
      key: spec.key,
      width: spec.width,
      entries: spec.entries,
      x: cursor,
    };
    for (const entry of spec.entries) {
      const node = canvasState.nodes[entry.id];
      if (!node) continue;
      node.x = cursor;
      node.y = originY;
      node.width = spec.width;
    }
    cursor += spec.width + CANVAS_MANAGER_COLUMN_GAP;
    return column;
  });
  const leftEdge = originX - padding;
  const rightEdge = cursor - CANVAS_MANAGER_COLUMN_GAP + padding;
  const group = {
    x: leftEdge,
    y: originY - padding,
    width: rightEdge - leftEdge,
    height: padding * 2,
  };
  const dividers = [];
  for (let index = 0; index < columns.length - 1; index += 1) {
    dividers.push({
      x:
        columns[index].x +
        columns[index].width +
        CANVAS_MANAGER_COLUMN_GAP / 2,
      top: originY,
      height: 0,
    });
  }
  return { group, columns, dividers, originX, originY, maxHeight: 0 };
}

function ensureSystemNodeLayout(
  manager,
  systemNodes = [],
  team = canvasManagerTeam(manager)
) {
  let changed = false;
  for (const systemNode of systemNodes) {
    if (canvasState.nodes[systemNode.id]) continue;
    canvasState.nodes[systemNode.id] = {
      x: 0,
      y: 0,
      width: CANVAS_MANAGER_RIGHT_WIDTH,
      height: CANVAS_GROUP_HEIGHT,
      parentSessionId: null,
    };
    changed = true;
  }
  const ids = [
    manager.id,
    ...team.map((session) => session.id),
    ...systemNodes.map((node) => node.id),
  ];
  const before = new Map(
    ids.map((id) => {
      const node = canvasState.nodes[id];
      return [
        id,
        node
          ? `${node.x},${node.y},${node.width},${node.height}`
          : '',
      ];
    })
  );
  const layout = layoutManagerGroupColumns(manager, team, systemNodes);
  if (!layout) return null;
  for (const [id, signature] of before) {
    const node = canvasState.nodes[id];
    if (!node) continue;
    if (`${node.x},${node.y},${node.width},${node.height}` !== signature) {
      changed = true;
    }
  }
  if (changed) scheduleCanvasSave();
  return layout;
}

function applyManagerGroupLayout(groupEl, layout) {
  if (!groupEl || !layout) return;
  const group = layout.group;
  groupEl.style.left = `${group.x}px`;
  groupEl.style.top = `${group.y}px`;
  groupEl.style.width = `${group.width}px`;
  groupEl.style.height = `${group.height}px`;
  const dividerEls = [
    ...groupEl.querySelectorAll('.canvas-manager-divider'),
  ];
  dividerEls.forEach((dividerEl, index) => {
    const divider = layout.dividers[index];
    if (!divider) {
      dividerEl.classList.add('hidden');
      return;
    }
    dividerEl.classList.remove('hidden');
    dividerEl.style.left = `${divider.x - group.x - 4.5}px`;
    dividerEl.style.top = `${divider.top - group.y}px`;
    dividerEl.style.width = '9px';
    dividerEl.style.height = `${layout.maxHeight}px`;
  });
}

const CANVAS_SVG_NS = 'http://www.w3.org/2000/svg';

function canvasSvgNode(tag, attrs = {}) {
  const node = document.createElementNS(CANVAS_SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) {
    node.setAttribute(name, String(value));
  }
  return node;
}

function buildCanvasManagerDividerLine() {
  const svg = canvasSvgNode('svg', {
    class: 'canvas-manager-divider-svg',
    width: '100%',
    height: '100%',
    preserveAspectRatio: 'none',
    'aria-hidden': 'true',
  });
  svg.append(
    canvasSvgNode('line', {
      class: 'canvas-manager-divider-line',
      x1: '50%',
      y1: '0',
      x2: '50%',
      y2: '100%',
      stroke: 'currentColor',
      'stroke-width': '1',
      'stroke-dasharray': '5 5',
      'shape-rendering': 'geometricPrecision',
    })
  );
  return svg;
}

function applyCanvasDashScale(zoom) {
  if (!canvasDom.nodes) return;
  const scale = Number(zoom) > 0 ? 1 / Number(zoom) : 1;
  const key = String(Number(zoom) || 1);
  for (const line of canvasDom.nodes.querySelectorAll(
    '.canvas-manager-divider-line'
  )) {
    if (line.dataset.dashScale === key) continue;
    line.dataset.dashScale = key;
    line.setAttribute('stroke-width', (scale).toFixed(3));
    line.setAttribute(
      'stroke-dasharray',
      `${(5 * scale).toFixed(3)} ${(5 * scale).toFixed(3)}`
    );
  }
}

function buildCanvasManagerColumn(column, rows) {
  const columnEl = el('section', 'canvas-manager-column');
  columnEl.dataset.column = column.key;
  if (!canvasWorkspaceMode()) {
    columnEl.append(
      el(
        'div',
        'canvas-manager-column-head',
        CANVAS_MANAGER_COLUMN_LABELS[column.key] || ''
      )
    );
  }
  const list = el('div', 'canvas-manager-column-list');
  if (rows.length === 0) {
    list.append(el('div', 'canvas-manager-column-empty', '暂无'));
  } else {
    rows.forEach((row) => list.append(row));
  }
  columnEl.append(list);
  return columnEl;
}

function buildCanvasManagerGroup(manager, layout, columnEls) {
  const groupEl = el('div', 'canvas-manager-group');
  groupEl.dataset.sessionId = manager.id;
  const project = state.projects.find((item) => item.id === manager.projectId);
  const projectName = String(project?.name || '').trim();
  if (canvasWorkspaceMode()) {
    const firstHead = columnEls[0]?.querySelector(
      '.canvas-manager-column-head'
    );
    if (firstHead && projectName) {
      firstHead.append(
        el('span', 'canvas-manager-project-name', projectName)
      );
    }
  } else {
    const title = el('div', 'canvas-manager-group-title');
    title.setAttribute('aria-hidden', 'true');
    title.append(
      el(
        'span',
        'canvas-manager-group-title-text',
        projectName || 'Workspace'
      )
    );
    groupEl.append(title);
  }
  for (let index = 0; index < CANVAS_MANAGER_COLUMNS - 1; index += 1) {
    const dividerEl = el('div', 'canvas-manager-divider hidden');
    dividerEl.append(buildCanvasManagerDividerLine());
    groupEl.append(dividerEl);
  }
  layout.columns.forEach((column, index) => {
    const columnEl = columnEls[index];
    if (!columnEl) return;
    columnEl.style.left = `${column.x - layout.group.x}px`;
    columnEl.style.top = `${layout.originY - layout.group.y}px`;
    columnEl.style.width = `${column.width}px`;
    groupEl.append(columnEl);
  });
  applyManagerGroupLayout(groupEl, layout);
  groupEl.addEventListener('pointerdown', (event) => {
    startCanvasGroupDrag(
      event,
      groupEl,
      canvasState.nodes[manager.id],
      manager.id
    );
  });
  return groupEl;
}

function canvasLeadEngineerTitle(title) {
  const text = String(title || '').trim();
  if (!text) return '架构师';
  const parts = text.split(' · ');
  if ((parts[0] || '') === '工程师 1') {
    parts[0] = '架构师';
    return parts.join(' · ');
  }
  return text;
}

function buildCanvasEngineerPlaceholder() {
  const row = el('div', 'canvas-group canvas-engineer-placeholder');
  const head = el('div', 'canvas-group-head');
  const heading = el('div', 'canvas-group-heading');
  heading.append(el('span', 'canvas-group-title', '架构师'));
  const subline = el('div', 'canvas-group-subline');
  subline.append(el('span', 'canvas-group-manager', '等待创建'));
  heading.append(subline);
  head.append(heading);
  row.append(head);
  return row;
}

function buildCanvasGroup(root, children, node) {
  const groupEl = el('article', 'canvas-group');
  groupEl.dataset.sessionId = root.id;
  if (canvasState.selectedIds.has(root.id)) {
    groupEl.classList.add('selected');
  }
  const running = [root, ...children].some((session) =>
    canvasState.running.has(session.id)
  );
  if (running) groupEl.classList.add('running');

  const manager = root.managerId
    ? state.sessions.find((session) => session.id === root.managerId)
    : null;
  const managerName = manager?.title || '';
  const head = el('header', 'canvas-group-head');
  const heading = el('div', 'canvas-group-heading');
  heading.append(
    el('span', 'canvas-group-title', root.title || '未命名对话')
  );
  const subline = el('div', 'canvas-group-subline');
  subline.append(
    el('span', 'canvas-group-agent', canvasAgentName(root))
  );
  subline.append(
    el(
      'span',
      'canvas-group-manager',
      root.nodeRole === 'manager'
        ? '管理 node'
        : managerName
          ? `所属 ${managerName}`
          : '未归属'
    )
  );
  heading.append(subline);
  if (
    root.nodeRole === 'work' &&
    root.nodeConfig?.task &&
    !String(root.title || '').includes(root.nodeConfig.task)
  ) {
    heading.append(
      el('div', 'canvas-group-task', `任务：${root.nodeConfig.task}`)
    );
  }
  head.append(heading);
  groupEl.append(head);

  const columns = el('div', 'canvas-group-columns');
  const activeChildren = children.filter((child) => !child.archivedAt);
  columns.append(
    buildCanvasColumn(
      'SUBAGENTS',
      activeChildren.map((child) => buildCanvasChild(child, root))
    )
  );
  groupEl.append(columns);

  groupEl.title = `${managerName || '未归属'} · ${root.title || '未命名对话'}`;
  groupEl.addEventListener('pointerdown', (event) => {
    if (groupEl.closest('.canvas-manager-group')) return;
    startCanvasGroupDrag(event, groupEl, node, '');
  });
  groupEl.addEventListener('click', (event) => {
    if (
      event.target instanceof Element &&
      event.target.closest('.canvas-child, button')
    ) {
      return;
    }
    if (canvasState.suppressClick) {
      canvasState.suppressClick = false;
      return;
    }
    if (canvasWorkspaceMode()) {
      openCanvasSession(root.id);
      return;
    }
    if (event.shiftKey) {
      canvasToggleGroupSelection(root.id);
      return;
    }
    canvasSelectGroup(root.id, null);
  });
  groupEl.addEventListener('dblclick', (event) => {
    if (
      event.target instanceof Element &&
      event.target.closest('.canvas-child, button')
    ) {
      return;
    }
    event.preventDefault();
    openCanvasSession(root.id);
  });
  groupEl.addEventListener('contextmenu', (event) => {
    event.preventDefault();
  });
  return groupEl;
}

function workspaceProjects() {
  return Array.isArray(state.projects) ? state.projects : [];
}

function workspaceProjectManagers(index) {
  return (index.roots || []).filter(
    (root) => root.nodeRole === 'manager' && !root.archivedAt
  );
}

function workspaceResolveProject(managers) {
  const projects = workspaceProjects();
  let projectId = String(state.activeProjectId || '').trim();
  if (!projectId || !projects.some((project) => project.id === projectId)) {
    projectId = managers[0]?.projectId || projects[0]?.id || null;
  }
  if (projectId) state.activeProjectId = projectId;
  return projectId;
}

function workspaceProjectManager(managers, projectId) {
  return managers.find((manager) => manager.projectId === projectId) || null;
}

function workspaceSelectProject(projectId) {
  const id = String(projectId || '').trim();
  if (!id) return;
  state.activeProjectId = id;
  canvasState.workspaceProjectId = id;
  canvasState.workspaceTicketId = null;
  canvasState.workspaceTaskId = null;
  canvasState.homeTicketId = null;
  canvasState.workspacePage = 'interactions';
  closeInlineChat();
  renderCanvas();
}

function workspaceToggleSidebar() {
  document.body.classList.toggle('workspace-sidebar-collapsed');
  requestAnimationFrame(placeInlineChatHost);
}

function workspaceSidebar(manager, projectId, projects) {
  const column = el('aside', 'canvas-manager-column workspace-sidebar');
  column.dataset.column = 'left';
  const head = el('div', 'workspace-sidebar-head');
  head.append(el('span', 'workspace-sidebar-title', 'Project'));
  const add = el('button', 'workspace-sidebar-add', '+');
  add.type = 'button';
  add.title = '新建项目';
  add.setAttribute('aria-label', '新建项目');
  add.addEventListener('click', () =>
    window.openManagerComposer?.(null, { new: true })
  );
  head.append(add);
  column.append(head);
  const list = el(
    'div',
    'canvas-manager-column-list workspace-sidebar-list'
  );
  if (projects.length === 0) {
    list.append(el('div', 'workspace-dashboard-empty', '还没有项目'));
  }
  for (const project of projects) {
    const row = el('button', 'workspace-row');
    row.type = 'button';
    row.dataset.projectId = project.id;
    row.classList.toggle('selected', project.id === projectId);
    row.append(
      el('span', 'workspace-row-title', project.name || '未命名项目')
    );
    const count = Array.isArray(project.directories)
      ? project.directories.length
      : 0;
    row.append(
      el(
        'span',
        'workspace-row-meta',
        count > 0 ? `${count} 个目录` : '未配置目录'
      )
    );
    row.addEventListener('click', () =>
      workspaceSelectProject(project.id)
    );
    row.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      event.stopPropagation();
      openWorkspaceProjectActions(
        project.id,
        event.clientX,
        event.clientY
      );
    });
    list.append(row);
  }
  column.append(list);
  return column;
}

function openTicketDetailWindow(ticketId, managerId) {
  const id = String(ticketId || '').trim();
  if (!id) return;
  if (window.yah?.openTicketWindow) {
    Promise.resolve(window.yah.openTicketWindow(id, managerId || '')).catch(
      (error) => console.error('open ticket window failed', error)
    );
    return;
  }
  const url = new URL('/ticket.html', location.href);
  url.searchParams.set('ticketId', id);
  if (managerId) url.searchParams.set('managerId', managerId);
  window.open(url.toString(), '_blank');
}

async function openManagerDraftTicket(managerId) {
  const id = String(managerId || '').trim();
  if (!id) return;
  try {
    const data = await requestJson(
      `/api/tickets?managerId=${encodeURIComponent(id)}`
    );
    const draft = (data?.tickets || []).find(
      (ticket) => ticket.status === 'draft'
    );
    if (!draft?.id) return;
    if (typeof window.yahOpenTicket === 'function') {
      window.yahOpenTicket(draft.id);
    } else {
      openTicketDetailWindow(draft.id, id);
    }
  } catch (error) {
    console.error('open manager draft ticket failed', error);
  }
}

const WORKSPACE_TABS = [
  { id: 'interactions', label: '工单' },
  { id: 'tasks', label: '任务' },
  { id: 'git', label: 'Git' },
  { id: 'background', label: '后台任务' },
  { id: 'knowledge', label: '项目知识', divider: true },
];

const WORKSPACE_DETAIL_TABS = {
  ticket: [
    { id: 'overview', label: '概览' },
    { id: 'thinking', label: '思考' },
    { id: 'tasks', label: '任务' },
    { id: 'reports', label: '报告' },
    { id: 'flow', label: '流转' },
  ],
  task: [
    { id: 'overview', label: '概览' },
    { id: 'conversation', label: '对话' },
  ],
};

function warmWorkspaceTabs(manager) {
  if (!manager?.id || warmWorkspaceTabs.managerId === manager.id) return;
  warmWorkspaceTabs.managerId = manager.id;
  setTimeout(() => {
    if (!canvasOverlayOpen() || !canvasWorkspaceMode()) return;
    const context = canvasState.workspaceContext;
    if (!context?.manager || context.manager.id !== manager.id) return;
    void workspaceTabPage(manager, 'git');
    void workspaceTabPage(manager, 'knowledge');
    preloadInlineFrame(
      `/tasks.html?embed=1&managerId=${encodeURIComponent(manager.id)}`
    );
    const background = (context.systemNodes || []).find(
      (node) => node.type === 'background'
    );
    if (background) {
      preloadInlineFrame(
        `/?systemNode=${encodeURIComponent(background.id)}&embed=1`
      );
    }
  }, 1200);
}

function workspacePageKey(manager, tab) {
  return `${manager?.id || ''}:${tab}`;
}

function workspaceTabPage(manager, tab, systemNodes) {
  const key = workspacePageKey(manager, tab);
  let page = canvasState.workspacePages.get(key);
  if (page) {
    page.__activate?.();
    return page;
  }
  if (tab === 'interactions') page = workspaceHomePage(manager);
  else if (tab === 'knowledge') page = workspaceKnowledgePage(manager);
  else if (tab === 'git') page = workspaceGitPage(manager);
  else return null;
  page.dataset.workspaceTab = tab;
  canvasState.workspacePages.set(key, page);
  page.__activate?.();
  return page;
}

function showWorkspaceListPage(list, manager, tab, systemNodes) {
  const page = workspaceTabPage(manager, tab, systemNodes);
  if (!page) return null;
  for (const child of [...list.children]) {
    if (child.dataset.workspaceTab) {
      child.style.display = 'none';
    } else if (!child.classList.contains('workspace-home-composer')) {
      child.remove();
    }
  }
  if (page.parentElement !== list) list.append(page);
  page.style.display = '';
  page.__activate?.();
  return page;
}

function workspaceComposerFor(manager) {
  const key = String(manager?.id || '');
  let composer = canvasState.workspaceComposers.get(key);
  if (!composer) {
    composer = workspaceHomeComposer(manager);
    canvasState.workspaceComposers.set(key, composer);
  }
  return composer;
}

function setWorkspaceComposerVisible(column, manager, visible) {
  const composer = workspaceComposerFor(manager);
  if (composer.parentElement !== column) column.append(composer);
  composer.style.display = visible ? '' : 'none';
}

function workspaceRenderMain() {
  const context = canvasState.workspaceContext;
  if (!context?.manager) {
    renderCanvas();
    return;
  }
  const current = canvasDom.nodes?.querySelector(
    '.workspace-group > .workspace-main'
  );
  if (!current) {
    renderCanvas();
    return;
  }
  const next = workspaceMain(
    context.manager,
    context.project,
    context.systemNodes
  );
  const motion = canvasState.workspaceTabMotion;
  canvasState.workspaceTabMotion = '';
  if (motion) next.classList.add(`tab-motion-${motion}`);
  current.replaceWith(next);
  requestAnimationFrame(() => {
    void ensureWorkspaceTabContent(
      context.manager,
      context.systemNodes
    );
    requestAnimationFrame(placeInlineChatHost);
  });
}

function workspaceSetTab(tab, manager) {
  const next = String(tab || '').trim();
  if (!WORKSPACE_TABS.some((item) => item.id === next)) return;
  if (canvasState.workspacePage === next) return;
  canvasState.workspacePage = next;
  canvasState.workspaceTicketId = null;
  canvasState.workspaceTaskId = null;
  canvasState.workspaceDetailTab = 'overview';
  if (next === 'interactions') canvasState.homeTicketId = null;
  for (const button of canvasDom.nodes?.querySelectorAll(
    '.workspace-project-tool[data-tab]'
  ) || []) {
    button.classList.toggle('active', button.dataset.tab === next);
  }
  const list = canvasDom.nodes?.querySelector('.workspace-main-list');
  if (!list) {
    workspaceRenderMain();
    return;
  }
  const systemNodes = canvasState.workspaceContext?.systemNodes || [];
  if (next === 'tasks' || next === 'background') {
    setWorkspaceComposerVisible(list.parentElement, manager, false);
    list.classList.remove('has-inline');
    canvasState.inlineDetailOpen = false;
    void ensureWorkspaceTabContent(manager, systemNodes);
    requestAnimationFrame(placeInlineChatHost);
    return;
  }
  canvasState.inlineDetailOpen = false;
  suspendInlineFrames();
  canvasState.inlineHost?.classList.add('hidden');
  list.classList.remove('has-inline');
  setWorkspaceComposerVisible(
    list.parentElement,
    manager,
    next === 'interactions'
  );
  showWorkspaceListPage(list, manager, next, systemNodes);
  requestAnimationFrame(placeInlineChatHost);
}

function workspaceDetailKind() {
  if (
    canvasState.workspacePage === 'tickets' &&
    canvasState.workspaceTicketId
  ) {
    return 'ticket';
  }
  if (canvasState.workspacePage === 'tasks' && canvasState.workspaceTaskId) {
    return 'task';
  }
  return '';
}

function workspacePostDetailTab(tab) {
  const frame = canvasState.inlineActiveFrame;
  if (!frame) return;
  try {
    frame.contentWindow?.postMessage(
      { type: 'yah:detail-tab', tab },
      window.location.origin
    );
  } catch {
    /* ignore cross-window failures */
  }
}

function workspaceDetailTabBar(kind) {
  const bar = el(
    'div',
    'workspace-project-toolbar workspace-project-tabs workspace-detail-tabs'
  );
  const back = el(
    'button',
    'workspace-project-tool workspace-detail-back',
    '返回'
  );
  back.type = 'button';
  back.title = kind === 'ticket' ? '返回工单' : '返回任务列表';
  back.setAttribute('aria-label', back.title);
  back.addEventListener('click', () => {
    if (kind === 'ticket') workspaceCloseTicket();
    else workspaceCloseTask();
  });
  bar.append(back);
  for (const tab of WORKSPACE_DETAIL_TABS[kind] || []) {
    const button = el(
      'button',
      'workspace-project-tool workspace-detail-tab',
      tab.label
    );
    button.type = 'button';
    button.dataset.detailTab = tab.id;
    button.classList.toggle(
      'active',
      canvasState.workspaceDetailTab === tab.id
    );
    button.addEventListener('click', () => {
      if (canvasState.workspaceDetailTab === tab.id) return;
      canvasState.workspaceDetailTab = tab.id;
      for (const item of bar.querySelectorAll('.workspace-detail-tab')) {
        item.classList.toggle(
          'active',
          item.dataset.detailTab === tab.id
        );
      }
      workspacePostDetailTab(tab.id);
    });
    bar.append(button);
  }
  return bar;
}

function workspaceProjectTabs(manager, systemNodes) {
  const detail = workspaceDetailKind();
  if (detail) return workspaceDetailTabBar(detail);
  const bar = el('div', 'workspace-project-toolbar workspace-project-tabs');
  const background =
    (systemNodes || []).find((node) => node.type === 'background') || null;
  for (const tab of WORKSPACE_TABS) {
    if (tab.divider) {
      bar.append(el('span', 'workspace-tab-divider'));
    }
    const button = el('button', 'workspace-project-tool');
    button.type = 'button';
    button.dataset.tab = tab.id;
    button.textContent = tab.label;
    button.classList.toggle(
      'active',
      canvasState.workspacePage === tab.id
    );
    button.disabled = tab.id === 'background' && !background;
    button.addEventListener('click', () => workspaceSetTab(tab.id, manager));
    bar.append(button);
  }
  return bar;
}

function workspaceReportTime(at) {
  const stamp = Number(at);
  if (!Number.isFinite(stamp) || stamp <= 0) return '';
  return new Date(stamp).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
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

function workspaceFirstProgressSentence(value, limit = 160) {
  const plain = String(value || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^#{1,6}.*$/gm, ' ')
    .replace(/[*_~`>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const sentence = (
    plain.match(/^[\s\S]*?[。！？.!?](?:\s|$)/)?.[0] || plain
  ).trim();
  return sentence.length > limit ? `${sentence.slice(0, limit)}…` : sentence;
}

function workspaceProgressHeadline(ticket, fallback = '') {
  const headline = String(ticket?.statusHeadline || '').trim();
  const bare = headline.replace(/[。.!！]+$/, '').trim();
  if (headline && !GENERIC_PROGRESS_HEADLINES.has(bare)) return headline;
  return (
    workspaceFirstProgressSentence(ticket?.statusDetail) ||
    headline ||
    fallback
  );
}

function workspaceReportCategory(report) {
  const value = String(report?.category || '').trim().toLowerCase();
  if (value === 'process' || value === 'progress' || value === 'report') {
    return value;
  }
  const kind = String(report?.kind || '').trim();
  if (
    kind === 'progress' ||
    kind === 'result' ||
    kind === 'accept' ||
    kind === 'check' ||
    kind === 'complete'
  ) {
    return 'progress';
  }
  if (
    kind === 'report' ||
    kind === 'question' ||
    kind === 'answer' ||
    kind === 'blocked' ||
    kind === 'error'
  ) {
    return 'report';
  }
  return 'process';
}

function workspaceReportScope(report) {
  const value = String(report?.scope || '').trim().toLowerCase();
  if (value === 'task' || value === 'ticket') return value;
  return report?.actor?.role === 'task' ? 'task' : 'ticket';
}

function workspaceReportCategoryLabel(category) {
  if (category === 'progress') return '进度';
  if (category === 'report') return '报告';
  return '流程';
}

function workspaceReportReadLabel(report) {
  return report?.readAt ? '已阅读' : '未阅读';
}

function workspaceReportReadClass(report) {
  return report?.readAt ? 'is-read' : 'is-unread';
}

function workspaceTicketStatusLabel(status) {
  const labels = {
    draft: '未开始',
    submitted: '已提交',
    analyzing: '分析中',
    dispatched: '已派发',
    planning: '拆分中',
    assigned: '已分配',
    in_progress: '执行中',
    review: '待验收',
    blocked: '阻塞',
    done: '已完成',
    cancelled: '已取消',
    created: '待开始',
    running: '运行中',
    error: '出错',
  };
  return labels[status] || status || '未知';
}

function workspaceTicketStatusTone(status) {
  if (status === 'done') return 'done';
  if (status === 'blocked' || status === 'cancelled' || status === 'error') {
    return 'error';
  }
  if (status === 'review') return 'review';
  if (
    status === 'in_progress' ||
    status === 'analyzing' ||
    status === 'planning' ||
    status === 'assigned' ||
    status === 'dispatched' ||
    status === 'running'
  ) {
    return 'active';
  }
  return 'idle';
}

function workspaceTicketPublishedAt(ticket) {
  return Number(
    ticket?.publishedAt || ticket?.createdAt || ticket?.updatedAt || 0
  );
}

function workspaceTicketStatusCard(ticket) {
  if (!ticket) return null;
  const headline = String(ticket.statusHeadline || '').trim();
  const detail = String(ticket.statusDetail || '').trim();
  const next = String(ticket.statusNext || '').trim();
  const needs = String(ticket.statusNeeds || '').trim();
  if (!headline && !detail && !next && !needs) return null;
  const card = el('section', 'workspace-home-status');
  const head = el('div', 'workspace-home-status-head');
  head.append(el('span', 'workspace-home-status-title', '当前进度'));
  if (ticket.statusAt) {
    head.append(
      el(
        'span',
        'workspace-home-status-time',
        workspaceReportTime(ticket.statusAt)
      )
    );
  }
  card.append(head);
  if (headline) {
    card.append(el('div', 'workspace-home-status-headline', headline));
  }
  if (detail) {
    card.append(el('div', 'workspace-home-status-detail', detail));
  }
  if (next) {
    card.append(
      el('div', 'workspace-home-status-line', `下一步：${next}`)
    );
  }
  if (needs) {
    card.append(
      el('div', 'workspace-home-status-line is-needs', `需要你：${needs}`)
    );
  }
  return card;
}

function workspaceHomeCategoryLabel(category) {
  return category === 'question'
    ? '问卷'
    : workspaceReportCategoryLabel(category);
}

function workspaceHomeItemTitle(item) {
  if (!item) return '';
  if (item.type === 'question') return item.node?.title || '问卷';
  return item.report?.title || '进展报告';
}

function workspaceHomeItemCard(item, openIds, options = {}) {
  if (item.type === 'question') {
    return workspaceQuestionFeedCard(item.node, openIds);
  }
  return workspaceReportCard(item.report, options);
}

function workspaceMarkReportRead(report, node) {
  if (!report?.id || report.readAt) return;
  report.readAt = Date.now();
  if (node) {
    node.textContent = '已阅读';
    node.classList.remove('is-unread');
    node.classList.add('is-read');
  }
  Promise.resolve(
    requestJson('/api/reports/read', {
      method: 'POST',
      body: { reportId: report.id },
    })
  ).catch(() => {
    /* keep local read state */
  });
}

function workspaceReportExcerpt(report) {
  const provided = String(report?.excerpt || '').trim();
  if (provided) return provided;
  const plain =
    typeof window.YahMarkdown?.plain === 'function'
      ? window.YahMarkdown.plain(report?.summary || '')
      : String(report?.summary || '');
  const oneLine = plain.replace(/\s+/g, ' ').trim();
  return oneLine.length > 160 ? `${oneLine.slice(0, 160)}…` : oneLine;
}

function workspaceReportCard(report, options = {}) {
  const item = el('div', 'workspace-report-item');
  const card = el(
    'button',
    `workspace-report-card${options.compact ? ' is-task-report' : ''}`
  );
  card.type = 'button';
  card.setAttribute(
    'aria-label',
    `阅读报告：${report.title || '进展报告'}`
  );
  const category = workspaceReportCategory(report);
  const scope = workspaceReportScope(report);
  card.dataset.category = category;
  card.dataset.scope = scope;
  card.dataset.reportId = report.id || '';
  card.dataset.reportAt = String(report.at || '');

  card.append(el('span', 'workspace-report-title', report.title || '进展报告'));
  const excerpt = workspaceReportExcerpt(report);
  if (excerpt) {
    card.append(el('span', 'workspace-report-excerpt', excerpt));
  }
  const foot = el('span', 'workspace-report-foot');
  const footLeft = el('span', 'workspace-report-foot-left');
  const read = el(
    'span',
    `workspace-report-read ${workspaceReportReadClass(report)}`,
    workspaceReportReadLabel(report)
  );
  footLeft.append(
    el(
      'span',
      `workspace-report-category-text tone-${category}`,
      workspaceReportCategoryLabel(category)
    ),
    read
  );
  foot.append(footLeft, el('span', 'workspace-report-time', workspaceReportTime(report.at)));
  card.append(foot);

  card.addEventListener('click', () => {
    workspaceMarkReportRead(report, read);
    if (card.classList.contains('is-open')) {
      card.classList.remove('is-open');
      card.setAttribute('aria-expanded', 'false');
      inline.classList.add('hidden');
      return;
    }
    card.classList.add('is-open');
    card.setAttribute('aria-expanded', 'true');
    inline.classList.remove('hidden');
    void loadInline();
  });
  card.setAttribute('aria-expanded', 'false');
  const inline = el('div', 'workspace-report-inline hidden');
  let inlineLoaded = false;
  let inlineLoading = false;
  const loadInline = async () => {
    if (inlineLoaded || inlineLoading) return;
    inlineLoading = true;
    inline.replaceChildren(
      el('div', 'workspace-report-loading', '正在加载报告…')
    );
    try {
      let detail = report;
      if (report.id) {
        const data = await requestJson(
          `/api/reports/${encodeURIComponent(report.id)}`
        );
        if (data?.report) detail = data.report;
      }
      const source = [
        String(detail.summary || detail.content || ''),
        detail.note ? `\n\n---\n\n${String(detail.note)}` : '',
      ]
        .join('')
        .trim();
      const body = el('div', 'workspace-report-inline-body md-body');
      if (typeof window.YahMarkdown?.render === 'function') {
        window.YahMarkdown.render(
          body,
          source || excerpt || '没有报告内容'
        );
      } else {
        body.textContent = source || excerpt || '没有报告内容';
      }
      inline.replaceChildren(body);
      inlineLoaded = true;
    } catch (error) {
      inline.replaceChildren(
        el(
          'div',
          'workspace-report-inline-error',
          `报告加载失败：${error.message}`
        )
      );
    } finally {
      inlineLoading = false;
    }
  };
  item.append(card, inline);
  return item;
}

function workspaceHomeFoldedGroup(label, items, openIds, extraClass = '') {
  const details = document.createElement('details');
  details.className = `workspace-task-reports${
    extraClass ? ` ${extraClass}` : ''
  }`;
  const summary = document.createElement('summary');
  const toggle = el('span', 'workspace-task-reports-toggle', '展开');
  const latest = items[0] || null;
  summary.append(
    el('span', 'workspace-task-reports-label', label),
    el('span', 'workspace-task-reports-count', `${items.length} 份`),
    el(
      'span',
      'workspace-task-reports-latest',
      latest ? `最新：${workspaceHomeItemTitle(latest)}` : ''
    ),
    toggle
  );
  details.append(summary);
  const list = el('div', 'workspace-task-reports-list');
  for (const item of items) {
    list.append(workspaceHomeItemCard(item, openIds, { compact: true }));
  }
  details.append(list);
  details.addEventListener('toggle', () => {
    toggle.textContent = details.open ? '收起' : '展开';
  });
  return details;
}

function questionTimeoutLabel(seconds) {
  const value = Math.max(15, Math.min(3600, Math.round(Number(seconds) || 300)));
  if (value < 60) return `${value} 秒`;
  if (value % 60 === 0) return `${value / 60} 分钟`;
  return `${Math.floor(value / 60)} 分 ${value % 60} 秒`;
}

function workspaceQuestionSection(nodes, onResolved, tickets = []) {
  const pending = (nodes || []).filter(
    (node) => node.type === 'questionnaire' && node.status === 'pending'
  );
  if (pending.length === 0) return null;
  const section = el('div', 'workspace-home-questions');
  section.dataset.pendingKind = 'questions';
  for (const node of pending) {
    const questions = Array.isArray(node.payload?.questions)
      ? node.payload.questions
      : [];
    if (questions.length === 0) continue;
    const card = el('section', 'workspace-question-card');
    card.dataset.nodeId = node.id;
    card.dataset.ticketId = String(
      node.payload?.ticketId || node.ticketId || ''
    );
    const questionId = String(node.payload?.questionId || '').trim();
    const mode = node.payload?.mode === 'timed' ? 'timed' : 'blocking';
    const timeoutSeconds = Number(node.payload?.timeoutSeconds) || 300;
    const ticket = tickets.find(
      (item) => item.id === String(node.payload?.ticketId || '')
    );
    const source = [ticket?.key, node.payload?.sourceTitle]
      .filter(Boolean)
      .join(' · ');
    const head = el('div', 'workspace-question-head');
    head.append(
      el('span', 'workspace-question-title', node.title || '提问'),
      el('span', 'workspace-question-source', source)
    );
    card.append(head);
    card.append(
      el(
        'div',
        `workspace-question-mode ${mode}`,
        mode === 'timed'
          ? `限时问卷 · 无操作 ${questionTimeoutLabel(timeoutSeconds)}后自动继续`
          : '不限时问卷 · 永久等待回答'
      )
    );
    if (mode === 'timed' && questionId) {
      let lastHeartbeat = 0;
      const heartbeat = () => {
        const now = Date.now();
        if (now - lastHeartbeat < 700) return;
        lastHeartbeat = now;
        requestJson(
          `/api/questions/${encodeURIComponent(questionId)}/heartbeat`,
          { method: 'POST' }
        ).catch(() => {});
      };
      card.addEventListener('pointerdown', heartbeat);
      card.addEventListener('keydown', heartbeat);
      card.addEventListener('input', heartbeat);
      card.addEventListener('change', heartbeat);
      card.addEventListener('focusin', heartbeat);
      card.addEventListener('wheel', heartbeat, { passive: true });
    }
    const custom = [];
    questions.forEach((raw, index) => {
      const question =
        typeof raw === 'string' ? { question: raw, options: [] } : raw || {};
      const item = el('div', 'workspace-question-item');
      item.append(
        el(
          'div',
          'workspace-question-text',
          `${index + 1}. ${String(question.question || '').trim()}`
        )
      );
      const options = Array.isArray(question.options) ? question.options : [];
      if (options.length > 0) {
        const group = el('div', 'workspace-question-options');
        const type = question.multiple === true ? 'checkbox' : 'radio';
        options.forEach((option) => {
          const labelText = String(option?.label || '').trim();
          if (!labelText) return;
          const label = el('label', 'workspace-question-option');
          const input = document.createElement('input');
          input.type = type;
          input.name = `${node.id}-${index}`;
          input.value = labelText;
          label.append(input, el('span', '', labelText));
          if (option.description) {
            label.append(
              el('span', 'workspace-question-option-desc', option.description)
            );
          }
          group.append(label);
        });
        item.append(group);
      }
      const input = document.createElement('input');
      input.className = 'workspace-question-input';
      input.type = 'text';
      input.placeholder = '其他回答（可选）';
      custom[index] = input;
      item.append(input);
      card.append(item);
    });
    const foot = el('div', 'workspace-question-foot');
    const error = el('span', 'workspace-question-error', '');
    const submit = el('button', 'workspace-knowledge-button primary', '提交回答');
    submit.type = 'button';
    submit.addEventListener('click', async () => {
      submit.disabled = true;
      error.textContent = '';
      const answers = questions.map((raw, index) => {
        const selected = [];
        card
          .querySelectorAll(`input[name="${node.id}-${index}"]:checked`)
          .forEach((input) => selected.push(input.value));
        const typed = String(custom[index]?.value || '').trim();
        if (typed) selected.push(typed);
        return [...new Set(selected)];
      });
      if (!questionId) {
        error.textContent = '提问 ID 缺失';
        submit.disabled = false;
        return;
      }
      try {
        await requestJson(
          `/api/questions/${encodeURIComponent(questionId)}`,
          { method: 'POST', body: { answers } }
        );
        dismissNotification(`node:${node.id}`);
        card.remove();
        onResolved?.();
      } catch (submitError) {
        error.textContent = submitError.message;
        submit.disabled = false;
      }
    });
    foot.append(error, submit);
    card.append(foot);
    section.append(card);
  }
  return section.children.length > 0 ? section : null;
}

function workspaceQuestionAnswerList(node, index) {
  const raw = Array.isArray(node.payload?.answers)
    ? node.payload.answers[index]
    : null;
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item ?? '').trim()).filter(Boolean);
  }
  if (raw && typeof raw === 'object') {
    const value = raw.answer ?? raw.value ?? raw.text ?? '';
    const text = String(value ?? '').trim();
    return text ? [text] : [];
  }
  const text = String(raw ?? '').trim();
  return text ? [text] : [];
}

function questionnaireIsRead(node) {
  const payload = node?.payload || {};
  if (payload.resolvedBy === 'llm' || payload.timedOut === true) {
    return false;
  }
  if (payload.resolvedBy === 'user') return true;
  if (payload.cancelled === true) return false;
  if (payload.resolvedAt) {
    const questions = Array.isArray(payload.questions)
      ? payload.questions
      : [];
    return questions.some(
      (_question, index) => workspaceQuestionAnswerList(node, index).length > 0
    );
  }
  return false;
}

function questionnairePurpose(node) {
  const questions = Array.isArray(node?.payload?.questions)
    ? node.payload.questions
    : [];
  for (const raw of questions) {
    const item = typeof raw === 'string' ? { question: raw } : raw || {};
    const purpose = String(item.question || item.header || '').trim();
    if (purpose) return purpose;
  }
  return String(node?.payload?.sourceTitle || node?.title || '用于确认下一步').trim();
}

function workspaceQuestionFeedCard(node, openIds = null) {
  const questions = Array.isArray(node.payload?.questions)
    ? node.payload.questions
    : [];
  const at =
    Number(node.payload?.resolvedAt) ||
    Number(node.updatedAt) ||
    Number(node.createdAt) ||
    0;
  const details = document.createElement('details');
  details.className = 'workspace-report-card workspace-feed-question';
  details.dataset.reportId = node.id || '';
  details.dataset.reportAt = String(at);

  const summary = document.createElement('summary');
  summary.className = 'workspace-feed-question-summary';
  const read = questionnaireIsRead(node);
  const readNode = el(
    'span',
    `workspace-report-read ${read ? 'is-read' : 'is-unread'}`,
    read ? '已阅读' : '未阅读'
  );
  summary.append(
    el('span', 'workspace-report-title', node.title || '问卷'),
    el(
      'span',
      'workspace-report-excerpt',
      questionnairePurpose(node)
    )
  );
  const foot = el('span', 'workspace-report-foot');
  const footLeft = el('span', 'workspace-report-foot-left');
  footLeft.append(
    el('span', 'workspace-report-category-text tone-question', '问卷'),
    readNode
  );
  foot.append(
    footLeft,
    el('span', 'workspace-report-time', workspaceReportTime(at))
  );
  summary.append(foot);
  details.append(summary);

  const body = el('div', 'workspace-feed-question-body');
  if (questions.length === 0) {
    body.append(el('div', 'workspace-question-record-empty', '没有题目内容'));
  }
  questions.forEach((raw, index) => {
    const question = typeof raw === 'string' ? { question: raw } : raw || {};
    const item = el('div', 'workspace-question-record-item');
    item.append(
      el(
        'div',
        'workspace-question-record-question',
        `${index + 1}. ${String(question.question || '').trim()}`
      )
    );
    const answers = workspaceQuestionAnswerList(node, index);
    item.append(
      el(
        'div',
        'workspace-question-record-answer',
        answers.length > 0
          ? `回答：${answers.join('、')}`
          : node.payload?.cancelled
            ? '回答：未回答（已取消）'
            : '回答：未回答'
      )
    );
    body.append(item);
  });
  details.append(body);

  details.open = Boolean(openIds?.has(node.id));
  details.addEventListener('toggle', () => {
    if (details.open) openIds?.add(node.id);
    else openIds?.delete(node.id);
  });
  return details;
}

function workspaceApprovalSection(nodes, onResolved) {
  const pending = (nodes || []).filter(
    (node) => node.type === 'approval' && node.status === 'pending'
  );
  if (pending.length === 0) return null;
  const section = el('div', 'workspace-home-questions');
  section.dataset.pendingKind = 'approvals';
  section.append(
    el(
      'div',
      'workspace-pending-head',
      `需要你确认 · ${pending.length}`
    )
  );
  for (const node of pending) {
    const card = el('section', 'workspace-question-card');
    card.dataset.nodeId = node.id;
    const head = el('div', 'workspace-question-head');
    head.append(
      el('span', 'workspace-question-title', node.title || '审批'),
      el('span', 'workspace-question-source', node.payload?.sourceTitle || '')
    );
    card.append(head);
    const detail = [
      node.payload?.tool ? `工具：${node.payload.tool}` : '',
      node.payload?.path ? `路径：${node.payload.path}` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    if (detail) card.append(el('div', 'workspace-question-text', detail));
    const foot = el('div', 'workspace-question-foot');
    const error = el('span', 'workspace-question-error', '');
    const allow = el('button', 'workspace-knowledge-button primary', '允许一次');
    allow.type = 'button';
    const deny = el('button', 'workspace-knowledge-button danger', '拒绝');
    deny.type = 'button';
    const decide = async (action) => {
      allow.disabled = true;
      deny.disabled = true;
      error.textContent = '';
      try {
        await requestJson(
          `/api/system-nodes/${encodeURIComponent(node.id)}/action`,
          { method: 'POST', body: { action } }
        );
        dismissNotification(`node:${node.id}`);
        card.remove();
        onResolved?.();
      } catch (submitError) {
        error.textContent = submitError.message;
        allow.disabled = false;
        deny.disabled = false;
      }
    };
    allow.addEventListener('click', () => void decide('approve'));
    deny.addEventListener('click', () => void decide('deny'));
    foot.append(error, allow, deny);
    card.append(foot);
    section.append(card);
  }
  return section.children.length > 0 ? section : null;
}

function refreshWorkspaceHomeFeed() {
  if (typeof canvasState.homeFeedRefresh === 'function') {
    canvasState.homeFeedRefresh();
  }
}

function workspaceHomePage(manager) {
  const page = el('div', 'workspace-home-page');
  const pendingHost = el('div', 'workspace-home-questions-host');
  const contextHost = el('div', 'workspace-home-context');
  const feed = el('div', 'workspace-home-feed');
  const feedWrap = el('div', 'workspace-home-feed-wrap');
  feedWrap.append(feed);
  page.append(pendingHost, contextHost, feedWrap);

  const ARCHIVE_PAGE_SIZE = 10;
  let signature = '';
  let pendingSignature = '';
  let lastSelection = null;
  let loading = false;
  let gitWarmed = false;
  let archivedExtra = [];
  let archivedTotal = 0;
  let archivedLoading = false;
  let archivedLoadedAt = 0;
  let keepArchiveScroll = false;
  const openQuestionIds = new Set();
  const categories = ['progress', 'report', 'question', 'process'];
  const reportNav = window.YahMountainNav?.attach({
    scroll: feed,
    host: feedWrap,
    targets: () =>
      feed.querySelectorAll(
        '.workspace-home-category .workspace-report-card'
      ),
    mutationRoot: feed,
    subtree: true,
    label: '报告',
  });

  const renderHomeContext = (selectedTicket, tickets, statsByTicket) => {
    contextHost.replaceChildren();
    if (!selectedTicket) return;

    const bar = el('div', 'workspace-home-ticketbar');
    const back = el('button', 'workspace-home-ticketbar-back', '‹ 全部工单');
    back.type = 'button';
    back.title = '返回工单列表';
    back.addEventListener('click', () => {
      canvasState.homeTicketId = null;
      feed.scrollTop = 0;
      void load();
    });
    const key = el(
      'span',
      'workspace-home-ticketbar-key',
      selectedTicket.key || '工单'
    );
    const status = el(
      'span',
      `workspace-home-ticketbar-status tone-${workspaceTicketStatusTone(
        selectedTicket.status
      )}`,
      workspaceTicketStatusLabel(selectedTicket.status)
    );
    const title = el(
      'span',
      'workspace-home-ticketbar-title',
      selectedTicket.title || '未命名工单'
    );
    title.title = selectedTicket.title || '';
    bar.append(back, key, status, title);

    if (tickets.length > 1) {
      const switcher = document.createElement('select');
      switcher.className = 'workspace-home-ticket-switcher';
      switcher.setAttribute('aria-label', '切换工单');
      const ordered = tickets
        .slice()
        .sort(
          (left, right) =>
            (right.updatedAt || 0) - (left.updatedAt || 0)
        );
      for (const ticket of ordered) {
        const option = document.createElement('option');
        option.value = ticket.id;
        const unread = statsByTicket.get(ticket.id)?.unread || 0;
        option.textContent = `${ticket.key || '工单'} · ${
          ticket.title || '未命名'
        }${unread > 0 ? `（未读 ${unread}）` : ''}`;
        switcher.append(option);
      }
      switcher.value = selectedTicket.id;
      switcher.addEventListener('change', () => {
        const nextId = String(switcher.value || '').trim();
        if (!nextId || nextId === selectedTicket.id) return;
        canvasState.homeTicketId = nextId;
        feed.scrollTop = 0;
        void load();
      });
      bar.append(switcher);
    }

    const open = el('button', 'workspace-home-ticketbar-open', '工单详情');
    open.type = 'button';
    open.addEventListener('click', () => {
      if (typeof window.yahOpenTicket === 'function') {
        window.yahOpenTicket(selectedTicket.id);
      } else {
        openTicketDetailWindow(selectedTicket.id, manager.id);
      }
    });
    bar.append(open);
    contextHost.append(bar);
  };

  const renderOverview = (rows) => {
    if (rows.length === 0) {
      feed.append(el('div', 'workspace-home-empty', '还没有工单'));
      return;
    }
    const ordered = [...rows].sort(
      (left, right) =>
        workspaceTicketPublishedAt(right.ticket) -
        workspaceTicketPublishedAt(left.ticket)
    );
    const list = el('div', 'workspace-home-ticket-list');
    const appendRow = (row) => {
      const ticket = row.ticket;
      const card = el('button', 'workspace-home-ticket-card');
      card.type = 'button';
      const title = el(
        'span',
        'workspace-home-ticket-title',
        ticket.title || '未命名工单'
      );
      title.title = ticket.title || '';
      card.append(title);

      const statusLine = workspaceProgressHeadline(
        ticket,
        row.latest ? workspaceHomeItemTitle(row.latest) : '还没有进展'
      );
      card.append(
        el('span', 'workspace-home-ticket-focus', statusLine)
      );

      const foot = el('span', 'workspace-home-ticket-foot');
      const footLeft = el('span', 'workspace-home-ticket-foot-left');
      footLeft.append(
        el(
          'span',
          `workspace-home-ticket-status tone-${workspaceTicketStatusTone(
            ticket.status
          )}`,
          workspaceTicketStatusLabel(ticket.status)
        ),
        el('span', 'workspace-home-ticket-key', ticket.key || '工单')
      );
      foot.append(footLeft);
      const at = workspaceTicketPublishedAt(ticket);
      if (at) {
        foot.append(
          el(
            'span',
            'workspace-home-ticket-time',
            workspaceReportTime(at)
          )
        );
      }
      card.append(foot);
      card.addEventListener('click', () => {
        if (typeof window.yahOpenTicket === 'function') {
          window.yahOpenTicket(ticket.id);
        } else {
          openTicketDetailWindow(ticket.id, manager.id);
        }
      });
      list.append(card);
    };
    const active = ordered.filter((row) => row.ticket.status !== 'done');
    const archived = ordered.filter((row) => row.ticket.status === 'done');
    for (const row of active) appendRow(row);
    if (archived.length > 0) {
      const divider = el('div', 'workspace-home-ticket-archive');
      divider.append(
        el('span', 'workspace-home-ticket-archive-label', '归档')
      );
      list.append(divider);
      for (const row of archived) appendRow(row);
    }
    feed.append(list);
  };

  const renderTicketFeed = (ticket, stats) => {
    if (!stats) return;
    const statusCard = workspaceTicketStatusCard(ticket);
    if (statusCard) feed.append(statusCard);
    let rendered = 0;
    for (const category of categories) {
      const group = stats.ticketLevel.filter(
        (item) => item.category === category
      );
      if (group.length === 0) continue;
      const section = el('section', 'workspace-home-category');
      section.dataset.category = category;
      const head = el('div', 'workspace-home-category-head');
      head.append(
        el(
          'span',
          `workspace-home-category-label tone-${category}`,
          workspaceHomeCategoryLabel(category)
        ),
        el(
          'span',
          'workspace-home-category-count',
          `${group.length} 份`
        )
      );
      const unread = group.filter((item) => !item.read).length;
      if (unread > 0) {
        head.append(
          el('span', 'workspace-home-category-unread', `${unread} 未读`)
        );
      }
      section.append(head);
      for (const item of group) {
        section.append(workspaceHomeItemCard(item, openQuestionIds));
      }
      feed.append(section);
      rendered += group.length;
    }
    if (stats.taskLevel.length > 0) {
      feed.append(
        workspaceHomeFoldedGroup(
          '任务报告',
          stats.taskLevel,
          openQuestionIds,
          'workspace-home-task-group'
        )
      );
      rendered += stats.taskLevel.length;
    }
    if (rendered === 0) {
      feed.append(
        el('div', 'workspace-home-empty', '这个工单还没有报告')
      );
    }
  };

  const load = async () => {
    if (loading || !canvasOverlayOpen() || document.hidden) return;
    loading = true;
    try {
      const includeTicketId = String(canvasState.homeTicketId || '').trim();
      const [reportsResult, nodesResult, ticketsResult] = await Promise.all([
        requestJson(
          `/api/reports?managerId=${encodeURIComponent(manager.id)}&limit=200&summary=1`
        ),
        requestJson(
          `/api/system-nodes?managerId=${encodeURIComponent(manager.id)}&summary=1`
        ),
        requestJson(
          `/api/tickets?managerId=${encodeURIComponent(
            manager.id
          )}&summary=1&archivedLimit=${ARCHIVE_PAGE_SIZE}${
            includeTicketId
              ? `&includeTicketId=${encodeURIComponent(includeTicketId)}`
              : ''
          }`
        ),
      ]);
      const items = Array.isArray(reportsResult?.reports)
        ? reportsResult.reports
        : [];
      const nodes = Array.isArray(nodesResult?.nodes) ? nodesResult.nodes : [];
      const baseTickets = Array.isArray(ticketsResult?.tickets)
        ? ticketsResult.tickets
        : [];
      const baseIds = new Set(baseTickets.map((ticket) => ticket.id));
      archivedExtra = archivedExtra.filter(
        (ticket) => !baseIds.has(ticket.id)
      );
      const tickets = [...baseTickets, ...archivedExtra];
      if (Number.isFinite(Number(ticketsResult?.archivedTotal))) {
        archivedTotal = Number(ticketsResult.archivedTotal);
      }
      if (notificationState.primedManagerId !== manager.id) {
        notificationState.seenTickets.clear();
        notificationState.seenReports.clear();
        notificationState.primedManagerId = manager.id;
      }
      for (const ticket of tickets) {
        if (!notificationState.seenTickets.has(ticket.id)) {
          notificationState.seenTickets.set(ticket.id, ticket.status);
        }
      }
      for (const report of items) {
        const ticketId = String(report.ticketId || '');
        if (!ticketId || !report.id) continue;
        const previous = notificationState.seenReports.get(ticketId);
        const at = Number(report.at) || 0;
        if (!previous || at >= previous.at) {
          notificationState.seenReports.set(ticketId, {
            id: report.id,
            at,
          });
        }
      }
      const pendingApprovals = nodes.filter(
        (node) => node.type === 'approval' && node.status === 'pending'
      );
      const pendingQuestions = nodes.filter(
        (node) => node.type === 'questionnaire' && node.status === 'pending'
      );
      const historyQuestions = nodes.filter(
        (node) => node.type === 'questionnaire' && node.status !== 'pending'
      );

      const sessionTickets = new Map();
      const taskTickets = new Map();
      for (const ticket of tickets) {
        const architectSession = String(
          ticket.architect?.sessionId || ''
        ).trim();
        if (architectSession) {
          sessionTickets.set(architectSession, {
            ticketId: ticket.id,
            scope: 'ticket',
          });
        }
        for (const task of ticket.taskSessions || []) {
          const target = { ticketId: ticket.id, scope: 'task' };
          const taskId = String(task.id || '').trim();
          const taskSession = String(task.sessionId || '').trim();
          if (taskId) taskTickets.set(taskId, target);
          if (taskSession) sessionTickets.set(taskSession, target);
        }
      }
      const attributeQuestion = (node) => {
        const taskId = String(
          node.taskId || node.payload?.taskId || ''
        ).trim();
        const sessionId = String(node.sessionId || '').trim();
        const storedTicketId = String(
          node.payload?.ticketId || node.ticketId || ''
        ).trim();
        if (storedTicketId) {
          const byTask =
            Boolean(taskId && taskTickets.has(taskId)) ||
            sessionTickets.get(sessionId)?.scope === 'task';
          return {
            ticketId: storedTicketId,
            scope: byTask ? 'task' : 'ticket',
          };
        }
        if (taskId && taskTickets.has(taskId)) return taskTickets.get(taskId);
        if (sessionId && sessionTickets.has(sessionId)) {
          return sessionTickets.get(sessionId);
        }
        if (sessionId === manager.id) {
          const requestedAt = Number(
            node.payload?.requestedAt || node.createdAt || 0
          );
          if (requestedAt > 0) {
            const candidate = tickets
              .filter((ticket) => (ticket.createdAt || 0) <= requestedAt)
              .sort(
                (left, right) =>
                  (right.createdAt || 0) - (left.createdAt || 0)
              )[0];
            if (candidate) {
              return { ticketId: candidate.id, scope: 'ticket' };
            }
          }
        }
        return { ticketId: null, scope: 'project' };
      };
      const questionTickets = new Map();
      for (const node of historyQuestions) {
        questionTickets.set(node.id, attributeQuestion(node));
      }

      const selectedId = String(canvasState.homeTicketId || '').trim();
      let selectedTicket =
        tickets.find((ticket) => ticket.id === selectedId) || null;
      if (!selectedTicket) canvasState.homeTicketId = null;

      const next = JSON.stringify({
        selected: selectedTicket?.id || '',
        reports: items.map((report) => [
          report.id,
          report.ticketId,
          report.scope,
          report.category,
          report.kind,
          report.at,
          report.title,
          report.summary,
          report.note,
          report.readAt,
        ]),
        questions: historyQuestions.map((node) => {
          const target = questionTickets.get(node.id);
          return [
            node.id,
            node.status,
            node.updatedAt,
            node.title,
            node.sessionId,
            node.taskId,
            target?.ticketId || '',
            target?.scope || 'project',
            node.payload?.questions,
            node.payload?.answers,
            node.payload?.sourceTitle,
            node.payload?.cancelled,
            node.payload?.resolvedAt,
            node.payload?.resolvedBy,
            node.payload?.timedOut,
            questionnaireIsRead(node),
          ];
        }),
        tickets: tickets.map((ticket) => [
          ticket.id,
          ticket.key,
          ticket.title,
          ticket.status,
          ticket.progress,
          ticket.statusHeadline || '',
          ticket.statusDetail || '',
          ticket.statusNext || '',
          ticket.statusNeeds || '',
          ticket.statusAt || 0,
          ticket.architect?.sessionId || '',
          ticket.updatedAt,
          ticket.createdAt,
          ticket.publishedAt || 0,
          (ticket.taskSessions || [])
            .map((task) => [
              task.id || '',
              task.sessionId || '',
              task.status || '',
            ])
            .join(','),
        ]),
      });
      if (next !== signature) {
        signature = next;
        const reportItems = items.map((report) => ({
          type: 'report',
          at: Number(report.at) || 0,
          report,
          ticketId: String(report.ticketId || ''),
          category: workspaceReportCategory(report),
          read: Boolean(report.readAt),
          scope: workspaceReportScope(report),
        }));
        const questionItems = historyQuestions.map((node) => ({
          type: 'question',
          at:
            Number(node.payload?.resolvedAt) ||
            Number(node.updatedAt) ||
            Number(node.createdAt) ||
            0,
          node,
          ticketId: questionTickets.get(node.id)?.ticketId || '',
          category: 'question',
          read: questionnaireIsRead(node),
          scope: questionTickets.get(node.id)?.scope || 'project',
        }));
        const itemsByTicket = new Map(
          tickets.map((ticket) => [ticket.id, []])
        );
        for (const item of [...reportItems, ...questionItems]) {
          const bucket = item.ticketId
            ? itemsByTicket.get(item.ticketId)
            : null;
          if (bucket) bucket.push(item);
        }

        const statsByTicket = new Map();
        for (const ticket of tickets) {
          const bucket = itemsByTicket.get(ticket.id) || [];
          const matched = bucket
            .slice()
            .sort((left, right) => right.at - left.at);
          const important = matched.filter(
            (item) => item.category !== 'process'
          );
          statsByTicket.set(ticket.id, {
            ticket,
            matched,
            unread: important.filter((item) => !item.read).length,
            latest: important[0] || matched[0] || null,
            ticketLevel: matched.filter((item) => item.scope !== 'task'),
            taskLevel: matched.filter((item) => item.scope === 'task'),
          });
        }
        const rowTime = (row) =>
          Math.max(
            row.latest?.at || 0,
            row.ticket.statusAt || 0,
            row.ticket.updatedAt || 0
          );
        const rows = [...statsByTicket.values()].sort(
          (left, right) => rowTime(right) - rowTime(left)
        );

        const selection = selectedTicket?.id || null;
        const selectionChanged = selection !== lastSelection;
        lastSelection = selection;
        const previousScrollTop = feed.scrollTop;
        const hadContent = feed.childElementCount > 0;
        const wasAtBottom =
          hadContent &&
          feed.scrollHeight - feed.scrollTop - feed.clientHeight < 48;
        feed.replaceChildren();
        renderHomeContext(selectedTicket, tickets, statsByTicket);
        if (selectedTicket) {
          renderTicketFeed(selectedTicket, statsByTicket.get(selectedTicket.id));
        } else {
          renderOverview(rows);
        }
        if (selectionChanged) feed.scrollTop = 0;
        else if (wasAtBottom && !keepArchiveScroll) {
          feed.scrollTop = feed.scrollHeight;
        } else feed.scrollTop = previousScrollTop;
        keepArchiveScroll = false;
        reportNav?.refresh();
      }

      const nextPending = JSON.stringify([
        pendingApprovals.map((node) => [
          node.id,
          node.status,
          node.title,
          node.payload?.tool,
          node.payload?.path,
          node.payload?.sourceTitle,
        ]),
        pendingQuestions.map((node) => [
          node.id,
          node.status,
          node.payload?.questionId,
          node.payload?.ticketId,
          node.title,
          node.payload?.questions,
        ]),
      ]);
      if (nextPending !== pendingSignature) {
        pendingSignature = nextPending;
        pendingHost.replaceChildren();
        const onResolved = () => {
          setTimeout(() => void load(), 400);
        };
        const approvals = workspaceApprovalSection(
          pendingApprovals,
          onResolved
        );
        const questions = workspaceQuestionSection(
          pendingQuestions,
          onResolved,
          tickets
        );
        if (approvals) pendingHost.append(approvals);
        if (questions) pendingHost.append(questions);
      }
    } catch (error) {
      console.error('load reports failed', error);
    } finally {
      loading = false;
    }
  };

  const archivedOffset = () =>
    Math.min(ARCHIVE_PAGE_SIZE + archivedExtra.length, archivedTotal);

  const loadMoreArchived = async () => {
    if (archivedLoading || archivedOffset() >= archivedTotal) return;
    archivedLoading = true;
    try {
      const data = await requestJson(
        `/api/tickets/archive?managerId=${encodeURIComponent(
          manager.id
        )}&offset=${archivedOffset()}&limit=${ARCHIVE_PAGE_SIZE}`
      );
      const items = Array.isArray(data?.tickets) ? data.tickets : [];
      const known = new Set(archivedExtra.map((ticket) => ticket.id));
      for (const ticket of items) {
        if (known.has(ticket.id)) continue;
        archivedExtra.push(ticket);
        known.add(ticket.id);
      }
      if (Number.isFinite(Number(data?.archivedTotal))) {
        archivedTotal = Number(data.archivedTotal);
      }
      archivedLoadedAt = Date.now();
      if (items.length > 0) {
        keepArchiveScroll = true;
        await load();
      }
    } catch (error) {
      console.error('load archived tickets failed', error);
    } finally {
      archivedLoading = false;
    }
  };

  feed.addEventListener(
    'scroll',
    () => {
      if (archivedLoading || canvasState.homeTicketId) return;
      if (Date.now() - archivedLoadedAt < 700) return;
      const remaining =
        feed.scrollHeight - feed.scrollTop - feed.clientHeight;
      if (remaining > 120) return;
      void loadMoreArchived();
    },
    { passive: true }
  );

  const activate = () => {
    canvasState.homeFeedRefresh = () => {
      if (page.isConnected) void load();
    };
    if (!gitWarmed) {
      gitWarmed = true;
      setTimeout(() => {
        if (!canvasOverlayOpen()) {
          gitWarmed = false;
          return;
        }
        void requestJson(
          `/api/git/graph?managerId=${encodeURIComponent(manager.id)}`
        ).catch(() => {
          gitWarmed = false;
        });
      }, 4000);
    }
    void load();
  };
  page.__activate = activate;
  setInterval(() => {
    if (!page.isConnected || page.style.display === 'none') return;
    void load();
  }, 2500);
  return page;
}

function knowledgeSummary(content) {
  const plain = String(content || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^\s*[-*+>]\s+/gm, '')
    .replace(/[-*_]{3,}/g, ' ')
    .replace(/\|/g, ' ')
    .replace(/[*~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const sentence =
    plain.match(/^[\s\S]*?[。！？]/)?.[0] ||
    plain.match(/^[\s\S]*?\.\s/)?.[0] ||
    plain;
  return sentence.length > 120 ? `${sentence.slice(0, 120)}…` : sentence;
}

function knowledgeTags(value) {
  const source = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : [];
  return source
    .map((item) => String(item || '').trim())
    .filter(Boolean)
    .slice(0, 20);
}

function knowledgeEntry(value) {
  if (
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.prototype.hasOwnProperty.call(value, 'summary') ||
      Object.prototype.hasOwnProperty.call(value, 'content') ||
      Object.prototype.hasOwnProperty.call(value, 'value'))
  ) {
    const content = String(value.content ?? value.value ?? '').trim();
    const format = String(value.format || '').toLowerCase();
    return {
      summary: String(value.summary || '').trim() || knowledgeSummary(content),
      content,
      category: String(value.category || '').trim(),
      tags: knowledgeTags(value.tags),
      format: ['markdown', 'text', 'json'].includes(format)
        ? format
        : 'markdown',
      updatedAt: Number(value.updatedAt) || 0,
      updatedBy:
        value.updatedBy && typeof value.updatedBy === 'object'
          ? value.updatedBy
          : null,
    };
  }
  let content = '';
  if (typeof value === 'string') {
    content = value;
  } else {
    try {
      content = JSON.stringify(value ?? '', null, 2);
    } catch {
      content = String(value ?? '');
    }
  }
  return {
    summary: knowledgeSummary(content),
    content,
    category: '',
    tags: [],
    format: typeof value === 'string' ? 'text' : 'json',
    updatedAt: 0,
    updatedBy: null,
  };
}

function knowledgeBytes(entry) {
  const content = String(entry?.content || '');
  try {
    return new Blob([content]).size;
  } catch {
    return content.length;
  }
}

function knowledgeByteLabel(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function knowledgeUpdatedLabel(entry) {
  if (!entry?.updatedAt) return '';
  return new Date(entry.updatedAt).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function knowledgeSearchText(key, entry) {
  return [
    key,
    entry.summary,
    entry.content,
    entry.category,
    ...(entry.tags || []),
  ]
    .join(' ')
    .toLowerCase();
}

function knowledgeField(label, control) {
  const field = el('label', 'workspace-knowledge-field');
  field.append(el('span', 'workspace-knowledge-field-label', label), control);
  return field;
}

function workspaceKnowledgePage(manager) {
  const page = el('div', 'workspace-knowledge-page');
  const topbar = el('div', 'workspace-knowledge-topbar');
  const search = document.createElement('input');
  search.className = 'workspace-knowledge-search-large';
  search.type = 'search';
  search.placeholder = '搜索项目知识：简介、内容、分类、标签…';
  search.autocomplete = 'off';
  search.spellcheck = false;
  const count = el('span', 'workspace-knowledge-count', '加载中…');
  const status = el('span', 'workspace-knowledge-inline-status', '');
  topbar.append(search, count, status);
  const list = el('div', 'workspace-knowledge-feed');
  page.append(topbar, list);

  let data = {};
  let query = '';
  let pageIndex = 0;
  const pageSize = 80;
  let editingKey = '';
  let openKey = '';
  const searchIndex = new Map();

  const setStatus = (value) => {
    status.textContent = value || '';
  };

  const sortedKeys = () =>
    Object.keys(data).sort((left, right) => left.localeCompare(right));

  const filteredKeys = () => {
    const needle = query.trim().toLowerCase();
    if (!needle) return sortedKeys();
    return sortedKeys().filter((key) =>
      (searchIndex.get(key) || '').includes(needle)
    );
  };

  const contentView = (entry) => {
    const host = el('div', 'workspace-knowledge-item-content');
    if (
      entry.format === 'markdown' &&
      typeof window.YahMarkdown?.render === 'function'
    ) {
      window.YahMarkdown.render(host, entry.content || '还没有完整内容。');
      host.classList.add('md-body');
      return host;
    }
    const pre = el(
      'pre',
      'workspace-knowledge-item-text',
      entry.content || '还没有完整内容。'
    );
    host.append(pre);
    return host;
  };

  const saveValue = async (key, fields) => {
    const summary = fields.summary.value.trim();
    const content = fields.content.value;
    if (!summary) {
      setStatus('一句话简介不能为空');
      fields.summary.focus();
      return;
    }
    if (!content.trim()) {
      setStatus('完整知识内容不能为空');
      fields.content.focus();
      return;
    }
    try {
      await requestJson('/api/knowledge', {
        method: 'POST',
        body: {
          managerId: manager.id,
          key,
          data: {
            summary,
            content,
            category: fields.category.value.trim(),
            tags: knowledgeTags(fields.tags.value),
            format: fields.format.value,
          },
        },
      });
      editingKey = '';
      openKey = key;
      await load(key);
      setStatus('已保存');
    } catch (error) {
      setStatus(error.message);
    }
  };

  const removeValue = async (key) => {
    const confirmed = window.confirm(`删除项目知识「${key}」？`);
    if (!confirmed) return;
    try {
      await requestJson(
        `/api/knowledge?managerId=${encodeURIComponent(
          manager.id
        )}&key=${encodeURIComponent(key)}`,
        { method: 'DELETE' }
      );
      editingKey = '';
      openKey = '';
      await load();
      setStatus('已删除');
    } catch (error) {
      setStatus(error.message);
    }
  };

  const editor = (key, entry) => {
    const form = el('div', 'workspace-knowledge-form');
    form.append(el('div', 'workspace-knowledge-form-key', key));
    const summary = document.createElement('input');
    summary.type = 'text';
    summary.className = 'workspace-knowledge-input';
    summary.value = entry.summary || '';
    summary.placeholder = '一句话说明这条知识解决什么问题';
    const content = document.createElement('textarea');
    content.className = 'workspace-knowledge-value-input';
    content.rows = 10;
    content.spellcheck = false;
    content.value = entry.content || '';
    content.placeholder = '完整知识内容，支持 Markdown';
    const category = document.createElement('input');
    category.type = 'text';
    category.className = 'workspace-knowledge-input';
    category.value = entry.category || '';
    category.placeholder = '例如 architecture / commands / conventions';
    const tags = document.createElement('input');
    tags.type = 'text';
    tags.className = 'workspace-knowledge-input';
    tags.value = (entry.tags || []).join(', ');
    tags.placeholder = '用逗号分隔，例如 auth, api, deploy';
    const format = document.createElement('select');
    format.className = 'workspace-knowledge-input';
    for (const [value, label] of [
      ['markdown', 'Markdown'],
      ['text', '纯文本'],
      ['json', 'JSON'],
    ]) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      if (entry.format === value) option.selected = true;
      format.append(option);
    }
    const row = el('div', 'workspace-knowledge-form-row');
    row.append(
      knowledgeField('分类', category),
      knowledgeField('格式', format)
    );
    form.append(
      knowledgeField('一句话简介', summary),
      knowledgeField('完整知识内容', content),
      row,
      knowledgeField('标签', tags)
    );
    const actions = el('div', 'workspace-knowledge-item-actions');
    const cancel = el('button', 'workspace-knowledge-button', '取消');
    cancel.type = 'button';
    cancel.addEventListener('click', () => {
      editingKey = '';
      openKey = key;
      renderList();
    });
    const save = el('button', 'workspace-knowledge-button primary', '保存');
    save.type = 'button';
    save.addEventListener('click', () =>
      void saveValue(key, { summary, content, category, tags, format })
    );
    actions.append(cancel, save);
    form.append(actions);
    requestAnimationFrame(() => summary.focus());
    return form;
  };

  const renderItem = (key) => {
    const entry = knowledgeEntry(data[key]);
    const details = document.createElement('details');
    details.className = 'workspace-knowledge-item';
    details.open = key === openKey || key === editingKey;
    details.addEventListener('toggle', () => {
      if (details.open) openKey = key;
      else if (openKey === key) openKey = '';
    });

    const summary = el('summary', 'workspace-knowledge-item-summary');
    const head = el('div', 'workspace-knowledge-item-head');
    head.append(
      el('span', 'workspace-knowledge-item-key', key),
      el(
        'span',
        'workspace-knowledge-item-category',
        entry.category || '未分类'
      )
    );
    const meta = [];
    meta.push(
      entry.format === 'markdown'
        ? 'Markdown'
        : entry.format === 'json'
          ? 'JSON'
          : '纯文本'
    );
    if (entry.updatedAt) meta.push(`更新 ${knowledgeUpdatedLabel(entry)}`);
    meta.push(knowledgeByteLabel(knowledgeBytes(entry)));
    head.append(el('span', 'workspace-knowledge-item-meta', meta.join(' · ')));
    summary.append(head);
    summary.append(
      el(
        'span',
        'workspace-knowledge-item-summary-text',
        entry.summary || '还没有一句话简介'
      )
    );
    if (entry.tags.length > 0) {
      const tagRow = el('div', 'workspace-knowledge-item-tags');
      for (const tag of entry.tags) {
        tagRow.append(el('span', 'workspace-knowledge-tag', tag));
      }
      summary.append(tagRow);
    }
    details.append(summary);

    const body = el('div', 'workspace-knowledge-item-body');
    if (editingKey === key) {
      body.append(editor(key, entry));
    } else {
      body.append(contentView(entry));
      const actions = el('div', 'workspace-knowledge-item-actions');
      const edit = el('button', 'workspace-knowledge-button', '编辑');
      edit.type = 'button';
      edit.addEventListener('click', () => {
        editingKey = key;
        openKey = key;
        renderList();
      });
      const remove = el('button', 'workspace-knowledge-button danger', '删除');
      remove.type = 'button';
      remove.addEventListener('click', () => void removeValue(key));
      actions.append(edit, remove);
      body.append(actions);
    }
    details.append(body);
    return details;
  };

  const renderList = () => {
    list.replaceChildren();
    const keys = filteredKeys();
    const total = sortedKeys().length;
    count.textContent = query.trim()
      ? `${keys.length} / ${total} 条`
      : `${total} 条`;
    if (total === 0) {
      list.append(
        el(
          'div',
          'workspace-dashboard-empty',
          '还没有项目知识。项目知识由架构师和任务 Agent 在工单中维护。'
        )
      );
      return;
    }
    if (keys.length === 0) {
      list.append(
        el('div', 'workspace-dashboard-empty', '没有匹配的知识条目')
      );
      return;
    }
    const pages = Math.max(1, Math.ceil(keys.length / pageSize));
    pageIndex = Math.max(0, Math.min(pageIndex, pages - 1));
    const start = pageIndex * pageSize;
    for (const key of keys.slice(start, start + pageSize)) {
      list.append(renderItem(key));
    }
    if (pages > 1) {
      const pager = el('div', 'workspace-knowledge-pager');
      const prev = el('button', 'workspace-knowledge-button', '上一页');
      prev.type = 'button';
      prev.disabled = pageIndex <= 0;
      prev.addEventListener('click', () => {
        pageIndex = Math.max(0, pageIndex - 1);
        renderList();
      });
      const next = el('button', 'workspace-knowledge-button', '下一页');
      next.type = 'button';
      next.disabled = pageIndex >= pages - 1;
      next.addEventListener('click', () => {
        pageIndex = Math.min(pages - 1, pageIndex + 1);
        renderList();
      });
      pager.append(
        prev,
        el('span', 'workspace-knowledge-page-label', `${pageIndex + 1} / ${pages}`),
        next
      );
      list.append(pager);
    }
  };

  const load = async (preferredKey = '') => {
    try {
      const result = await requestJson(
        `/api/knowledge?managerId=${encodeURIComponent(manager.id)}`
      );
      data =
        result?.data && typeof result.data === 'object' ? result.data : {};
      const keys = sortedKeys();
      searchIndex.clear();
      for (const key of keys) {
        searchIndex.set(key, knowledgeSearchText(key, knowledgeEntry(data[key])));
      }
      if (preferredKey && preferredKey in data) openKey = preferredKey;
      if (!editingKey && openKey && !(openKey in data)) openKey = '';
      renderList();
      setStatus('');
    } catch (error) {
      count.textContent = '加载失败';
      setStatus(error.message);
    }
  };

  let searchTimer = 0;
  search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      query = search.value;
      pageIndex = 0;
      editingKey = '';
      openKey = '';
      renderList();
    }, 120);
  });

  page.__activate = () => void load();
  return page;
}

let mermaidRuntimePromise = null;

function loadMermaidRuntime() {
  if (window.mermaid) {
    if (!window.__yahMermaidReady) {
      window.mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
      });
      window.__yahMermaidReady = true;
    }
    return Promise.resolve(window.mermaid);
  }
  if (mermaidRuntimePromise) return mermaidRuntimePromise;
  mermaidRuntimePromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/vendor/mermaid.min.js';
    script.async = true;
    script.onload = () => {
      if (!window.mermaid) {
        reject(new Error('Mermaid 没有加载成功'));
        return;
      }
      window.mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
      });
      window.__yahMermaidReady = true;
      resolve(window.mermaid);
    };
    script.onerror = () => reject(new Error('Mermaid 脚本加载失败'));
    document.head.append(script);
  }).catch((error) => {
    mermaidRuntimePromise = null;
    throw error;
  });
  return mermaidRuntimePromise;
}

function gitGraphDate(timestamp) {
  const stamp = Number(timestamp);
  if (!Number.isFinite(stamp) || stamp <= 0) return '';
  return new Date(stamp).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function gitTaskShortId(taskId) {
  return String(taskId || '').replace(/^task-/, '').slice(0, 8);
}

function gitLinkLabel(link) {
  if (!link) return '';
  const task = gitTaskShortId(link.taskId);
  return task ? `${link.ticketKey || '工单'} · ${task}` : link.ticketKey || '工单';
}

function openGitLink(link) {
  if (!link) return;
  if (link.taskId && typeof window.yahOpenTask === 'function') {
    window.yahOpenTask(link.taskId);
    return;
  }
  if (link.ticketId && typeof window.yahOpenTicket === 'function') {
    window.yahOpenTicket(link.ticketId);
  }
}

function workspaceGitPage(manager) {
  const page = el('div', 'workspace-git-page');
  const head = el('header', 'workspace-git-head');
  const titleWrap = el('div', 'workspace-git-title-wrap');
  const title = el('h1', 'workspace-git-title', 'Git 路线图');
  const subtitle = el(
    'div',
    'workspace-git-subtitle',
    '正在读取当前项目的 Git 历史…'
  );
  titleWrap.append(title, subtitle);
  const refresh = el(
    'button',
    'workspace-knowledge-button workspace-git-refresh',
    '刷新'
  );
  refresh.type = 'button';
  head.append(titleWrap, refresh);
  const stats = el('div', 'workspace-git-stats');
  const layout = el('div', 'workspace-git-layout');

  const graphPanel = el('section', 'workspace-git-graph-panel');
  const graphHead = el('div', 'workspace-git-panel-head');
  graphHead.append(
    el('span', 'workspace-git-panel-title', '提交路线'),
    el('span', 'workspace-git-panel-note', '')
  );
  const graphHost = el('div', 'workspace-git-graph');
  graphHost.append(
    el('div', 'workspace-git-empty', '正在加载 Git 路线图…')
  );
  graphPanel.append(graphHead, graphHost);

  const side = el('aside', 'workspace-git-side');
  const branchesCard = el('section', 'workspace-git-side-card');
  const branchesHead = el('div', 'workspace-git-side-head');
  const branchesTitle = el('span', '', '本地分支');
  const branchesCount = el('span', 'workspace-git-side-count', '0');
  branchesHead.append(branchesTitle, branchesCount);
  const branchesList = el('div', 'workspace-git-branch-list');
  branchesCard.append(branchesHead, branchesList);
  const tagsCard = el('section', 'workspace-git-side-card');
  const tagsHead = el('div', 'workspace-git-side-head');
  const tagsTitle = el('span', '', '标签');
  const tagsCount = el('span', 'workspace-git-side-count', '0');
  tagsHead.append(tagsTitle, tagsCount);
  const tagsList = el('div', 'workspace-git-tag-list');
  tagsCard.append(tagsHead, tagsList);
  side.append(branchesCard, tagsCard);

  layout.append(graphPanel, side);

  const commitsPanel = el('section', 'workspace-git-commits');
  const commitsHead = el('div', 'workspace-git-panel-head');
  const commitsTitle = el('span', 'workspace-git-panel-title', '提交记录');
  const commitsNote = el('span', 'workspace-git-panel-note', '');
  commitsHead.append(commitsTitle, commitsNote);
  const commitsBody = el('div', 'workspace-git-commits-body');
  commitsPanel.append(commitsHead, commitsBody);
  page.append(head, stats, layout, commitsPanel);

  let signature = '';
  let renderToken = 0;
  let loading = false;
  let loadedAt = 0;
  let graphCanvas = null;
  const graphView = { scale: 1, x: 0, y: 0 };
  let graphDrag = null;

  const applyGraphView = () => {
    if (!graphCanvas) return;
    graphCanvas.style.transform = `translate(${graphView.x}px, ${graphView.y}px) scale(${graphView.scale})`;
  };

  const resetGraphView = () => {
    graphView.scale = 1;
    graphView.x = 0;
    graphView.y = 0;
    applyGraphView();
  };

  graphHost.title = '滚轮缩放 · 拖动平移 · 双击重置';
  graphHost.addEventListener(
    'wheel',
    (event) => {
      if (!graphCanvas) return;
      event.preventDefault();
      const rect = graphHost.getBoundingClientRect();
      const px = event.clientX - rect.left - 14;
      const py = event.clientY - rect.top - 10;
      const nextScale = Math.min(
        1e6,
        Math.max(1e-6, graphView.scale * (event.deltaY < 0 ? 1.12 : 0.89))
      );
      const ratio = nextScale / graphView.scale;
      graphView.x = px - (px - graphView.x) * ratio;
      graphView.y = py - (py - graphView.y) * ratio;
      graphView.scale = nextScale;
      applyGraphView();
    },
    { passive: false }
  );
  graphHost.addEventListener('pointerdown', (event) => {
    if (!graphCanvas || event.button !== 0) return;
    graphDrag = {
      pointerId: event.pointerId,
      offsetX: event.clientX - graphView.x,
      offsetY: event.clientY - graphView.y,
    };
    graphHost.classList.add('panning');
    graphHost.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  });
  graphHost.addEventListener('pointermove', (event) => {
    if (!graphDrag || event.pointerId !== graphDrag.pointerId) return;
    graphView.x = event.clientX - graphDrag.offsetX;
    graphView.y = event.clientY - graphDrag.offsetY;
    applyGraphView();
  });
  const endGraphDrag = (event) => {
    if (!graphDrag || event.pointerId !== graphDrag.pointerId) return;
    graphDrag = null;
    graphHost.classList.remove('panning');
    try {
      graphHost.releasePointerCapture?.(event.pointerId);
    } catch {
      /* ignore */
    }
  };
  graphHost.addEventListener('pointerup', endGraphDrag);
  graphHost.addEventListener('pointercancel', endGraphDrag);
  graphHost.addEventListener('dblclick', resetGraphView);

  const setStatus = (value) => {
    subtitle.textContent = value || '';
  };

  const stat = (label, value, tone = '') => {
    const node = el('span', `workspace-git-stat${tone ? ` tone-${tone}` : ''}`);
    node.append(
      el('span', 'workspace-git-stat-label', label),
      el('span', 'workspace-git-stat-value', value)
    );
    return node;
  };

  const renderGraph = async (data, token) => {
    if (!data.repository || !data.mermaid) {
      const message = data.message || '当前项目没有可显示的 Git 历史';
      graphCanvas = null;
      graphHost.classList.remove('ready');
      graphHost.replaceChildren(el('div', 'workspace-git-empty', message));
      return;
    }
    try {
      const mermaid = await loadMermaidRuntime();
      if (token !== renderToken) return;
      const result = await mermaid.render(
        `yah-git-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        data.mermaid
      );
      if (token !== renderToken) return;
      graphCanvas = el('div', 'workspace-git-graph-canvas');
      graphCanvas.innerHTML = result.svg;
      graphHost.replaceChildren(graphCanvas);
      graphHost.classList.add('ready');
      resetGraphView();
    } catch (error) {
      if (token !== renderToken) return;
      graphCanvas = null;
      graphHost.classList.remove('ready');
      graphHost.replaceChildren(
        el(
          'div',
          'workspace-git-empty error',
          `Git 路线图渲染失败：${error.message}`
        )
      );
    }
  };

  const renderBranches = (data) => {
    branchesList.replaceChildren();
    const branches = [...(data.branches || [])].sort((left, right) => {
      if (left.current !== right.current) return left.current ? -1 : 1;
      return left.name.localeCompare(right.name);
    });
    branchesCount.textContent = String(branches.length);
    if (branches.length === 0) {
      branchesList.append(el('div', 'workspace-git-empty', '没有本地分支'));
      return;
    }
    for (const branch of branches) {
      const row = el(
        'div',
        `workspace-git-branch${branch.current ? ' current' : ''}${
          branch.link ? ' is-linked' : ''
        }`
      );
      row.title = branch.link
        ? `${branch.name} · ${branch.link.ticketKey || ''} ${
            branch.link.taskTitle || ''
          }`
        : branch.name;
      row.append(
        el('span', 'workspace-git-branch-name', branch.name)
      );
      if (branch.link) {
        const link = el(
          'span',
          'workspace-git-branch-link',
          gitLinkLabel(branch.link)
        );
        link.title = `${branch.link.ticketKey || '工单'} · ${
          branch.link.taskTitle || ''
        }`;
        row.append(link);
        row.addEventListener('click', () => openGitLink(branch.link));
      }
      row.append(
        el(
          'span',
          'workspace-git-branch-hash',
          String(branch.hash || '').slice(0, 7)
        )
      );
      if (branch.current) {
        row.append(el('span', 'workspace-git-current', 'HEAD'));
      }
      branchesList.append(row);
    }
  };

  const renderTags = (data) => {
    tagsList.replaceChildren();
    const tags = data.tags || [];
    tagsCount.textContent = String(tags.length);
    if (tags.length === 0) {
      tagsList.append(el('div', 'workspace-git-empty', '没有标签'));
      return;
    }
    for (const tag of tags) {
      const row = el('div', 'workspace-git-tag');
      row.title = tag.name;
      row.append(
        el('span', 'workspace-git-tag-name', tag.name),
        el(
          'span',
          'workspace-git-tag-hash',
          String(tag.hash || '').slice(0, 7)
        )
      );
      tagsList.append(row);
    }
  };

  const commitRefs = (commit) => {
    const refs = [...new Set(commit.refs || [])];
    const host = el('span', 'workspace-git-refs');
    for (const ref of refs.slice(0, 6)) {
      host.append(el('span', 'workspace-git-ref', ref));
    }
    if (refs.length > 6) {
      host.append(el('span', 'workspace-git-ref more', `+${refs.length - 6}`));
    }
    return host;
  };

  const renderCommits = (data) => {
    commitsBody.replaceChildren();
    const commits = Array.isArray(data.commits)
      ? [...data.commits].sort(
          (left, right) => (right.timestamp || 0) - (left.timestamp || 0)
        )
      : [];
    commitsNote.textContent = data.truncated
      ? `${commits.length} 条 · 已截断`
      : `${commits.length} 条`;
    if (commits.length === 0) {
      commitsBody.append(el('div', 'workspace-git-empty', '还没有提交记录'));
      return;
    }
    const wrap = el('div', 'workspace-git-table-wrap');
    const table = document.createElement('table');
    table.className = 'workspace-git-table';
    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    for (const label of ['提交', '说明', '作者', '时间', '引用']) {
      headRow.append(el('th', '', label));
    }
    thead.append(headRow);
    const tbody = document.createElement('tbody');
    for (const commit of commits) {
      const row = document.createElement('tr');
      if (commit.hash === data.head) row.classList.add('head');
      const hashCell = el('td', 'workspace-git-hash', commit.short || '');
      hashCell.title = commit.hash;
      const messageCell = el('td', 'workspace-git-message');
      messageCell.append(
        el('span', 'workspace-git-subject', commit.subject || '（无提交说明）')
      );
      const links = Array.isArray(commit.links) ? commit.links : [];
      if (links.length > 0) {
        const linkHost = el('span', 'workspace-git-commit-links');
        for (const link of links) {
          const item = el(
            'span',
            'workspace-git-link',
            gitLinkLabel(link)
          );
          item.title = `${link.ticketKey || '工单'} · ${
            link.taskTitle || link.ticketTitle || ''
          }`;
          item.addEventListener('click', (event) => {
            event.stopPropagation();
            openGitLink(link);
          });
          linkHost.append(item);
        }
        messageCell.append(linkHost);
      }
      const authorCell = el('td', 'workspace-git-author', commit.author || '');
      const timeCell = el(
        'td',
        'workspace-git-time',
        gitGraphDate(commit.timestamp)
      );
      const refsCell = document.createElement('td');
      refsCell.append(commitRefs(commit));
      row.append(hashCell, messageCell, authorCell, timeCell, refsCell);
      row.addEventListener('click', () => {
        if (links.length > 0) {
          openGitLink(links[0]);
          return;
        }
        navigator.clipboard?.writeText(commit.hash).then(
          () => setStatus(`已复制 ${commit.short}`),
          () => setStatus('复制失败')
        );
      });
      hashCell.addEventListener('click', (event) => {
        event.stopPropagation();
        navigator.clipboard?.writeText(commit.hash).then(
          () => setStatus(`已复制 ${commit.short}`),
          () => setStatus('复制失败')
        );
      });
      tbody.append(row);
    }
    table.append(thead, tbody);
    wrap.append(table);
    commitsBody.append(wrap);
  };

  const render = (data) => {
    subtitle.textContent = data.repository || data.message || '';
    stats.replaceChildren();
    if (data.repository) {
      stats.append(
        stat('分支', data.currentBranch || '—'),
        stat('HEAD', data.shortHead || '—'),
        stat(
          '提交',
          `${(data.commits || []).length}${data.truncated ? '+' : ''}`
        ),
        stat('本地分支', String((data.branches || []).length)),
        stat('状态', data.dirty ? '有未提交改动' : '工作区干净', data.dirty ? 'warning' : 'success')
      );
    }
    const note = graphHead.querySelector('.workspace-git-panel-note');
    if (note) {
      const mainline = data.mainlineSize
        ? `当前分支主线 ${data.mainlineSize} 个提交`
        : '';
      note.textContent = `${mainline}${mainline ? ' · ' : ''}滚轮缩放 · 拖动平移 · 双击重置`;
    }
    renderBranches(data);
    renderTags(data);
    renderCommits(data);
    const token = ++renderToken;
    void renderGraph(data, token);
  };

  const load = async (force = false) => {
    if (loading) return;
    loading = true;
    refresh.disabled = true;
    try {
      const data = await requestJson(
        `/api/git/graph?managerId=${encodeURIComponent(manager.id)}${
          force ? '&force=1' : ''
        }`
      );
      const next = JSON.stringify({
        repository: data.repository,
        currentBranch: data.currentBranch,
        head: data.head,
        branches: (data.branches || []).map((branch) => [
          branch.name,
          branch.hash,
          branch.current,
          branch.link?.ticketId || '',
          branch.link?.taskId || '',
        ]),
        tags: data.tags || [],
        commits: (data.commits || []).map((commit) => [
          commit.hash,
          commit.parents,
          commit.subject,
          commit.author,
          commit.timestamp,
          commit.refs,
          (commit.links || []).map((link) => [
            link.ticketId,
            link.taskId || '',
          ]),
        ]),
        mermaid: data.mermaid || '',
      });
      if (!force && next === signature) {
        loadedAt = Date.now();
        return;
      }
      signature = next;
      loadedAt = Date.now();
      render(data);
    } catch (error) {
      loadedAt = Date.now();
      setStatus(`Git 读取失败：${error.message}`);
      graphHost.replaceChildren(
        el('div', 'workspace-git-empty error', error.message)
      );
    } finally {
      loading = false;
      refresh.disabled = false;
    }
  };

  refresh.addEventListener('click', () => void load(true));
  page.__activate = () => {
    if (!loadedAt || Date.now() - loadedAt > 15000) void load();
  };
  setInterval(() => {
    if (!page.isConnected || page.style.display === 'none') return;
    void load();
  }, 15000);
  return page;
}


function workspaceHomeComposer(manager) {
  const wrap = el('div', 'workspace-home-composer');
  const box = el('div', 'workspace-home-composer-box');
  const input = document.createElement('textarea');
  input.className = 'workspace-home-composer-input';
  input.rows = 1;
  input.spellcheck = false;
  input.placeholder = '发起新的需求…';
  input.setAttribute('aria-label', '发起新的需求');
  const send = el('button', 'workspace-home-composer-send');
  send.type = 'button';
  send.title = '发送';
  send.setAttribute('aria-label', '发送');
  send.innerHTML =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
  const status = el('span', 'workspace-home-composer-status', '');
  box.append(input, send);
  wrap.append(box, status);

  input.addEventListener('input', () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 132)}px`;
  });
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    void sendHomeRequirement(manager, input, send, status);
  });
  send.addEventListener('click', () => {
    void sendHomeRequirement(manager, input, send, status);
  });
  requestAnimationFrame(() => input.focus());
  return wrap;
}

async function sendHomeRequirement(manager, input, send, status) {
  const text = String(input?.value || '').trim();
  if (!text) {
    input?.focus();
    return;
  }
  if (send) send.disabled = true;
  if (status) status.textContent = '';
  try {
    await requestJson('/api/send', {
      method: 'POST',
      body: {
        chatId: manager.id,
        text,
        requestId: `home-requirement-${Date.now()}-${Math.random()
          .toString(36)
          .slice(2, 8)}`,
      },
    });
    if (input) input.value = '';
    if (input) input.style.height = 'auto';
    canvasState.homeTicketId = null;
    refreshWorkspaceHomeFeed();
    setTimeout(() => {
      document
        .querySelector('.workspace-home-feed')
        ?.scrollTo({ top: 0, behavior: 'smooth' });
    }, 180);
  } catch (error) {
    if (status) status.textContent = error.message;
  } finally {
    if (send) send.disabled = false;
    input?.focus();
  }
}

async function ensureWorkspaceTabContent(manager, systemNodes) {
  if (!manager || !canvasOverlayOpen()) return;
  const tab = canvasState.workspacePage;
  if (tab === 'knowledge') {
    canvasState.inlineDetailOpen = false;
    canvasState.inlineHost?.classList.add('hidden');
    canvasDom.nodes
      ?.querySelector('.workspace-main-list')
      ?.classList.remove('has-inline');
    return;
  }
  if (tab === 'interactions') {
    canvasState.inlineDetailOpen = false;
    canvasState.inlineHost?.classList.add('hidden');
    canvasDom.nodes
      ?.querySelector('.workspace-main-list')
      ?.classList.remove('has-inline');
    return;
  }
  if (tab === 'tickets') {
    const src = canvasState.workspaceTicketId
      ? `/ticket.html?embed=1&ticketId=${encodeURIComponent(
          canvasState.workspaceTicketId
        )}&managerId=${encodeURIComponent(
          manager.id
        )}&tab=${encodeURIComponent(canvasState.workspaceDetailTab || 'overview')}`
      : `/tickets.html?embed=1&managerId=${encodeURIComponent(manager.id)}`;
    showInlineFrame(src);
    return;
  }
  if (tab === 'tasks') {
    const taskId = String(canvasState.workspaceTaskId || '').trim();
    showInlineFrame(
      `/tasks.html?embed=1&managerId=${encodeURIComponent(manager.id)}${
        taskId ? `&taskId=${encodeURIComponent(taskId)}` : ''
      }`
    );
    return;
  }
  if (tab === 'background') {
    const node = (systemNodes || []).find((item) => item.type === 'background');
    if (node) openInlineNode(node.id);
    else {
      canvasState.inlineDetailOpen = false;
      canvasState.inlineHost?.classList.add('hidden');
      canvasDom.nodes
        ?.querySelector('.workspace-main-list')
        ?.classList.remove('has-inline');
    }
    return;
  }
  canvasState.inlineDetailOpen = false;
  canvasState.inlineHost?.classList.add('hidden');
  canvasDom.nodes
    ?.querySelector('.workspace-main-list')
    ?.classList.remove('has-inline');
}

function workspaceMain(manager, project, systemNodes) {
  if (
    canvasState.workspacePage === 'tickets' &&
    !canvasState.workspaceTicketId
  ) {
    canvasState.workspacePage = 'interactions';
  }
  const column = el('section', 'canvas-manager-column workspace-main');
  column.dataset.column = 'middle';
  const list = el(
    'div',
    'canvas-manager-column-list workspace-main-list'
  );
  column.append(workspaceProjectTabs(manager, systemNodes));
  if (canvasState.workspacePage === 'interactions') {
    list.append(workspaceTabPage(manager, 'interactions', systemNodes));
    column.append(list);
    setWorkspaceComposerVisible(column, manager, true);
    return column;
  }
  if (canvasState.workspacePage === 'knowledge') {
    list.append(workspaceTabPage(manager, 'knowledge', systemNodes));
    column.append(list);
    return column;
  }
  if (canvasState.workspacePage === 'git') {
    list.append(workspaceTabPage(manager, 'git', systemNodes));
    column.append(list);
    return column;
  }
  const background =
    (systemNodes || []).find((node) => node.type === 'background') || null;
  if (canvasState.workspacePage === 'background') {
    if (!background) {
      list.append(
        el('div', 'workspace-dashboard-empty', '后台管理尚未就绪')
      );
    }
    column.append(list);
    return column;
  }
  if (
    (canvasState.workspacePage === 'tickets' &&
      canvasState.workspaceTicketId) ||
    canvasState.workspacePage === 'tasks'
  ) {
    column.append(list);
    return column;
  }
  list.append(workspaceTabPage(manager, 'interactions', systemNodes));
  column.append(list);
  setWorkspaceComposerVisible(column, manager, true);
  return column;
}

function workspaceEmptyMain(project) {
  const column = el('section', 'canvas-manager-column workspace-main');
  column.dataset.column = 'middle';
  const list = el(
    'div',
    'canvas-manager-column-list workspace-main-list'
  );
  list.append(
    el(
      'div',
      'workspace-dashboard-empty',
      project ? '这个项目还没有项目经理' : '还没有项目'
    )
  );
  if (project) {
    const create = el('button', 'workspace-card');
    create.type = 'button';
    create.append(
      el('span', 'workspace-card-title', '创建项目经理')
    );
    create.append(
      el(
        'span',
        'workspace-card-meta',
        '配置文件夹并初始化团队'
      )
    );
    create.addEventListener('click', () =>
      window.openManagerComposer?.(null, {
        new: true,
        projectId: project.id,
      })
    );
    list.append(create);
  }
  column.append(list);
  return column;
}

function openWorkspaceProjectActions(projectId, x, y) {
  const project = workspaceProjects().find((item) => item.id === projectId);
  if (!project) return;
  openActionMenu({
    x,
    y,
    items: [
      {
        label: '重命名',
        icon: ACTION_ICONS.rename,
        action: () => window.openProjectRename?.(project.id),
      },
      {
        label: '删除',
        icon: ACTION_ICONS.trash,
        danger: true,
        action: () => window.confirmDeleteProject?.(project.id),
      },
    ],
  });
}

function renderWorkspaceNodes(index) {
  const managers = workspaceProjectManagers(index);
  const projects = workspaceProjects();
  const projectId = workspaceResolveProject(managers);
  let manager = workspaceProjectManager(managers, projectId);
  let project = projects.find((item) => item.id === projectId) || null;
  if (!manager && projects.length === 0) return;
  const systemNodes = manager ? canvasSystemNodesFor(manager.id) : [];
  canvasState.workspaceProjectId = projectId;
  canvasState.workspaceContext = {
    manager,
    project,
    systemNodes,
  };
  const group = el('div', 'canvas-manager-group workspace-group');
  group.append(workspaceSidebar(manager, projectId, projects));
  group.append(
    manager
      ? workspaceMain(manager, project, systemNodes)
      : workspaceEmptyMain(project)
  );
  canvasDom.nodes.append(group);
  if (manager) {
    requestAnimationFrame(() => {
      void ensureWorkspaceTabContent(manager, systemNodes);
      warmWorkspaceTabs(manager);
    });
  }
}

function renderCanvasNodes(index) {
  if (!canvasDom.nodes) return;
  canvasDom.nodes.replaceChildren();
  canvasState.visibleIds = new Set();
  if (canvasWorkspaceMode()) {
    renderWorkspaceNodes(index);
    return;
  }
  const { roots, childrenByRoot } = index;
  let dirty = false;
  let resized = false;
  const measured = [];
  const managers = roots.filter((root) => root.nodeRole === 'manager');
  const currentSession = state.sessions?.[state.current] || null;
  const preferredManager =
    currentSession?.projectId
      ? managers.find(
          (manager) => manager.projectId === currentSession.projectId
        )
      : null;
  const visibleManagers = canvasWorkspaceMode()
    ? [preferredManager || managers[0]].filter(Boolean)
    : managers;
  const managerIds = new Set(managers.map((manager) => manager.id));
  const teamRootsByManager = new Map();
  const regularRoots = [];
  for (const root of roots) {
    if (root.nodeRole === 'manager') continue;
    const managerId = String(root.managerId || '').trim();
    if (managerId && managerIds.has(managerId) && !root.subagent) {
      let list = teamRootsByManager.get(managerId);
      if (!list) {
        list = [];
        teamRootsByManager.set(managerId, list);
      }
      list.push(root);
    } else {
      regularRoots.push(root);
    }
  }
  for (const manager of visibleManagers) {
    const node = canvasState.nodes[manager.id];
    if (!node) continue;
    canvasState.visibleIds.add(manager.id);
    const team = canvasManagerTeam(manager, index.sessions);
    const teamRoots = teamRootsByManager.get(manager.id) || [];
    const systemNodes = canvasSystemNodesFor(manager.id);
    ensureSystemNodeLayout(manager, systemNodes, teamRoots);
    const entries = managerGroupColumns(manager, teamRoots, systemNodes);
    const workspace = canvasWorkspaceMode();
    const leftRows = [];
    const middleRows = [];
    const rightRows = [];
    const leadEngineer =
      [...entries.left, ...entries.middle].find(
        (session) =>
          session.nodeRole &&
          Number(session.nodeConfig?.engineerIndex) === 1
      ) || null;
    const buildTeamRow = (session) => {
      const teamNode = canvasState.nodes[session.id];
      if (!teamNode) return null;
      canvasState.visibleIds.add(session.id);
      const children = childrenByRoot.get(session.id) || [];
      const displaySession =
        session === leadEngineer
          ? {
              ...session,
              title: canvasLeadEngineerTitle(session.title),
            }
          : session;
      return buildCanvasGroup(displaySession, children, teamNode);
    };
    for (const entry of entries.left) {
      if (entry.id === manager.id) {
        leftRows.push(buildCanvasManagerPanel(manager, team, node));
        continue;
      }
      if (!entry.type) {
        const row = buildTeamRow(entry);
        if (row) leftRows.push(row);
        continue;
      }
      canvasState.visibleIds.add(entry.id);
      leftRows.push(buildCanvasSystemNode(entry));
    }
    if (!workspace) {
      if (!leadEngineer) middleRows.push(buildCanvasEngineerPlaceholder());
      for (const session of entries.middle) {
        const row = buildTeamRow(session);
        if (row) middleRows.push(row);
      }
    }
    for (const systemNode of entries.right) {
      canvasState.visibleIds.add(systemNode.id);
      rightRows.push(buildCanvasSystemNode(systemNode));
    }
    const layout = layoutManagerGroupColumns(manager, teamRoots, systemNodes);
    if (!layout) continue;
    const rowsByKey = {
      left: leftRows,
      middle: middleRows,
      right: rightRows,
    };
    const columnEls = layout.columns.map((column) =>
      buildCanvasManagerColumn(column, rowsByKey[column.key] || [])
    );
    const groupEl = buildCanvasManagerGroup(manager, layout, columnEls);
    canvasDom.nodes.append(groupEl);
    if (canvasWorkspaceMode()) return;
    const maxHeight = Math.max(
      0,
      ...columnEls.map((columnEl) => columnEl.offsetHeight)
    );
    layout.maxHeight = maxHeight;
    layout.group.height = maxHeight + CANVAS_MANAGER_GROUP_PADDING * 2;
    applyManagerGroupLayout(groupEl, layout);
    layout.columns.forEach((column, columnIndex) => {
      const columnEl = columnEls[columnIndex];
      if (!columnEl) return;
      const rowEls = [
        ...columnEl.querySelectorAll('.canvas-manager-column-list > *'),
      ];
      column.entries.forEach((entry, rowIndex) => {
        const rowEl = rowEls[rowIndex];
        const rowNode = canvasState.nodes[entry.id];
        if (!rowEl || !rowNode) return;
        const height = rowEl.offsetHeight;
        if (rowNode.height !== height) {
          rowNode.height = height;
          dirty = true;
        }
      });
    });
  }
  if (canvasWorkspaceMode()) return;
  for (const root of regularRoots) {
    const node = canvasState.nodes[root.id];
    if (!node) continue;
    canvasState.visibleIds.add(root.id);
    const children = childrenByRoot.get(root.id) || [];
    const groupEl = buildCanvasGroup(root, children, node);
    groupEl.style.left = `${node.x}px`;
    groupEl.style.top = `${node.y}px`;
    groupEl.style.width = `${CANVAS_GROUP_WIDTH}px`;
    canvasDom.nodes.append(groupEl);
    measured.push({ groupEl, node });
  }
  for (const item of measured) {
    const width = item.groupEl.offsetWidth;
    const height = item.groupEl.offsetHeight;
    if (item.node.width !== width || item.node.height !== height) {
      item.node.width = width;
      item.node.height = height;
      dirty = true;
      resized = true;
    }
  }

  if (resized) {
    const gap = 24;
    const placed = [];
    const ordered = measured
      .slice()
      .sort((left, right) => left.node.y - right.node.y || left.node.x - right.node.x);
    for (const item of ordered) {
      let moved = true;
      while (moved) {
        moved = false;
        for (const other of placed) {
          const overlapsX =
            item.node.x < other.node.x + other.node.width &&
            other.node.x < item.node.x + item.node.width;
          const overlapsY =
            item.node.y < other.node.y + other.node.height &&
            other.node.y < item.node.y + item.node.height;
          if (!overlapsX || !overlapsY) continue;
          item.node.y = other.node.y + other.node.height + gap;
          item.groupEl.style.top = `${item.node.y}px`;
          moved = true;
          dirty = true;
        }
      }
      placed.push(item);
    }
  }
  if (dirty) scheduleCanvasSave();
}

function applyCanvasView() {
  if (canvasWorkspaceMode()) {
    if (canvasDom.zoomLayer) canvasDom.zoomLayer.style.zoom = '1';
    if (canvasDom.world) canvasDom.world.style.transform = 'none';
    if (canvasDom.grid) canvasDom.grid.style.backgroundPosition = '0 0';
    canvasDom.zoomIndicator?.classList.remove('visible');
    return;
  }
  const view = canvasState.view;
  const x = Math.round(view.x);
  const y = Math.round(view.y);
  if (canvasDom.zoomLayer) {
    canvasDom.zoomLayer.style.zoom = String(view.k);
  }
  applyCanvasDashScale(view.k);
  if (canvasDom.world) {
    canvasDom.world.style.transform = `translate(${x}px, ${y}px)`;
  }
  if (canvasDom.grid) {
    canvasDom.grid.style.backgroundPosition = `${x}px ${y}px`;
  }
  if (canvasDom.zoomIndicator) {
    canvasDom.zoomIndicator.textContent = `${Math.round(view.k * 100)}%`;
  }
}

function renderCanvas() {
  const index = ensureCanvasGroups();
  renderCanvasNodes(index);
  applyCanvasView();
  if (canvasDom.empty) {
    const hasManager = index.roots.some(
      (root) => root.nodeRole === 'manager'
    );
    canvasDom.empty.classList.toggle(
      'hidden',
      canvasWorkspaceMode() ? hasManager : index.roots.length > 0
    );
  }
  if (canvasWorkspaceMode()) {
    syncInlineChat();
    placeInlineChatHost();
    requestAnimationFrame(placeInlineChatHost);
  } else {
    canvasState.inlineHost?.classList.add('hidden');
  }
}

function canvasApplySelection() {
  const ids = canvasState.selectedIds;
  for (const group of canvasDom.nodes.querySelectorAll(
    '.canvas-group, .canvas-manager, .canvas-manager-panel, .canvas-system-node'
  )) {
    const id = group.dataset.sessionId || group.dataset.nodeId;
    group.classList.toggle('selected', Boolean(id && ids.has(id)));
  }
  for (const row of canvasDom.nodes.querySelectorAll('.workspace-row[data-session-id]')) {
    row.classList.toggle('selected', ids.has(row.dataset.sessionId));
  }
  for (const child of canvasDom.nodes.querySelectorAll('.canvas-child')) {
    child.classList.toggle(
      'selected',
      ids.size <= 1 &&
        child.dataset.sessionId === canvasState.selectedChildId
    );
  }
}

function canvasSelectGroup(rootId, childId = null) {
  canvasState.selectedId = rootId;
  canvasState.selectedChildId = childId;
  canvasState.selectedIds = new Set(rootId ? [rootId] : []);
  canvasApplySelection();
}

function canvasToggleGroupSelection(rootId) {
  const ids = new Set(canvasState.selectedIds);
  if (ids.size === 0 && canvasState.selectedId) {
    ids.add(canvasState.selectedId);
  }
  if (ids.has(rootId)) ids.delete(rootId);
  else ids.add(rootId);
  canvasState.selectedIds = ids;
  canvasState.selectedId = ids.size === 1 ? [...ids][0] : null;
  canvasState.selectedChildId = null;
  canvasApplySelection();
}

function canvasClearSelection() {
  canvasState.selectedId = null;
  canvasState.selectedChildId = null;
  canvasState.selectedIds = new Set();
  for (const item of canvasDom.nodes.querySelectorAll(
    '.canvas-group.selected, .canvas-child.selected, .canvas-manager.selected, .canvas-manager-panel.selected'
  )) {
    item.classList.remove('selected');
  }
}

/* --------------------------------- 缩放 --------------------------------- */

function zoomCanvas(factor, clientX, clientY) {
  const rect = canvasDom.stage?.getBoundingClientRect();
  const px = canvasNumber(clientX, (rect?.width || 800) / 2);
  const py = canvasNumber(clientY, (rect?.height || 600) / 2);
  const view = canvasState.view;
  const next = canvasClamp(view.k * factor, CANVAS_MIN_ZOOM, CANVAS_MAX_ZOOM);
  if (next === view.k) return;
  const worldX = (px - view.x) / view.k;
  const worldY = (py - view.y) / view.k;
  view.k = next;
  view.x = px - worldX * next;
  view.y = py - worldY * next;
  applyCanvasView();
  scheduleCanvasSave();
}

function flashZoomIndicator() {
  if (!canvasDom.zoomIndicator) return;
  canvasDom.zoomIndicator.textContent = `${Math.round(
    canvasState.view.k * 100
  )}%`;
  canvasDom.zoomIndicator.classList.add('visible');
  clearTimeout(canvasState.zoomTimer);
  canvasState.zoomTimer = setTimeout(() => {
    canvasDom.zoomIndicator?.classList.remove('visible');
  }, 480);
}

/* ------------------------------- 画布交互 ------------------------------- */

function canvasGroupElementRect(element) {
  if (!element) return null;
  const x = Number.parseFloat(element.style.left);
  const y = Number.parseFloat(element.style.top);
  const width = element.offsetWidth;
  const height = element.offsetHeight;
  if (!(width > 0) || !(height > 0)) return null;
  return {
    x: Number.isFinite(x) ? x : 0,
    y: Number.isFinite(y) ? y : 0,
    width,
    height,
  };
}

function canvasGroupObstacles(excludeEl) {
  const obstacles = [];
  const elements = canvasDom.nodes?.querySelectorAll(
    '.canvas-manager-group, .canvas-group'
  ) || [];
  for (const element of elements) {
    if (element === excludeEl) continue;
    if (element.classList.contains('canvas-group') && element.closest('.canvas-manager-group')) {
      continue;
    }
    const rect = canvasGroupElementRect(element);
    if (!rect) continue;
    obstacles.push({
      id:
        element.dataset.sessionId ||
        element.dataset.nodeId ||
        String(obstacles.length),
      rect,
    });
  }
  return obstacles;
}

function canvasRectsOverlap(left, right, gap = 0) {
  return !(
    left.x + left.width + gap <= right.x ||
    right.x + right.width + gap <= left.x ||
    left.y + left.height + gap <= right.y ||
    right.y + right.height + gap <= left.y
  );
}

function canvasRectOverlapArea(left, right) {
  const width =
    Math.min(left.x + left.width, right.x + right.width) -
    Math.max(left.x, right.x);
  const height =
    Math.min(left.y + left.height, right.y + right.height) -
    Math.max(left.y, right.y);
  return Math.max(0, width) * Math.max(0, height);
}

function canvasLimitedGroupDrag(rect, dx, dy, obstacles) {
  const steps = Math.max(
    1,
    Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / CANVAS_DRAG_STEP)
  );
  const originCollisions = new Set(
    obstacles
      .filter((obstacle) =>
        canvasRectsOverlap(rect, obstacle.rect, CANVAS_GROUP_DRAG_GAP)
      )
      .map((obstacle) => obstacle.id)
  );
  let validX = 0;
  let validY = 0;
  for (let step = 1; step <= steps; step += 1) {
    const t = step / steps;
    const stepX = dx * t;
    const stepY = dy * t;
    const candidate = { ...rect, x: rect.x + stepX, y: rect.y + stepY };
    let blocked = false;
    for (const obstacle of obstacles) {
      if (
        !canvasRectsOverlap(
          candidate,
          obstacle.rect,
          CANVAS_GROUP_DRAG_GAP
        )
      ) {
        continue;
      }
      if (!originCollisions.has(obstacle.id)) {
        blocked = true;
        break;
      }
      const before = canvasRectOverlapArea(rect, obstacle.rect);
      const after = canvasRectOverlapArea(candidate, obstacle.rect);
      if (after > before + 0.5) {
        blocked = true;
        break;
      }
    }
    if (blocked) break;
    validX = stepX;
    validY = stepY;
  }
  return { dx: validX, dy: validY };
}

function startCanvasGroupDrag(event, groupEl, node, managerId = '') {
  if (canvasWorkspaceMode()) return;
  if (event.button !== 0) return;
  if (
    event.target instanceof Element &&
    event.target.closest(
      'button, a, input, textarea, select, [contenteditable="true"]'
    )
  ) {
    return;
  }
  if (!node) return;
  const rect = canvasGroupElementRect(groupEl);
  if (!rect) return;
  event.stopPropagation();
  canvasState.groupDrag = {
    groupEl,
    node,
    managerId: String(managerId || ''),
    selectionId:
      String(managerId || '') ||
      String(groupEl.dataset.sessionId || ''),
    rect,
    offsetX: (Number(node.x) || 0) - rect.x,
    offsetY: (Number(node.y) || 0) - rect.y,
    startX: event.clientX,
    startY: event.clientY,
    obstacles: canvasGroupObstacles(groupEl),
    moved: false,
    selected: false,
    additive: event.shiftKey,
    pointerId: event.pointerId,
  };
  groupEl.classList.add('dragging');
}

function onCanvasPointerMove(event) {
  if (canvasState.groupDrag) {
    const drag = canvasState.groupDrag;
    const dx = (event.clientX - drag.startX) / canvasState.view.k;
    const dy = (event.clientY - drag.startY) / canvasState.view.k;
    if (
      !drag.moved &&
      Math.abs(event.clientX - drag.startX) +
        Math.abs(event.clientY - drag.startY) <
        4
    ) {
      return;
    }
    drag.moved = true;
    if (!drag.selected) {
      drag.selected = true;
      if (!drag.additive && drag.selectionId) {
        canvasSelectGroup(drag.selectionId, null);
      }
    }
    const limited = canvasLimitedGroupDrag(
      drag.rect,
      dx,
      dy,
      drag.obstacles
    );
    if (limited.dx === 0 && limited.dy === 0) return;
    const x = drag.rect.x + limited.dx;
    const y = drag.rect.y + limited.dy;
    drag.groupEl.style.left = `${x}px`;
    drag.groupEl.style.top = `${y}px`;
    drag.node.x = x + drag.offsetX;
    drag.node.y = y + drag.offsetY;
    event.preventDefault();
    return;
  }
  if (canvasState.marquee) {
    updateCanvasMarquee(event);
    return;
  }
  if (canvasState.pan) {
    const pan = canvasState.pan;
    if (
      !pan.moved &&
      Math.abs(event.clientX - pan.startX) +
        Math.abs(event.clientY - pan.startY) >
        3
    ) {
      pan.moved = true;
    }
    canvasState.view.x = pan.viewX + (event.clientX - pan.startX);
    canvasState.view.y = pan.viewY + (event.clientY - pan.startY);
    applyCanvasView();
    scheduleCanvasSave();
    event.preventDefault();
  }
}

function onCanvasPointerUp() {
  if (canvasState.groupDrag) {
    const drag = canvasState.groupDrag;
    canvasState.groupDrag = null;
    drag.groupEl.classList.remove('dragging');
    if (drag.moved) {
      canvasState.suppressClick = true;
      setTimeout(() => {
        canvasState.suppressClick = false;
      }, 80);
      renderCanvas();
      void saveCanvasNow();
    }
  }
  if (canvasState.marquee) {
    finishCanvasMarquee();
  }
  if (canvasState.pan) {
    const pan = canvasState.pan;
    if (pan.moved) {
      canvasState.suppressClick = true;
      setTimeout(() => {
        canvasState.suppressClick = false;
      }, 80);
    }
    canvasState.pan = null;
    canvasDom.stage?.classList.remove('panning');
    void saveCanvasNow();
  }
  void flushCanvasDeferredUpdates();
}

/* ------------------------------- 会话与开关 ------------------------------- */

function postInlineFrameVisibility(frame, active) {
  try {
    frame?.contentWindow?.postMessage(
      { type: 'yah:frame-visibility', active: active === true },
      '*'
    );
  } catch {
    /* ignore cross-window failures */
  }
}

window.addEventListener('message', (event) => {
  if (event.data?.type !== 'yah:detail-tab-active') return;
  const kind = workspaceDetailKind();
  if (!kind) return;
  const tab = String(event.data.tab || '').trim();
  if (!(WORKSPACE_DETAIL_TABS[kind] || []).some((item) => item.id === tab)) {
    return;
  }
  canvasState.workspaceDetailTab = tab;
  for (const button of canvasDom.nodes?.querySelectorAll(
    '.workspace-detail-tab'
  ) || []) {
    button.classList.toggle('active', button.dataset.detailTab === tab);
  }
});

function suspendInlineFrames() {
  for (const frame of canvasState.inlineFrames) {
    postInlineFrameVisibility(frame, false);
  }
}

function activateInlineChatFrame(frame) {
  if (!frame || !canvasState.inlineFrames.includes(frame)) return;
  canvasState.inlineActiveFrame = frame;
  for (const item of canvasState.inlineFrames) {
    item.hidden = item !== frame;
    postInlineFrameVisibility(item, item === frame);
  }
  canvasState.inlineEmpty?.classList.add('hidden');
  canvasState.inlineDetailOpen = true;
  placeInlineChatHost();
}

function createInlineChatFrame() {
  const frame = document.createElement('iframe');
  frame.className = 'canvas-inline-chat-frame';
  frame.title = '对话';
  frame.hidden = true;
  frame.dataset.src = '';
  frame.dataset.readySrc = '';
  frame.dataset.pendingSrc = '';
  frame.addEventListener('load', () => {
    const pending = frame.dataset.pendingSrc || '';
    if (!pending) return;
    let loaded = '';
    try {
      loaded = frame.contentWindow?.location?.href || '';
    } catch {
      return;
    }
    if (loaded !== new URL(pending, window.location.href).href) return;
    frame.dataset.pendingSrc = '';
    frame.dataset.readySrc = pending;
    if (frame.dataset.preload === '1') {
      frame.dataset.preload = '';
      frame.hidden = true;
      return;
    }
    activateInlineChatFrame(frame);
  });
  return frame;
}

function ensureInlineChatHost() {
  if (canvasState.inlineHost) return canvasState.inlineHost;
  const host = el('div', 'canvas-inline-chat hidden');
  const body = el('div', 'canvas-inline-chat-body');
  const empty = el(
    'div',
    'canvas-inline-chat-empty',
    '选择左侧的角色，对话会显示在这里'
  );
  const first = createInlineChatFrame();
  const second = createInlineChatFrame();
  const third = createInlineChatFrame();
  body.append(empty, first, second, third);
  host.append(body);
  canvasDom.stage?.append(host);
  canvasState.inlineHost = host;
  canvasState.inlineFrames = [first, second, third];
  canvasState.inlineEmpty = empty;
  return host;
}

function inlineChatUrl(sessionId, compose = false) {
  const params = new URLSearchParams({
    chat: '1',
    sessionId,
    embed: '1',
  });
  if (compose) params.set('compose', '1');
  return `/?${params.toString()}`;
}

function preloadInlineFrame(src) {
  const targetSrc = String(src || '').trim();
  if (!targetSrc || !canvasOverlayOpen()) return;
  ensureInlineChatHost();
  if (
    canvasState.inlineFrames.some(
      (frame) =>
        frame.dataset.readySrc === targetSrc ||
        frame.dataset.pendingSrc === targetSrc
    )
  ) {
    return;
  }
  const target = canvasState.inlineFrames.find(
    (frame) =>
      frame !== canvasState.inlineActiveFrame &&
      !frame.dataset.pendingSrc
  );
  if (!target) return;
  target.hidden = true;
  target.dataset.preload = '1';
  target.dataset.pendingSrc = targetSrc;
  target.dataset.src = targetSrc;
  target.src = targetSrc;
}

function showInlineFrame(src, options = {}) {
  const force = options.force === true;
  const host = ensureInlineChatHost();
  canvasState.inlineDetailOpen = true;
  canvasDom.nodes?.querySelector('.workspace-main-list')?.classList.add('has-inline');
  host.classList.remove('hidden');
  host.classList.add('has-chat');
  const active = canvasState.inlineActiveFrame;
  if (!force && active && active.dataset.readySrc === src) {
    activateInlineChatFrame(active);
    return;
  }
  const cached = canvasState.inlineFrames.find(
    (frame) => frame !== active && frame.dataset.readySrc === src
  );
  if (!force && cached) {
    activateInlineChatFrame(cached);
    return;
  }
  const target =
    canvasState.inlineFrames.find(
      (frame) => frame !== active && !frame.dataset.pendingSrc
    ) ||
    canvasState.inlineFrames.find((frame) => frame !== active) ||
    canvasState.inlineFrames[0];
  if (!target) return;
  if (!force && target.dataset.pendingSrc === src) {
    target.dataset.preload = '';
    placeInlineChatHost();
    return;
  }
  target.hidden = true;
  suspendInlineFrames();
  target.dataset.preload = '';
  target.dataset.readySrc = '';
  target.dataset.pendingSrc = src;
  target.dataset.src = src;
  target.src = src;
  placeInlineChatHost();
}

function openInlineChat(sessionId, options = {}) {
  const id = String(sessionId || '').trim();
  const session = state.sessions.find((item) => item.id === id);
  if (!session) return false;
  if (canvasWorkspaceMode() && session.nodeRole === 'manager') {
    void openManagerDraftTicket(session.id);
    return false;
  }
  canvasState.inlineChatSessionId = id;
  canvasState.selectedId = id;
  canvasState.selectedChildId = options.childId || null;
  canvasState.selectedIds = new Set([id]);
  canvasApplySelection();
  showInlineFrame(
    inlineChatUrl(id, options.compose === true)
  );
  requestAnimationFrame(() => {
    placeInlineChatHost();
    requestAnimationFrame(placeInlineChatHost);
  });
  return true;
}

function openInlineNode(nodeId) {
  const id = String(nodeId || '').trim();
  if (!id) return false;
  canvasState.inlineChatSessionId = null;
  canvasState.selectedIds = new Set([id]);
  canvasState.selectedId = id;
  canvasState.selectedChildId = null;
  canvasApplySelection();
  showInlineFrame(`/?systemNode=${encodeURIComponent(id)}&embed=1`, {
    force: true,
  });
  return true;
}

function closeInlineChat() {
  canvasState.inlineChatSessionId = null;
  canvasState.inlineDetailOpen = false;
  canvasDom.nodes?.querySelector('.workspace-main-list')?.classList.remove('has-inline');
  const host = canvasState.inlineHost;
  if (!host) return;
  host.classList.remove('has-chat');
  host.classList.add('hidden');
  for (const frame of canvasState.inlineFrames) {
    frame.hidden = true;
    frame.dataset.readySrc = '';
    frame.dataset.pendingSrc = '';
    frame.dataset.src = '';
    frame.removeAttribute('src');
  }
  canvasState.inlineActiveFrame = null;
  canvasState.inlineEmpty?.classList.add('hidden');
  canvasState.selectedIds = new Set();
  canvasState.selectedId = null;
  canvasState.selectedChildId = null;
  canvasApplySelection();
  placeInlineChatHost();
}

function syncInlineChat() {
  if (!canvasState.inlineHost) return;
  const id = canvasState.inlineChatSessionId;
  if (!id) return;
  const session = state.sessions.find(
    (item) => item.id === id && !item.archivedAt
  );
  if (!session) {
    closeInlineChat();
  }
}

function placeInlineChatHost() {
  if (
    !canvasWorkspaceMode() ||
    !canvasOverlayOpen() ||
    !canvasState.inlineDetailOpen
  ) {
    canvasState.inlineHost?.classList.add('hidden');
    return;
  }
  const host = ensureInlineChatHost();
  const list = canvasDom.nodes?.querySelector(
    '.canvas-manager-column[data-column="middle"] .canvas-manager-column-list'
  );
  list?.classList.add('has-inline');
  const target = list?.querySelector('.workspace-inline-target') || list;
  if (!list || !target || !canvasDom.stage) {
    host.classList.add('hidden');
    return;
  }
  const stageRect = canvasDom.stage.getBoundingClientRect();
  const rect = target.getBoundingClientRect();
  if (rect.width < 80 || rect.height < 80) {
    host.classList.add('hidden');
    return;
  }
  host.style.left = `${Math.round(rect.left - stageRect.left)}px`;
  host.style.top = `${Math.round(rect.top - stageRect.top)}px`;
  host.style.width = `${Math.round(rect.width)}px`;
  host.style.height = `${Math.round(rect.height)}px`;
  host.classList.remove('hidden');
}

function openCanvasSession(sessionId) {
  const index = state.sessions.findIndex(
    (session) => session.id === sessionId
  );
  if (index < 0) return;
  const session = state.sessions[index];
  if (canvasWorkspaceMode()) {
    openInlineChat(session.id);
    return;
  }
  if (api.isElectron && api.openChatWindow) {
    Promise.resolve(api.openChatWindow(session.id)).catch((error) =>
      console.error('open chat window failed', error)
    );
    return;
  }
  closeCanvas();
  selectSession(index);
  if (!session.subagent) openComposer();
}

function deleteCanvasGroup(rootId) {
  const ids = canvasGroupSessionIds(rootId);
  if (ids.length === 0) return;
  const ordered = ids.filter((id) => id !== rootId).concat(rootId);
  for (const id of ordered) {
    deleteSessionById(id);
  }
  scheduleCanvasSave();
}

function managerTeamSessions(managerId) {
  return state.sessions.filter(
    (session) =>
      session &&
      session.managerId === managerId &&
      session.nodeRole !== 'manager' &&
      !session.archivedAt
  );
}

async function stopManagerTeam(managerId) {
  const ids = [
    managerId,
    ...managerTeamSessions(managerId).map((session) => session.id),
  ];
  for (const id of ids) {
    try {
      const active = await api.activeRun(id);
      if (active?.runId) await api.cancelRun(active.runId);
    } catch {
      /* ignore individual stop failures */
    }
  }
}

function resetManagerWorkspace(managerId) {
  const manager = state.sessions.find(
    (session) => session.id === managerId && session.nodeRole === 'manager'
  );
  if (!manager) return;
  openConfirm({
    text: '清空这个项目的所有记录？主题思考、工单架构师与任务对话、交互项、后台和审批记录都会清空，项目本身保留。',
    action: async () => {
      await window.flushChats?.();
      try {
        const result = await requestJson(
          `/api/managers/${encodeURIComponent(managerId)}/reset`,
          { method: 'POST' }
        );
        const workIds = new Set(
          Array.isArray(result?.workSessionIds) ? result.workSessionIds : []
        );
        const nodeIds = new Set(
          Array.isArray(result?.systemNodeIds) ? result.systemNodeIds : []
        );
        state.sessions = state.sessions.filter(
          (session) => !workIds.has(session.id)
        );
        const currentManager = state.sessions.find(
          (session) => session.id === managerId
        );
        if (currentManager) {
          currentManager.msgs = [];
          currentManager.pendingQueue = [];
          currentManager.goal = null;
          currentManager.compaction = null;
          currentManager.foldState = null;
          currentManager.agentsMd = null;
          currentManager.title = '项目经理';
          currentManager.nodeConfig = {
            kind: 'manager',
            directories: Array.isArray(currentManager.nodeConfig?.directories)
              ? currentManager.nodeConfig.directories
              : [],
            files: [],
            engineerCount: Math.max(
              3,
              Number(currentManager.nodeConfig?.engineerCount) || 3
            ),
          };
        }
        canvasState.systemNodes = canvasState.systemNodes.filter(
          (node) => !nodeIds.has(node.id)
        );
        for (const id of [...workIds, ...nodeIds]) {
          delete canvasState.nodes[id];
        }
        const selectionHit =
          [...canvasState.selectedIds].some(
            (id) => workIds.has(id) || nodeIds.has(id)
          ) || workIds.has(canvasState.selectedId);
        if (selectionHit) canvasClearSelection();
        renderCanvas();
        scheduleCanvasSave();
        await window.refreshChats?.();
        await reloadCanvas();
      } catch (error) {
        console.error('reset manager workspace failed', error);
      }
    },
  });
}

function openCanvasNodeMenu(sessionId, x, y) {
  const session = state.sessions.find((item) => item.id === sessionId);
  if (!session) return;
  if (session.nodeRole === 'manager') {
    const items = [
      {
        label: '打开对话',
        icon: '<path d="M5 12h14M13 6l6 6-6 6"/>',
        action: () => openCanvasSession(session.id),
      },
      {
        label: '配置',
        icon: ACTION_ICONS.settings,
        action: () => window.openManagerComposer?.(session.id),
      },
    ];
    items.push(
      {
        label: '停止全部',
        icon: ACTION_ICONS.close,
        action: () => void stopManagerTeam(session.id),
      },
      {
        label: '清空记录',
        icon: ACTION_ICONS.trash,
        danger: true,
        action: () => resetManagerWorkspace(session.id),
      }
    );
    openActionMenu({ x, y, items });
    return;
  }
  const index = canvasGroupIndex();
  const root = index.rootFor(session);
  const isRoot = root.id === session.id;
  const groupIds = canvasGroupSessionIds(root.id);
  const items = [
    {
      label: '打开',
      icon: '<path d="M5 12h14M13 6l6 6-6 6"/>',
      action: () => openCanvasSession(session.id),
    },
  ];
  if (session.managerId) {
    items.push({
      label: '打开管理 node',
      icon: ACTION_ICONS.settings,
      action: () => openCanvasSession(session.managerId),
    });
  }
  const permanentEngineer =
    session.nodeConfig?.engineer === true &&
    Number(session.nodeConfig?.engineerIndex) <= 2;
  if (!permanentEngineer) {
    items.push({
      label: '归档',
      icon: ACTION_ICONS.archive,
      action: () => window.openArchiveWindowForSession?.(session.id),
    });
  }
  items.push({
    label: '改名',
    icon: ACTION_ICONS.rename,
    action: () => openRename(session.id),
  });
  if (!permanentEngineer) {
    items.push({
      label: '删除',
      icon: ACTION_ICONS.trash,
      danger: true,
      action: () => {
        if (isRoot && groupIds.length > 1) {
          openConfirm({
            text: `删除这个组和里面的 ${groupIds.length} 个对话？不可恢复。`,
            action: () => deleteCanvasGroup(root.id),
          });
          return;
        }
        openConfirm({
          text: `删除对话「${
            session.title || '未命名'
          }」？不可恢复。`,
          action: () => deleteSessionById(session.id),
        });
      },
    });
  }
  openActionMenu({ x, y, items });
}

function createCanvasManagerNode(sessionId) {
  if (!canvasDom.stage || !sessionId) return;
  if (canvasState.nodes[sessionId]) {
    canvasSelectGroup(sessionId, null);
    return;
  }
  const rect = canvasDom.stage.getBoundingClientRect();
  const width = CANVAS_GROUP_WIDTH;
  const height = CANVAS_GROUP_HEIGHT;
  const viewX = (rect.width / 2 - canvasState.view.x) / canvasState.view.k;
  const viewY = (rect.height / 2 - canvasState.view.y) / canvasState.view.k;
  let x = viewX - width / 2;
  let y = viewY - height / 2;
  const others = Object.values(canvasState.nodes).filter(
    (node) => node && typeof node === 'object'
  );
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const overlaps = others.some(
      (node) =>
        x < node.x + node.width &&
        node.x < x + width &&
        y < node.y + node.height &&
        node.y < y + height
    );
    if (!overlaps) break;
    y += 40;
  }
  canvasState.nodes[sessionId] = {
    x,
    y,
    width,
    height,
    parentSessionId: null,
  };
  canvasSelectGroup(sessionId, null);
  renderCanvas();
  scheduleCanvasSave();
}

function openCanvas() {
  if (!canvasDom.overlay) return;
  if (typeof closeComposer === 'function') closeComposer();
  if (canvasWorkspaceMode()) {
    document.body.classList.add('workspace-home');
  }
  canvasState.open = true;
  canvasDom.overlay.classList.remove('hidden');
  canvasDom.overlay.setAttribute('aria-hidden', 'false');
  if (!canvasState.loaded) {
    void loadCanvas();
  } else {
    renderCanvas();
  }
  void loadCanvasRuns();
  scheduleCanvasRunsPoll();
}

function closeCanvas() {
  if (state.homeWindow) return;
  if (!canvasDom.overlay) return;
  canvasState.open = false;
  canvasState.runsRequest += 1;
  clearTimeout(canvasState.runsTimer);
  canvasState.runsTimer = null;
  canvasDom.overlay.classList.add('hidden');
  canvasDom.overlay.setAttribute('aria-hidden', 'true');
  suspendInlineFrames();
  canvasState.groupDrag = null;
  canvasState.marquee = null;
  canvasState.pan = null;
  canvasDom.marquee?.classList.add('hidden');
  canvasDom.stage?.classList.remove('marquee');
  canvasDom.stage?.classList.remove('panning');
  document.body.classList.remove('canvas-space');
  document.body.classList.remove('canvas-window-dragging');
  void saveCanvasNow();
}

function canvasOverlayOpen() {
  return Boolean(
    canvasState.open &&
      canvasDom.overlay &&
      !canvasDom.overlay.classList.contains('hidden')
  );
}

function refreshCanvas() {
  if (!canvasOverlayOpen()) return;
  if (canvasState.groupDrag || canvasState.marquee) {
    return;
  }
  if (canvasWorkspaceMode()) {
    // Workspace pages own their content and poll their own data. A full
    // canvas rebuild here would destroy and recreate the visible page on
    // every chat/session update, causing the whole workspace to flash.
    return;
  }
  renderCanvas();
  void loadCanvasRuns();
  scheduleCanvasRunsPoll();
}

function canvasSystemNodeDisplayKey(node) {
  const payload = node?.payload || {};
  const jobs = Array.isArray(payload.jobs)
    ? payload.jobs
        .map((job) => `${job.id}:${job.running ? 1 : 0}:${job.status || ''}`)
        .join(',')
    : '';
  return [
    node?.id,
    node?.type,
    node?.status,
    node?.title,
    payload.boardLabel || '',
    payload.counts ? JSON.stringify(payload.counts) : '',
    payload.running ?? '',
    jobs,
    payload.reportState || '',
    payload.humanReport ? 'report' : '',
    Array.isArray(payload.questions) ? payload.questions.length : 0,
    Array.isArray(payload.answers) ? payload.answers.length : 0,
  ].join('|');
}

function canvasDisplaySignature(systemNodes, nodes) {
  const nodeSignature = Object.keys(nodes || {})
    .sort()
    .map((id) => {
      const node = nodes[id] || {};
      return `${id}:${node.x || 0},${node.y || 0},${node.width || 0},${
        node.height || 0
      }`;
    })
    .join('|');
  const systemSignature = (systemNodes || [])
    .map(canvasSystemNodeDisplayKey)
    .join('|');
  return `${nodeSignature}#${systemSignature}`;
}

async function reloadCanvas() {
  if (!canvasOverlayOpen()) return;
  const request = ++canvasState.reloadRequest;
  try {
    const data = await requestJson('/api/canvas?summary=1');
    if (request !== canvasState.reloadRequest) return;
    clearTimeout(canvasState.saveTimer);
    canvasState.saveTimer = null;
    const systemNodes = Array.isArray(data?.systemNodes)
      ? data.systemNodes
      : [];
    const nodes =
      data?.nodes && typeof data.nodes === 'object' ? data.nodes : {};
    const signature = canvasDisplaySignature(systemNodes, nodes);
    const changed = signature !== canvasState.displaySignature;
    canvasState.view = canvasNormalizeView(data?.view);
    canvasState.nodes = nodes;
    canvasState.systemNodes = systemNodes;
    canvasState.loaded = true;
    canvasState.displaySignature = signature;
    if (!changed) return;
    renderCanvas();
    clearTimeout(canvasState.saveTimer);
    canvasState.saveTimer = null;
    applyCanvasView();
  } catch (error) {
    console.error('reload canvas failed', error);
  }
}

/* --------------------------------- 存储 --------------------------------- */

function scheduleCanvasSave() {
  clearTimeout(canvasState.saveTimer);
  canvasState.saveTimer = setTimeout(saveCanvasNow, 350);
}

async function saveCanvasNow() {
  clearTimeout(canvasState.saveTimer);
  canvasState.saveTimer = null;
  if (!canvasState.loaded) return;
  canvasState.saveInFlight = true;
  try {
    await requestJson('/api/canvas', {
      method: 'POST',
      body: {
        view: canvasState.view,
        nodes: canvasState.nodes,
      },
    });
  } catch (error) {
    console.error('save canvas failed', error);
  } finally {
    canvasState.saveInFlight = false;
    if (!canvasInteractionActive()) void flushCanvasDeferredUpdates();
  }
}

async function loadCanvas() {
  const request = ++canvasState.request;
  canvasState.loading = true;
  let data = null;
  try {
    data = await requestJson('/api/canvas?summary=1');
  } catch (error) {
    console.error('load canvas failed', error);
  }
  if (request !== canvasState.request) return;
  canvasState.view = canvasNormalizeView(data?.view);
  canvasState.nodes =
    data?.nodes && typeof data.nodes === 'object'
      ? { ...data.nodes }
      : {};
  canvasState.systemNodes = Array.isArray(data?.systemNodes)
    ? data.systemNodes
    : [];
  canvasState.loaded = true;
  canvasState.loading = false;
  renderCanvas();
}

/* --------------------------------- 事件 --------------------------------- */

function bindCanvasEvents() {
  window.addEventListener('resize', () => {
    if (canvasWorkspaceMode()) requestAnimationFrame(placeInlineChatHost);
  });

  canvasDom.empty?.addEventListener('click', () => {
    if (!canvasWorkspaceMode()) return;
    const manager = state.sessions.find(
      (session) => session.nodeRole === 'manager' && !session.archivedAt
    );
    window.openManagerComposer?.(manager?.id || null);
  });

  canvasDom.stage?.addEventListener('pointerdown', (event) => {
    if (canvasWorkspaceMode()) return;
    if (event.button === 1) {
      if (
        event.target instanceof Element &&
        event.target.closest('.canvas-zoom-indicator, button')
      ) {
        return;
      }
      canvasState.pan = {
        startX: event.clientX,
        startY: event.clientY,
        viewX: canvasState.view.x,
        viewY: canvasState.view.y,
        moved: false,
      };
      canvasDom.stage.classList.add('panning');
      try {
        canvasDom.stage.setPointerCapture(event.pointerId);
      } catch {
        /* ignore */
      }
      event.preventDefault();
      return;
    }
    if (event.button !== 0) return;
    if (window.canvasSpaceHeld?.()) return;
    if (
      event.target instanceof Element &&
      event.target.closest(
        '.canvas-group, .canvas-manager, .canvas-manager-panel, .canvas-manager-group, .canvas-system-node, .manager-composer, .canvas-zoom-indicator, button'
      )
    ) {
      return;
    }
    if (event.shiftKey) startCanvasMarquee(event);
  });

  canvasDom.stage?.addEventListener('contextmenu', (event) => {
    event.preventDefault();
  });

  canvasDom.stage?.addEventListener('click', (event) => {
    if (event.button !== 0) return;
    if (canvasState.suppressClick) {
      canvasState.suppressClick = false;
      return;
    }
    if (document.body.classList.contains('canvas-window-dragging')) {
      return;
    }
    if (
      event.target instanceof Element &&
      event.target.closest('.canvas-group, .canvas-manager, .canvas-manager-panel, .canvas-manager-group, .canvas-system-node, .manager-composer, button')
    ) {
      return;
    }
    canvasClearSelection();
  });

  canvasDom.stage?.addEventListener(
    'wheel',
    (event) => {
      if (canvasWorkspaceMode()) return;
      event.preventDefault();
      const rect = canvasDom.stage.getBoundingClientRect();
      const factor = Math.exp(-event.deltaY * 0.0015);
      zoomCanvas(factor, event.clientX - rect.left, event.clientY - rect.top);
      flashZoomIndicator();
    },
    { passive: false }
  );

  document.addEventListener('pointermove', onCanvasPointerMove, true);
  document.addEventListener('pointerup', onCanvasPointerUp, true);
  document.addEventListener('pointercancel', onCanvasPointerUp, true);
}

function workspaceOpenTicket(ticketId) {
  const id = String(ticketId || '').trim();
  if (!id) return;
  canvasState.homeTicketId = id;
  if (
    canvasState.workspacePage === 'tickets' &&
    canvasState.workspaceTicketId === id
  ) {
    return;
  }
  canvasState.workspacePage = 'tickets';
  canvasState.workspaceTicketId = id;
  canvasState.workspaceDetailTab = 'thinking';
  canvasState.workspaceTabMotion = 'forward';
  workspaceRenderMain();
}

function workspaceCloseTicket() {
  canvasState.workspacePage = 'interactions';
  canvasState.workspaceTicketId = null;
  canvasState.homeTicketId = null;
  canvasState.workspaceDetailTab = 'overview';
  canvasState.workspaceTabMotion = 'back';
  workspaceRenderMain();
}

function workspaceOpenTask(taskId) {
  const id = String(taskId || '').trim();
  if (
    canvasState.workspacePage === 'tasks' &&
    canvasState.workspaceTaskId === (id || null)
  ) {
    return;
  }
  canvasState.workspacePage = 'tasks';
  canvasState.workspaceTaskId = id || null;
  canvasState.workspaceDetailTab = 'overview';
  canvasState.workspaceTabMotion = 'forward';
  workspaceRenderMain();
}

function workspaceCloseTask() {
  canvasState.workspacePage = 'tasks';
  canvasState.workspaceTaskId = null;
  canvasState.workspaceDetailTab = 'overview';
  canvasState.workspaceTabMotion = 'back';
  workspaceRenderMain();
}

window.yahOpenTicket = workspaceOpenTicket;
window.yahCloseTicket = workspaceCloseTicket;
window.yahOpenTask = workspaceOpenTask;
window.yahCloseTask = workspaceCloseTask;

window.openCanvas = openCanvas;
window.closeCanvas = closeCanvas;
window.canvasOverlayOpen = canvasOverlayOpen;
window.refreshCanvas = refreshCanvas;
window.reloadCanvas = reloadCanvas;
window.openInlineChat = openInlineChat;
window.openInlineNode = openInlineNode;
window.toggleWorkspaceSidebar = workspaceToggleSidebar;
window.createCanvasManagerNode = createCanvasManagerNode;
window.openCanvasNodeMenu = openCanvasNodeMenu;
window.openSystemNodePage = openSystemNodePage;
window.openSystemNodeWindow = openSystemNodeWindow;
window.openSystemNodeMenuById = openSystemNodeMenuById;

bindCanvasEvents();

function canvasInteractionActive() {
  return Boolean(
    canvasState.groupDrag ||
      canvasState.marquee ||
      canvasState.pan ||
      canvasState.saveInFlight
  );
}

async function flushCanvasDeferredUpdates() {
  if (!canvasOverlayOpen()) return;
  if (canvasInteractionActive()) return;
  if (canvasState.pendingWorknodes) {
    canvasState.pendingReload = false;
    await syncWorknodes();
    return;
  }
  if (canvasState.pendingReload) {
    canvasState.pendingReload = false;
    await reloadCanvas();
  }
}

function scheduleSystemNodesRefresh() {
  if (canvasState.systemNodesTimer) return;
  canvasState.systemNodesTimer = setTimeout(() => {
    canvasState.systemNodesTimer = null;
    if (state.systemNodeWindow) {
      const page = document.querySelector(
        '.system-node-page.orchestrator-log-page'
      );
      if (page?.dataset.nodeId) {
        void refreshOrchestratorLogPage(page.dataset.nodeId);
      }
      return;
    }
    if (!canvasOverlayOpen()) return;
    if (canvasWorkspaceMode()) {
      const manager = canvasState.workspaceContext?.manager;
      if (!manager) return;
      void requestJson(
        `/api/system-nodes?managerId=${encodeURIComponent(
          manager.id
        )}&summary=1`
      )
        .then((data) => {
          const nodes = Array.isArray(data?.nodes) ? data.nodes : [];
          const previousBackground =
            canvasState.workspaceContext?.systemNodes?.find(
              (node) => node.type === 'background'
            ) || null;
          canvasState.systemNodes = nodes;
          if (canvasState.workspaceContext) {
            canvasState.workspaceContext.systemNodes = nodes;
          }
          const background = nodes.find(
            (node) => node.type === 'background'
          );
          for (const button of document.querySelectorAll(
            '.workspace-project-tool[data-tab="background"]'
          )) {
            button.disabled = !background;
          }
          if (
            canvasState.workspacePage === 'background' &&
            background &&
            (previousBackground?.payload?.signature !==
              background.payload?.signature ||
              previousBackground?.payload?.running !==
                background.payload?.running)
          ) {
            openInlineNode(background.id);
          }
        })
        .catch(() => {});
      return;
    }
    if (canvasInteractionActive()) {
      canvasState.pendingReload = true;
      return;
    }
    void reloadCanvas();
  }, 250);
}

function scheduleWorknodesSync() {
  if (canvasState.worknodesTimer) return;
  canvasState.worknodesTimer = setTimeout(() => {
    canvasState.worknodesTimer = null;
    void syncWorknodes();
  }, 250);
}

async function syncWorknodes() {
  if (!canvasOverlayOpen()) return;
  if (canvasInteractionActive()) {
    canvasState.pendingWorknodes = true;
    return;
  }
  canvasState.pendingWorknodes = false;
  await window.refreshChats?.();
  if (canvasWorkspaceMode()) return;
  canvasState.displaySignature = '';
  await window.reloadCanvas?.();
}

const notificationState = {
  host: null,
  seenTickets: new Map(),
  seenReports: new Map(),
  primedManagerId: '',
  timers: new Map(),
};

function notificationHost() {
  if (notificationState.host?.isConnected) return notificationState.host;
  const host = document.createElement('div');
  host.id = 'yah-notifications';
  host.className = 'yah-notifications';
  host.setAttribute('aria-live', 'polite');
  document.body.append(host);
  notificationState.host = host;
  return host;
}

function dismissNotification(key) {
  const timer = notificationState.timers.get(key);
  if (timer) clearTimeout(timer);
  notificationState.timers.delete(key);
  const node = notificationHost().querySelector(
    `[data-notification-key="${key.replace(/"/g, '\\"')}"]`
  );
  node?.remove();
}

function notifyUser({
  key,
  title,
  body = '',
  tone = 'info',
  action = null,
  timeout = 8000,
}) {
  if (!key || !title) return;
  const host = notificationHost();
  dismissNotification(key);
  const card = document.createElement('button');
  card.type = 'button';
  card.className = `yah-notification tone-${tone}`;
  card.dataset.notificationKey = key;
  const head = document.createElement('span');
  head.className = 'yah-notification-head';
  head.append(el('span', 'yah-notification-dot'));
  head.append(el('span', 'yah-notification-title', title));
  const close = document.createElement('span');
  close.className = 'yah-notification-close';
  close.textContent = '×';
  close.setAttribute('role', 'button');
  close.setAttribute('aria-label', '关闭通知');
  head.append(close);
  card.append(head);
  if (body) {
    card.append(el('span', 'yah-notification-body', body));
  }
  const go = el('span', 'yah-notification-go', '点击查看');
  card.append(go);
  const run = () => {
    dismissNotification(key);
    try {
      action?.();
    } catch (error) {
      console.error('notification action failed', error);
    }
  };
  card.addEventListener('click', (event) => {
    if (event.target === close) {
      dismissNotification(key);
      return;
    }
    run();
  });
  close.addEventListener('click', (event) => {
    event.stopPropagation();
    dismissNotification(key);
  });
  host.append(card);
  while (host.childElementCount > 4) {
    const oldest = host.firstElementChild;
    if (!oldest) break;
    const oldKey = oldest.dataset.notificationKey;
    const oldTimer = notificationState.timers.get(oldKey);
    if (oldTimer) clearTimeout(oldTimer);
    notificationState.timers.delete(oldKey);
    oldest.remove();
  }
  if (timeout > 0) {
    notificationState.timers.set(
      key,
      setTimeout(() => dismissNotification(key), timeout)
    );
  }
}

function currentNotificationManager() {
  return (
    canvasState.workspaceContext?.manager ||
    state.sessions.find((session) => session.nodeRole === 'manager') ||
    null
  );
}

function scrollToPendingNode(nodeId, attempt = 0) {
  const target = [...document.querySelectorAll('[data-node-id]')].find(
    (node) => node.dataset.nodeId === nodeId
  );
  if (target) {
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    target.querySelector('input, textarea, button')?.focus?.({
      preventScroll: true,
    });
    return;
  }
  if (attempt >= 20) return;
  setTimeout(() => scrollToPendingNode(nodeId, attempt + 1), 80);
}

function jumpToPending(nodeId, ticketId = '') {
  const manager = currentNotificationManager();
  if (!manager) return;
  workspaceSetTab('interactions', manager);
  if (ticketId) canvasState.homeTicketId = ticketId;
  refreshWorkspaceHomeFeed();
  scrollToPendingNode(nodeId);
}

function jumpToTicket(ticket) {
  const manager = currentNotificationManager();
  if (!manager || !ticket?.id) return;
  workspaceSetTab('interactions', manager);
  canvasState.homeTicketId = ticket.id;
  refreshWorkspaceHomeFeed();
  setTimeout(() => {
    document
      .querySelector('.workspace-home-feed')
      ?.scrollTo({ top: 0, behavior: 'smooth' });
  }, 120);
}

function revealReportCard(reportId, attempt = 0) {
  const card = [...document.querySelectorAll('.workspace-report-card')].find(
    (node) => node.dataset.reportId === reportId
  );
  if (card) {
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (!card.classList.contains('is-open')) card.click();
    return;
  }
  if (attempt >= 20) return;
  setTimeout(() => revealReportCard(reportId, attempt + 1), 100);
}

function openReportNotification(report) {
  if (!report?.id) return;
  const manager = currentNotificationManager();
  if (!manager) return;
  workspaceSetTab('interactions', manager);
  if (report.ticketId) canvasState.homeTicketId = report.ticketId;
  refreshWorkspaceHomeFeed();
  revealReportCard(report.id);
}

function handleTicketNotification(event) {
  const ticket = event?.ticket;
  if (!ticket?.id) return;
  const manager = currentNotificationManager();
  if (manager && event.managerId && event.managerId !== manager.id) return;
  const previous = notificationState.seenTickets.get(ticket.id);
  notificationState.seenTickets.set(ticket.id, ticket.status);
  const report = event?.report;
  if (
    report?.id &&
    report.category !== 'process' &&
    report.category !== 'question'
  ) {
    const previousReport = notificationState.seenReports.get(report.ticketId);
    notificationState.seenReports.set(report.ticketId, {
      id: report.id,
      at: report.at || 0,
    });
    if (
      previousReport &&
      previousReport.id !== report.id &&
      ticket.status !== 'done' &&
      ticket.status !== 'blocked'
    ) {
      notifyUser({
        key: `report:${report.id}`,
        title: `${report.ticketKey || '工单'} 有新报告`,
        body: report.title || '点击查看报告',
        tone: 'info',
        action: () => openReportNotification(report),
      });
    }
  }
  if (!previous || previous === ticket.status) return;
  if (ticket.status === 'done') {
    const progress = workspaceProgressHeadline(ticket);
    notifyUser({
      key: `ticket:${ticket.id}:done`,
      title: `${ticket.key || '工单'} 已完成`,
      body: `${ticket.title || ''}${progress ? ` · ${progress}` : ''}`,
      tone: 'success',
      action: () => jumpToTicket(ticket),
    });
  } else if (ticket.status === 'blocked') {
    notifyUser({
      key: `ticket:${ticket.id}:blocked`,
      title: `${ticket.key || '工单'} 被阻塞`,
      body: workspaceProgressHeadline(
        ticket,
        ticket.title || '需要你确认下一步。'
      ),
      tone: 'warning',
      action: () => jumpToTicket(ticket),
    });
  }
}

function handleSystemNodeNotification(event) {
  const nodeId = String(event?.nodeId || '').trim();
  if (!nodeId) return;
  const type = String(event?.nodeType || '');
  const status = String(event?.nodeStatus || '');
  const key = `node:${nodeId}`;
  if (status !== 'pending') {
    dismissNotification(key);
    return;
  }
  if (event.change !== 'created') return;
  if (type === 'questionnaire') {
    notifyUser({
      key,
      title: '需要你回答',
      body: event.title || '有一份新的问卷等待填写。',
      tone: 'warning',
      action: () => jumpToPending(nodeId, event.ticketId),
    });
  } else if (type === 'approval') {
    notifyUser({
      key,
      title: '需要你确认',
      body: event.title || '有一个文件访问请求等待确认。',
      tone: 'warning',
      action: () => jumpToPending(nodeId, event.ticketId),
    });
  }
}

api.onWorknodesChanged?.(() => {
  scheduleWorknodesSync();
});

api.onTicketsChanged?.((event) => {
  handleTicketNotification(event);
});

api.onSystemNodesChanged?.((event) => {
  handleSystemNodeNotification(event);
  scheduleSystemNodesRefresh();
});


