'use strict';

const params = new URLSearchParams(location.search);
const managerId = String(params.get('managerId') || '').trim();
const ticketId = String(params.get('ticketId') || '').trim();
const api = (() => {
  try {
    return window.parent?.yah || window.yah || null;
  } catch {
    return window.yah || null;
  }
})();
const embedded = params.get('embed') === '1';
if (embedded) document.body.classList.add('embed-ticket-window');

function el(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function clear(node) {
  if (node) node.replaceChildren();
}

function text(value, fallback = '—') {
  const raw = String(value ?? '').trim();
  return raw || fallback;
}

function dateText(value) {
  const stamp = Number(value);
  if (!Number.isFinite(stamp) || stamp <= 0) return '';
  const date = new Date(stamp);
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function statusLabel(status) {
  const labels = {
    draft: '未开始',
    submitted: '已提交',
    analyzing: '架构师分析中',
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

function statusTone(status) {
  if (status === 'done') return 'done';
  if (status === 'blocked' || status === 'error' || status === 'cancelled') {
    return 'error';
  }
  if (status === 'review') return 'review';
  if (
    status === 'in_progress' ||
    status === 'analyzing' ||
    status === 'running'
  ) {
    return 'active';
  }
  return 'idle';
}

function reportKindLabel(kind) {
  const labels = {
    submit: '提交',
    progress: '进展',
    complete: '完成',
    question: '提问',
    answer: '回答',
    task: '任务',
    result: '结果',
    accept: '验收',
    check: '检查',
    blocked: '阻塞',
    error: '错误',
    retry: '重试',
    report: '报告',
  };
  return labels[kind] || '报告';
}

function reportKindTone(kind) {
  if (kind === 'complete' || kind === 'accept') return 'done';
  if (kind === 'question') return 'review';
  if (kind === 'blocked' || kind === 'error') return 'error';
  if (kind === 'answer' || kind === 'check') return 'active';
  return 'idle';
}

function roleLabel(role) {
  if (role === 'manager') return '项目经理';
  if (role === 'architect') return '架构师';
  if (role === 'task') return '任务 Agent';
  if (role === 'worker') return '执行 Agent';
  return '系统';
}

function actorText(actor) {
  if (!actor) return '系统';
  const title = String(actor.title || '').trim();
  const role = roleLabel(actor.role);
  if (!title) return role;
  return title.includes(role) ? title : `${title} · ${role}`;
}

function progressValue(value) {
  return Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
}

function bindTitlebar() {
  const titlebar = document.getElementById('app-titlebar');
  document
    .getElementById('titlebar-min')
    ?.addEventListener('click', () => api?.minimize?.());
  document
    .getElementById('titlebar-max')
    ?.addEventListener('click', () => api?.maximize?.());
  document
    .getElementById('titlebar-close')
    ?.addEventListener('click', () => api?.close?.());
  titlebar?.addEventListener('dblclick', (event) => {
    if (event.target instanceof Element && event.target.closest('button')) return;
    api?.maximize?.();
  });
  let drag = null;
  let point = null;
  let frame = 0;
  document.addEventListener('mousedown', (event) => {
    if (!api?.dragStart || event.button !== 0) return;
    const target = event.target;
    if (!(target instanceof Element) || !target.closest('.app-titlebar')) return;
    if (target.closest('button, a, input, textarea, select')) return;
    drag = { x: event.screenX, y: event.screenY };
    api.dragStart({ x: event.screenX, y: event.screenY });
  });
  document.addEventListener('mousemove', (event) => {
    if (!drag) return;
    point = { x: event.screenX, y: event.screenY };
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!drag || !point) return;
      api.dragMove?.(point);
    });
  });
  document.addEventListener('mouseup', () => {
    if (!drag) return;
    drag = null;
    point = null;
    cancelAnimationFrame(frame);
    frame = 0;
    api.dragEnd?.();
  });
  window.addEventListener('blur', () => {
    if (!drag) return;
    drag = null;
    point = null;
    api.dragEnd?.();
  });
}

async function requestJson(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });
  const raw = await response.text();
  let data = null;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch {
    data = null;
  }
  if (!response.ok) {
    throw new Error(data?.error || `HTTP ${response.status}`);
  }
  return data;
}

function renderMeta(node, items) {
  clear(node);
  for (const item of items) {
    const chip = el('span', 'ticket-chip');
    chip.append(el('span', 'ticket-chip-label', item.label));
    chip.append(el('span', 'ticket-chip-value', item.value));
    node.append(chip);
  }
}

function renderProgress(bar, value, label) {
  const percent = progressValue(value);
  if (bar) bar.style.width = `${percent}%`;
  if (label) label.textContent = `${percent}%`;
}

function openSessionWindow(sessionId) {
  const id = String(sessionId || '').trim();
  if (!id) return;
  if (api?.openChatWindow) {
    Promise.resolve(api.openChatWindow(id)).catch((error) =>
      console.error('open chat window failed', error)
    );
    return;
  }
  window.open(
    `/?chat=1&sessionId=${encodeURIComponent(id)}`,
    '_blank'
  );
}

function openTicketWindow(id) {
  if (!id) return;
  if (api?.openTicketWindow) {
    Promise.resolve(api.openTicketWindow(id, managerId)).catch((error) =>
      console.error('open ticket window failed', error)
    );
    return;
  }
  const url = new URL('/ticket.html', location.href);
  url.searchParams.set('ticketId', id);
  if (managerId) url.searchParams.set('managerId', managerId);
  window.open(url.toString(), '_blank');
}

/* ------------------------------------------------------------------ */
/* Ticket manager                                                      */
/* ------------------------------------------------------------------ */

let ticketContextMenu = null;

function closeTicketContextMenu() {
  if (!ticketContextMenu) return;
  const menu = ticketContextMenu;
  ticketContextMenu = null;
  menu.remove();
  document.removeEventListener('click', closeTicketContextMenu);
  document.removeEventListener('keydown', ticketContextMenuKey);
}

function ticketContextMenuKey(event) {
  if (event.key === 'Escape') closeTicketContextMenu();
}

function showTicketContextMenu(event, ticket) {
  closeTicketContextMenu();
  const menu = el('div', 'ticket-context-menu');
  menu.setAttribute('role', 'menu');
  const remove = el('button', 'ticket-context-item danger', '删除工单');
  remove.type = 'button';
  remove.setAttribute('role', 'menuitem');
  remove.addEventListener('click', async (clickEvent) => {
    clickEvent.stopPropagation();
    closeTicketContextMenu();
    const label = `${ticket.key}「${ticket.title}」`;
    const confirmed = window.confirm(
      `删除工单 ${label}？相关架构师 / 任务对话和报告都会一起删除。`
    );
    if (!confirmed) return;
    try {
      await requestJson(`/api/tickets/${encodeURIComponent(ticket.id)}`, {
        method: 'DELETE',
      });
      await loadTickets();
    } catch (error) {
      window.alert(error.message);
    }
  });
  menu.append(remove);
  menu.style.left = `${Math.max(8, event.clientX)}px`;
  menu.style.top = `${Math.max(8, event.clientY)}px`;
  document.body.append(menu);
  const rect = menu.getBoundingClientRect();
  if (rect.right > window.innerWidth - 8) {
    menu.style.left = `${Math.max(8, window.innerWidth - rect.width - 8)}px`;
  }
  if (rect.bottom > window.innerHeight - 8) {
    menu.style.top = `${Math.max(8, window.innerHeight - rect.height - 8)}px`;
  }
  window.requestAnimationFrame(() => {
    document.addEventListener('click', closeTicketContextMenu);
    document.addEventListener('keydown', ticketContextMenuKey);
  });
  ticketContextMenu = menu;
}

function renderTicketRow(ticket) {
  const row = el('button', 'ticket-row');
  row.type = 'button';
  row.classList.add(`tone-${statusTone(ticket.status)}`);
  row.addEventListener('click', () => openTicketWindow(ticket.id));
  row.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    event.stopPropagation();
    showTicketContextMenu(event, ticket);
  });

  const main = el('div', 'ticket-row-main');
  const head = el('div', 'ticket-row-head');
  head.append(el('span', 'ticket-row-key', ticket.key));
  const titleNode = el('span', 'ticket-row-title', ticket.title);
  if (ticket.titlePending === true) titleNode.classList.add('untitled');
  head.append(titleNode);
  head.append(
    el(
      'span',
      `ticket-status tone-${statusTone(ticket.status)}`,
      statusLabel(ticket.status)
    )
  );
  main.append(head);

  const meta = el('div', 'ticket-row-meta');
  meta.append(
    el(
      'span',
      'ticket-row-sub',
      ticket.architect?.title
        ? `会话：${ticket.architect.title}`
        : ticket.status === 'draft'
          ? '未开始 · 打开工单查看主题思考'
          : '尚未创建架构师'
    )
  );
  meta.append(
    el(
      'span',
      'ticket-row-sub',
      ticket.taskCount
        ? `任务 ${ticket.doneTasks}/${ticket.taskCount}`
        : '无任务'
    )
  );
  if (ticket.pendingReview) {
    meta.append(el('span', 'ticket-row-sub ticket-row-alert', '等待架构师检查'));
  }
  meta.append(el('span', 'ticket-row-sub', dateText(ticket.updatedAt)));
  main.append(meta);

  const bar = el('div', 'ticket-progress ticket-progress-small');
  const fill = el('span');
  fill.style.width = `${progressValue(ticket.progress)}%`;
  bar.append(fill);
  main.append(bar);

  row.append(main);
  row.append(
    el('span', 'ticket-row-progress', `${progressValue(ticket.progress)}%`)
  );
  return row;
}

let allTickets = [];
let ticketQuery = '';

function ticketMatches(ticket, query) {
  if (!query) return true;
  const haystack = [
    ticket.key,
    ticket.title,
    ticket.description,
    ticket.acceptance,
    ticket.status,
    statusLabel(ticket.status),
    ticket.priority,
    ticket.architect?.title,
    ticket.architect?.agentId,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return haystack.includes(query.toLowerCase());
}

function renderTicketRows() {
  const list = document.getElementById('tickets-list');
  const empty = document.getElementById('tickets-empty');
  if (!list) return;
  clear(list);
  const filtered = allTickets.filter((ticket) =>
    ticketMatches(ticket, ticketQuery)
  );
  for (const ticket of filtered) list.append(renderTicketRow(ticket));
  if (empty) {
    empty.textContent = ticketQuery
      ? '没有匹配的工单。'
      : '还没有工单。';
    empty.classList.toggle('hidden', filtered.length > 0);
  }
  document.title = `YAH - 工单 · ${filtered.length}`;
}

async function loadTickets() {
  try {
    const data = await requestJson(
      `/api/tickets?managerId=${encodeURIComponent(managerId)}`
    );
    allTickets = Array.isArray(data?.tickets) ? data.tickets : [];
    renderTicketRows();
  } catch (error) {
    const empty = document.getElementById('tickets-empty');
    if (empty) {
      empty.textContent = `加载失败：${error.message}`;
      empty.classList.remove('hidden');
    }
  }
}

/* ------------------------------------------------------------------ */
/* Ticket detail                                                       */
/* ------------------------------------------------------------------ */

let currentTicket = null;let activeTab = 'overview';
let activeTaskId = null;
let detailSignature = '';

function stageText(stage) {
  const labels = {
    draft: '临时工单',
    title: '标题',
    submitted: '提交',
    architecture: '架构',
    planning: '拆分',
    executing: '执行',
    review: '验收',
    report: '报告',
    note: '说明',
    retry: '重试',
    done: '完成',
    blocked: '阻塞',
  };
  return labels[stage] || stage || '事件';
}

function renderFlow(ticket) {
  const host = document.getElementById('ticket-timeline');
  if (!host) return;
  clear(host);
  const flow = Array.isArray(ticket.flow) ? ticket.flow : [];
  if (flow.length === 0) {
    host.append(el('div', 'tickets-empty', '还没有流转记录。'));
    return;
  }
  for (const event of flow) {
    const row = el('article', `ticket-event tone-${statusTone(event.stage)}`);
    const head = el('div', 'ticket-event-head');
    head.append(el('span', 'ticket-event-time', dateText(event.at)));
    head.append(el('span', 'ticket-event-actor', actorText(event.actor)));
    head.append(
      el('span', 'ticket-event-stage', stageText(event.stage))
    );
    head.append(el('span', 'ticket-event-action', event.action || ''));
    row.append(head);
    if (event.note) row.append(el('div', 'ticket-event-note', event.note));
    if (event.result) row.append(el('div', 'ticket-event-result', event.result));
    host.append(row);
  }
}

function reportCard(report, options = {}) {
  const card = el('article', 'ticket-report');
  const head = el('div', 'ticket-report-head');
  if (options.ticket) {
    head.append(
      el(
        'span',
        'ticket-report-ticket',
        [options.ticket.key, options.ticket.title].filter(Boolean).join(' · ')
      )
    );
  }
  head.append(el('span', 'ticket-report-title', report.title || '进展报告'));
  head.append(
    el(
      'span',
      `ticket-report-kind tone-${reportKindTone(report.kind)}`,
      reportKindLabel(report.kind)
    )
  );
  head.append(el('span', 'ticket-report-time', dateText(report.at)));
  card.append(head);
  if (report.summary) {
    const summary =
      typeof window.YahMarkdown?.plain === 'function'
        ? window.YahMarkdown.plain(report.summary)
        : String(report.summary).replace(/\s+/g, ' ').trim();
    card.append(el('div', 'ticket-report-summary', summary));
  }
  if (report.note) {
    const note =
      typeof window.YahMarkdown?.plain === 'function'
        ? window.YahMarkdown.plain(report.note)
        : String(report.note).replace(/\s+/g, ' ').trim();
    card.append(el('div', 'ticket-report-note', note));
  }
  card.append(
    el('div', 'ticket-report-actor', actorText(report.actor))
  );
  const actions = el('div', 'ticket-report-actions');
  const read = el('button', 'tickets-button', '阅读报告');
  read.type = 'button';
  read.addEventListener('click', () => {
    if (!window.YahMarkdown?.openReport) return;
    window.YahMarkdown.openReport(
      {
        ...report,
        ticketKey: options.ticket?.key || report.ticketKey || '',
        ticketTitle: options.ticket?.title || report.ticketTitle || '',
        ticketStatus: options.ticket?.status || report.ticketStatus || '',
      },
      { ticket: options.ticket || null }
    );
  });
  actions.append(read);
  card.append(actions);
  return card;
}

function renderReports(ticket, hostId, limit = 0) {
  const host = document.getElementById(hostId);
  if (!host) return;
  clear(host);
  const reports = Array.isArray(ticket.reports)
    ? ticket.reports.slice().reverse()
    : [];
  const items = limit > 0 ? reports.slice(0, limit) : reports;
  if (items.length === 0) {
    host.append(el('div', 'tickets-empty', '还没有报告。'));
    return;
  }
  for (const report of items) {
    host.append(
      reportCard(report, {
        ticket: {
          key: ticket.key,
          title: ticket.title,
          status: ticket.status,
        },
      })
    );
  }
}

function renderTaskOverview(ticket) {
  const host = document.getElementById('ticket-task-overview');
  const count = document.getElementById('ticket-task-count');
  if (!host) return;
  clear(host);
  const tasks = Array.isArray(ticket.tasks) ? ticket.tasks : [];
  if (count) count.textContent = `${tasks.length} 个任务`;
  if (tasks.length === 0) {
    host.append(
      el(
        'div',
        'tickets-empty',
        '还没有任务。架构师会在专属对话里决定直接执行还是拆成多个任务。'
      )
    );
    return;
  }
  const grid = el('div', 'ticket-task-overview-grid');
  for (const task of tasks) {
    const card = el('button', 'ticket-task-overview-card');
    card.type = 'button';
    card.classList.add(`tone-${statusTone(task.status)}`);
    card.addEventListener('click', () => {
      activeTaskId = task.id;
      setTab('tasks');
    });
    const head = el('div', 'ticket-task-overview-head');
    head.append(el('span', 'ticket-task-overview-title', task.title));
    head.append(
      el(
        'span',
        `ticket-status tone-${statusTone(task.status)}`,
        statusLabel(task.status)
      )
    );
    card.append(head);
    card.append(
      el(
        'div',
        'ticket-task-overview-meta',
        `${task.agentName || task.agentId || '未分配'} · ${
          (task.runs || []).length
        } 轮对话`
      )
    );
    if (task.result) {
      card.append(
        el('div', 'ticket-task-overview-result', task.result)
      );
    }
    grid.append(card);
  }
  host.append(grid);
}

function renderTicket(ticket) {
  currentTicket = ticket;
  document.title = `YAH - ${ticket.key} ${ticket.title}`;
  const key = document.getElementById('ticket-key');
  if (key) key.textContent = ticket.key;
  const title = document.getElementById('ticket-title');
  if (title) {
    title.textContent = ticket.title;
    title.classList.toggle('untitled', ticket.titlePending === true);
  }
  const status = document.getElementById('ticket-status');
  if (status) {
    status.textContent = statusLabel(ticket.status);
    status.className = `ticket-status tone-${statusTone(ticket.status)}`;
  }
  const meta = document.getElementById('ticket-meta');
  if (meta) {
    renderMeta(meta, [
      { label: '优先级', value: String(ticket.priority || 'normal') },
      {
        label: '架构师',
        value: ticket.architect?.title || (ticket.status === 'draft' ? '待提交' : '未创建'),
      },
      {
        label: '任务',
        value: `${(ticket.tasks || []).filter((task) => task.status === 'done').length}/${
          (ticket.tasks || []).length
        }`,
      },
      { label: '创建', value: dateText(ticket.createdAt) },
      { label: '更新', value: dateText(ticket.updatedAt) },
    ]);
  }
  renderProgress(
    document.getElementById('ticket-progress-bar'),
    ticket.progress,
    document.getElementById('ticket-progress-value')
  );
  const description = document.getElementById('ticket-description');
  if (description) description.textContent = text(ticket.description, '无');
  const acceptance = document.getElementById('ticket-acceptance');
  if (acceptance) acceptance.textContent = text(ticket.acceptance, '无');
  const result = document.getElementById('ticket-result');
  if (result) result.textContent = text(ticket.result, '尚未完成');
  const architectMeta = document.getElementById('ticket-architect-meta');
  if (architectMeta) {
    architectMeta.textContent = ticket.architect?.sessionId
      ? `${ticket.architect.title || '架构师'} · ${ticket.architect.agentId || ''}`
      : ticket.status === 'draft'
        ? '需求确认后由项目经理提交，系统会为这张工单创建专属架构师会话。'
        : '未创建架构师会话';
  }
  const architectAgent = document.getElementById('ticket-architect-agent');
  if (architectAgent) {
    architectAgent.textContent =
      ticket.status === 'draft'
        ? '项目经理 · 当前对话绑定这张临时工单'
        : ticket.architect?.sessionId
          ? `${ticket.architect.title || '架构师'} · ${ticket.architect.agentId || ''}`
          : '尚未创建';
  }
  const conversationTab = document.getElementById('ticket-conversation-tab');
  if (conversationTab) conversationTab.textContent = '主题思考';
  const conversationLabel = document.getElementById('ticket-conversation-label');
  if (conversationLabel) conversationLabel.textContent = '主题思考';
  renderTaskOverview(ticket);
  renderReports(ticket, 'ticket-recent-reports', 3);
  renderReports(ticket, 'ticket-reports');
  renderFlow(ticket);
  renderTaskList(ticket);
  const retry = document.getElementById('ticket-retry');
  if (retry) {
    retry.classList.toggle(
      'hidden',
      !['blocked', 'review'].includes(ticket.status)
    );
  }
  const manager = document.getElementById('ticket-manager');
  if (manager) {
    manager.textContent = '工单列表';
  }
  if (activeTab === 'architect') void loadArchitectPanel(ticket);
  if (activeTab === 'tasks') void renderTaskDetail(ticket);
}

function setTab(tab) {
  activeTab = tab;
  for (const button of document.querySelectorAll('.ticket-tab')) {
    button.classList.toggle('active', button.dataset.tab === tab);
  }
  for (const panel of document.querySelectorAll('.ticket-panel-view')) {
    panel.classList.toggle(
      'active',
      panel.id === `ticket-panel-${tab}`
    );
  }
  if (!currentTicket) return;
  if (tab === 'architect') void loadArchitectPanel(currentTicket);
  if (tab === 'tasks') void renderTaskDetail(currentTicket);
}

/* ------------------------------ conversations ---------------------- */

function prettyArgs(value) {
  const raw = String(value ?? '');
  if (!raw.trim()) return '';
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

function stepBlock(step) {
  if (!step || step.placeholder === true) return null;
  if (step.kind === 'thinking') {
    const body = String(step.text || '').trim();
    if (!body) return null;
    const details = document.createElement('details');
    details.className = 'convo-thinking';
    const summary = document.createElement('summary');
    summary.append(
      el('span', 'convo-step-label', '思考'),
      el('span', 'convo-step-meta', `${body.length} 字`)
    );
    details.append(summary);
    details.append(el('pre', 'convo-pre', body));
    return details;
  }
  if (step.kind === 'text') {
    const body = String(step.text || '').trim();
    if (!body) return null;
    return el('div', 'convo-text', body);
  }
  if (step.kind === 'call') {
    const wrap = el('div', 'convo-tool');
    const head = el('div', 'convo-tool-head');
    head.append(el('span', 'convo-step-label', '工具调用'));
    head.append(el('span', 'convo-tool-name', step.name || ''));
    wrap.append(head);
    const args = prettyArgs(step.arguments);
    if (args) wrap.append(el('pre', 'convo-pre convo-args', args));
    return wrap;
  }
  if (step.kind === 'result') {
    const details = document.createElement('details');
    details.className = step.ok === false ? 'convo-result error' : 'convo-result';
    const summary = document.createElement('summary');
    summary.append(
      el('span', 'convo-step-label', '工具结果'),
      el('span', 'convo-tool-name', step.name || ''),
      el('span', 'convo-step-meta', step.ok === false ? '失败' : '完成')
    );
    details.append(summary);
    details.append(el('pre', 'convo-pre', String(step.output || '')));
    return details;
  }
  if (step.kind === 'status') {
    return el(
      'div',
      step.ok === false ? 'convo-status error' : 'convo-status',
      step.label || ''
    );
  }
  if (step.kind === 'goal' || step.kind === 'compact') {
    return el(
      'div',
      'convo-status',
      `${step.kind === 'goal' ? '目标' : '上下文压缩'}：${String(
        step.text || ''
      ).slice(0, 4000)}`
    );
  }
  return null;
}

function renderTranscript(host, session) {
  if (!host) return;
  const messages = Array.isArray(session?.msgs) ? session.msgs : [];
  const size = messages.reduce(
    (sum, msg) =>
      sum +
      String(msg.text || '').length +
      (Array.isArray(msg.steps)
        ? msg.steps.reduce(
            (stepSum, step) =>
              stepSum +
              String(step.text || '').length +
              String(step.arguments || '').length +
              String(step.output || '').length,
            0
          )
        : 0),
    0
  );
  const signature = `${session?.id || ''}:${messages.length}:${size}`;
  if (host.dataset.signature === signature) return;
  const atBottom =
    host.scrollHeight - host.scrollTop - host.clientHeight < 48;
  host.dataset.signature = signature;
  clear(host);
  if (messages.length === 0) {
    host.append(
      el(
        'div',
        'tickets-empty',
        '还没有主题思考。从首页发起需求后，完整的系统提示词、思考和工具调用会显示在这里。'
      )
    );
    return;
  }
  messages.forEach((msg, index) => {
    const role = String(msg.role || 'User');
    if (role === 'User') {
      const card = el('article', 'convo-msg user');
      card.append(el('div', 'convo-role', '用户'));
      const body = el('div', 'convo-user-text', msg.text || '');
      card.append(body);
      host.append(card);
      return;
    }
    if (role === 'Compact') {
      host.append(
        el('article', 'convo-msg system', `上下文压缩：${msg.text || ''}`)
      );
      return;
    }
    const card = el('article', 'convo-msg agent');
    const head = el('div', 'convo-head');
    head.append(el('span', 'convo-role', 'Agent'));
    head.append(el('span', 'convo-index', `#${index + 1}`));
    card.append(head);
    const steps = Array.isArray(msg.steps) ? msg.steps : [];
    const textSteps = new Set();
    for (const step of steps) {
      if (step.kind === 'text') textSteps.add(String(step.text || '').trim());
      const block = stepBlock(step);
      if (block) card.append(block);
    }
    const finalText = String(msg.text || '').trim();
    if (finalText && !textSteps.has(finalText)) {
      card.append(el('div', 'convo-text', finalText));
    }
    if (steps.length === 0 && !finalText) {
      card.append(el('div', 'convo-status', '等待输出…'));
    }
    host.append(card);
  });
  if (atBottom) host.scrollTop = host.scrollHeight;
}

async function fetchSession(sessionId) {
  const data = await requestJson(
    `/api/sessions/${encodeURIComponent(sessionId)}`
  );
  return data?.session || null;
}

async function mountConversation(host, sessionId, options = {}) {
  if (!host || !sessionId) return;
  try {
    const session = await fetchSession(sessionId);
    if (!session) return;
    if (Number.isInteger(options.sliceFrom) && options.sliceFrom > 0) {
      session.msgs = (session.msgs || []).slice(options.sliceFrom);
    }
    renderTranscript(host, session);
  } catch (error) {
    host.dataset.signature = '';
    clear(host);
    host.append(el('div', 'tickets-empty', `对话加载失败：${error.message}`));
  }
}

async function renderSystemPrompt(host, sessionId, agentId = '') {
  if (!host || !sessionId) return;
  const key = `${sessionId}:${agentId}`;
  if (host.dataset.key === key && host.dataset.ready === '1') return;
  host.dataset.key = key;
  host.dataset.ready = '0';
  clear(host);
  host.append(el('div', 'tickets-empty', '正在读取系统提示词…'));
  try {
    const query = agentId ? `?agentId=${encodeURIComponent(agentId)}` : '';
    const data = await requestJson(
      `/api/sessions/${encodeURIComponent(sessionId)}/system${query}`
    );
    clear(host);
    const details = document.createElement('details');
    details.className = 'convo-system';
    const summary = document.createElement('summary');
    summary.append(
      el('span', 'convo-step-label', '系统提示词'),
      el(
        'span',
        'convo-step-meta',
        `${data.agent?.name || data.agent?.id || 'Agent'} · ${
          (data.tools || []).length
        } 个工具 · ${String(data.system || '').length} 字`
      )
    );
    details.append(summary);
    const tools = el('div', 'convo-tools');
    for (const tool of data.tools || []) {
      tools.append(el('span', 'convo-tool-chip', tool));
    }
    details.append(tools);
    details.append(el('pre', 'convo-pre convo-system-text', data.system || ''));
    host.append(details);
    host.dataset.ready = '1';
  } catch (error) {
    clear(host);
    host.append(
      el('div', 'tickets-empty', `系统提示词加载失败：${error.message}`)
    );
    host.dataset.ready = '0';
  }
}

async function loadArchitectPanel(ticket) {
  const draft = ticket?.status === 'draft';
  const sessionId = draft
    ? ticket?.managerId
    : ticket?.architect?.sessionId;
  const convo = document.getElementById('ticket-architect-convo');
  const system = document.getElementById('ticket-architect-system');
  if (!sessionId) {
    if (convo) {
      clear(convo);
      convo.append(
        el(
          'div',
          'tickets-empty',
          '这张工单还没有可查看的对话。'
        )
      );
    }
    if (system) clear(system);
    return;
  }
  if (
    draft &&
    (ticket.draftStartSeq === null || ticket.draftStartSeq === undefined)
  ) {
    if (system) clear(system);
    if (convo) {
      clear(convo);
      convo.append(
        el(
          'div',
          'tickets-empty',
          '这里会显示这张工单的主题思考。请从首页底部输入新的需求。'
        )
      );
    }
    return;
  }
  if (system) void renderSystemPrompt(system, sessionId);
  await mountConversation(convo, sessionId, {
    sliceFrom: draft ? Number(ticket.draftStartSeq) || 0 : 0,
  });
}

function renderTaskList(ticket) {
  const host = document.getElementById('ticket-task-list');
  if (!host) return;
  clear(host);
  const tasks = Array.isArray(ticket.tasks) ? ticket.tasks : [];
  if (tasks.length === 0) {
    host.append(el('div', 'tickets-empty', '还没有任务'));
    return;
  }
  if (!activeTaskId || !tasks.some((task) => task.id === activeTaskId)) {
    activeTaskId = tasks[0].id;
  }
  for (const task of tasks) {
    const button = el('button', 'ticket-task-tab');
    button.type = 'button';
    button.classList.toggle('active', task.id === activeTaskId);
    button.classList.add(`tone-${statusTone(task.status)}`);
    button.append(el('span', 'ticket-task-tab-title', task.title));
    button.append(
      el(
        'span',
        'ticket-task-tab-meta',
        `${task.agentName || task.agentId || '未分配'} · ${statusLabel(task.status)}`
      )
    );
    button.addEventListener('click', () => {
      activeTaskId = task.id;
      renderTaskList(ticket);
      void renderTaskDetail(ticket);
    });
    host.append(button);
  }
}

async function renderTaskDetail(ticket) {
  const host = document.getElementById('ticket-task-detail');
  if (!host) return;
  const tasks = Array.isArray(ticket.tasks) ? ticket.tasks : [];
  const task = tasks.find((item) => item.id === activeTaskId) || tasks[0] || null;
  if (!task) {
    clear(host);
    host.append(el('div', 'tickets-empty', '选择一个任务查看对话和系统提示词'));
    return;
  }
  const sessionId = task.sessionId;
  const signature = `${task.id}:${task.status}:${task.updatedAt}:${
    (task.runs || []).length
  }`;
  if (host.dataset.signature !== signature) {
    host.dataset.signature = signature;
    clear(host);
    const head = el('div', 'ticket-task-detail-head');
    const titleWrap = el('div', 'ticket-task-detail-title-wrap');
    titleWrap.append(el('span', 'ticket-task-detail-title', task.title));
    titleWrap.append(
      el(
        'span',
        `ticket-status tone-${statusTone(task.status)}`,
        statusLabel(task.status)
      )
    );
    head.append(titleWrap);
    host.append(head);

    const meta = el('div', 'ticket-task-detail-meta');
    meta.append(
      el('span', 'ticket-chip', `Agent：${task.agentName || task.agentId || '—'}`)
    );
    meta.append(el('span', 'ticket-chip', `轮次：${(task.runs || []).length}`));
    if (Array.isArray(task.branches) && task.branches.length > 0) {
      const branches = task.branches
        .map((branch) => branch?.branch || '')
        .filter(Boolean)
        .join(' · ');
      if (branches) meta.append(el('span', 'ticket-chip', `分支：${branches}`));
    }
    host.append(meta);

    const grid = el('div', 'ticket-task-fields');
    const fields = [
      ['Prompt', task.prompt],
      ['验收标准', task.acceptance],
      ['分配原因', task.reason],
      ['结果', task.result],
    ];
    for (const [label, value] of fields) {
      if (!value) continue;
      const field = el('div', 'ticket-task-field');
      field.append(el('span', 'ticket-task-label', label));
      field.append(el('div', 'ticket-copy', value));
      grid.append(field);
    }
    host.append(grid);

    const runs = Array.isArray(task.runs) ? task.runs : [];
    if (runs.length > 0) {
      const runsWrap = el('div', 'ticket-task-runs');
      runsWrap.append(el('span', 'ticket-task-label', '运行记录'));
      for (const run of runs.slice().reverse()) {
        const row = el('div', 'ticket-task-run');
        row.append(
          el(
            'span',
            'ticket-task-run-agent',
            `${run.agentName || run.agentId || '—'}`
          )
        );
        row.append(
          el(
            'span',
            `ticket-status tone-${statusTone(run.status)}`,
            statusLabel(run.status)
          )
        );
        row.append(el('span', 'ticket-task-run-time', dateText(run.at)));
        runsWrap.append(row);
      }
      host.append(runsWrap);
    }

    const systemHost = el('div', 'ticket-system-host');
    const agentIds = [];
    for (const item of [
      { agentId: task.agentId, agentName: task.agentName },
      ...(task.runs || []),
    ]) {
      if (item.agentId && !agentIds.some((entry) => entry.agentId === item.agentId)) {
        agentIds.push({
          agentId: item.agentId,
          agentName: item.agentName || item.agentId,
        });
      }
    }
    let selectedAgentId = task.agentId || '';
    if (agentIds.length > 1) {
      const tools = el('div', 'ticket-task-system-tools');
      const label = el('span', 'ticket-task-label', '系统提示词 Agent');
      const select = document.createElement('select');
      select.className = 'ticket-agent-select';
      for (const entry of agentIds) {
        const option = document.createElement('option');
        option.value = entry.agentId;
        option.textContent = entry.agentName;
        option.selected = entry.agentId === selectedAgentId;
        select.append(option);
      }
      select.addEventListener('change', () => {
        selectedAgentId = select.value;
        void renderSystemPrompt(systemHost, sessionId, selectedAgentId);
      });
      tools.append(label, select);
      host.append(tools);
    }
    host.append(systemHost);
    void renderSystemPrompt(systemHost, sessionId, selectedAgentId);

    const convo = el('div', 'ticket-convo');
    host.append(convo);
    void mountConversation(convo, sessionId);
    return;
  }
  const convo = host.querySelector('.ticket-convo');
  await mountConversation(convo, sessionId);
}

async function loadTicket() {
  try {
    const data = await requestJson(
      `/api/tickets/detail/${encodeURIComponent(ticketId)}`
    );
    const ticket = data?.ticket;
    if (!ticket) throw new Error('ticket not found');
    const signature = JSON.stringify(ticket);
    if (signature === detailSignature) return;
    detailSignature = signature;
    renderTicket(ticket);
  } catch (error) {
    const title = document.getElementById('ticket-title');
    if (title) title.textContent = `加载失败：${error.message}`;
  }
}

function retryTicket() {
  requestJson('/api/tickets/retry', {
    method: 'POST',
    body: JSON.stringify({ ticketId, note: '从工单窗口重新开始' }),
  })
    .then(() => {
      detailSignature = '';
      void loadTicket();
    })
    .catch((error) => {
      console.error('retry ticket failed', error);
    });
}

function initManager() {
  bindTitlebar();
  document.getElementById('tickets-search')?.addEventListener('input', (event) => {
    ticketQuery = String(event.target?.value || '').trim();
    renderTicketRows();
  });
  void loadTickets();
  setInterval(() => void loadTickets(), 2000);
}

function initTicket() {
  bindTitlebar();
  document.getElementById('ticket-retry')?.addEventListener('click', retryTicket);
  document.getElementById('ticket-manager')?.addEventListener('click', () => {
    if (api?.openTicketManager) {
      void api.openTicketManager(managerId);
      return;
    }
    const url = new URL('/tickets.html', location.href);
    if (managerId) url.searchParams.set('managerId', managerId);
    window.open(url.toString(), '_blank');
  });
  document
    .getElementById('ticket-architect-refresh')
    ?.addEventListener('click', () => {
      detailSignature = '';
      void loadTicket();
      if (currentTicket) void loadArchitectPanel(currentTicket);
    });
  for (const button of document.querySelectorAll('.ticket-tab')) {
    button.addEventListener('click', () => setTab(button.dataset.tab));
  }
  if (!ticketId) {
    const title = document.getElementById('ticket-title');
    if (title) title.textContent = '缺少 ticketId';
    return;
  }
  void loadTicket();
  setInterval(() => void loadTicket(), 2000);
  setInterval(() => {
    if (!currentTicket) return;
    if (activeTab === 'architect') {
      void loadArchitectPanel(currentTicket);
    } else if (activeTab === 'tasks') {
      const convo = document.querySelector(
        '#ticket-task-detail .ticket-convo'
      );
      const task = (currentTicket.tasks || []).find(
        (item) => item.id === activeTaskId
      );
      if (convo && task) void mountConversation(convo, task.sessionId);
    }
  }, 2500);
}

if (document.body.classList.contains('tickets-window')) initManager();
else initTicket();
