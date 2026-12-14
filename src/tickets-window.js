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
const DETAIL_TABS = new Set([
  'overview',
  'thinking',
  'tasks',
  'reports',
  'flow',
]);
let pageActive = !embedded;

function postDetailTabState() {
  if (!embedded) return;
  try {
    window.parent?.postMessage(
      { type: 'yah:detail-tab-active', tab: activeTab },
      location.origin
    );
  } catch {
    /* ignore cross-window failures */
  }
}

window.addEventListener('message', (event) => {
  if (event.data?.type === 'yah:detail-tab') {
    if (!embedded) return;
    const tab = String(event.data.tab || '');
    if (!DETAIL_TABS.has(tab) || tab === activeTab) return;
    setTab(tab);
    return;
  }
  if (event.data?.type !== 'yah:frame-visibility') return;
  const active = event.data.active === true;
  if (active === pageActive) return;
  pageActive = active;
  if (!active) return;
  postDetailTabState();
  void loadTicket();
  if (activeTab === 'thinking') void loadThinkingPanel(currentTicket);
});

function el(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function clear(node) {
  if (node) node.replaceChildren();
}

function capturePanelScroll(host) {
  const panel = host?.closest('.ticket-panel-view') || host;
  if (!panel) return null;
  return {
    panel,
    top: panel.scrollTop,
    atBottom:
      panel.scrollHeight - panel.scrollTop - panel.clientHeight < 48,
  };
}

function restorePanelScroll(state) {
  if (!state?.panel) return;
  state.panel.scrollTop = state.atBottom
    ? state.panel.scrollHeight
    : state.top;
}

function text(value, fallback = '—') {
  const raw = String(value ?? '').trim();
  return raw || fallback;
}

function renderTicketMarkdown(node, value, fallback) {
  if (!node) return;
  const source = String(value ?? '').trim();
  node.classList.add('ticket-copy-md');
  node.classList.toggle('is-empty', !source);
  if (!source) {
    node.textContent = fallback;
    return;
  }
  if (window.YahMarkdown?.render) {
    const body = el('div', 'md-body');
    window.YahMarkdown.render(body, source);
    node.replaceChildren(body);
  } else {
    node.textContent = source;
  }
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

function firstProgressSentence(value, limit = 160) {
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

function progressHeadline(ticket, fallback = '') {
  const headline = String(ticket?.statusHeadline || '').trim();
  const bare = headline.replace(/[。.!！]+$/, '').trim();
  if (headline && !GENERIC_PROGRESS_HEADLINES.has(bare)) return headline;
  return (
    firstProgressSentence(ticket?.statusDetail) || headline || fallback
  );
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

function reportScope(report) {
  const value = String(report?.scope || '').trim().toLowerCase();
  if (value === 'task' || value === 'ticket') return value;
  return report?.actor?.role === 'task' ? 'task' : 'ticket';
}

function reportCategory(report) {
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

function reportCategoryLabel(category) {
  if (category === 'progress') return '进度';
  if (category === 'report') return '报告';
  return '流程';
}

function reportExcerptText(report) {
  const provided = String(report?.excerpt || '').trim();
  if (provided) return provided;
  const plain =
    typeof window.YahMarkdown?.plain === 'function'
      ? window.YahMarkdown.plain(report?.summary || '')
      : String(report?.summary || '');
  const line = plain.replace(/\s+/g, ' ').trim();
  return line.length > 160 ? `${line.slice(0, 160)}…` : line;
}

function reportReadLabel(report) {
  return report?.readAt ? '已阅读' : '未阅读';
}

function reportReadClass(report) {
  return report?.readAt ? 'is-read' : 'is-unread';
}

function markReportRead(report, node) {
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

function openTicketWindow(id) {
  if (!id) return;
  try {
    if (
      window.parent &&
      window.parent !== window &&
      typeof window.parent.yahOpenTicket === 'function'
    ) {
      window.parent.yahOpenTicket(id);
      return;
    }
  } catch {
    /* ignore cross-window access */
  }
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

function renderTicketRow(ticket) {
  const row = el('button', 'ticket-row');
  row.type = 'button';
  row.classList.add(`tone-${statusTone(ticket.status)}`);
  row.addEventListener('click', () => openTicketWindow(ticket.id));

  const main = el('div', 'ticket-row-main');
  const head = el('div', 'ticket-row-head');
  head.append(
    el(
      'span',
      `ticket-status tone-${statusTone(ticket.status)}`,
      statusLabel(ticket.status)
    )
  );
  head.append(el('span', 'ticket-row-key', ticket.key));
  const titleNode = el('span', 'ticket-row-title', ticket.title);
  if (ticket.titlePending === true) titleNode.classList.add('untitled');
  head.append(titleNode);
  main.append(head);

  const meta = el('div', 'ticket-row-meta');
  const headline =
    progressHeadline(ticket) ||
    (ticket.status === 'draft' ? '等待提交需求' : '');
  if (headline) {
    meta.append(
      el('span', 'ticket-row-sub ticket-row-progress-text', headline)
    );
  }
  meta.append(
    el(
      'span',
      'ticket-row-sub',
      dateText(ticket.publishedAt || ticket.createdAt || ticket.updatedAt)
    )
  );
  main.append(meta);

  row.append(main);
  return row;
}

const ARCHIVE_PAGE_SIZE = 10;
let allTickets = [];
let ticketQuery = '';
let archivedExtra = [];
let archivedTotal = 0;
let archivedLoading = false;
let archivedLoadedAt = 0;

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

function publishedAt(ticket) {
  return Number(
    ticket.publishedAt || ticket.createdAt || ticket.updatedAt || 0
  );
}

function renderArchiveDivider() {
  const divider = el('div', 'tickets-archive-divider');
  divider.append(el('span', 'tickets-archive-divider-label', '归档'));
  return divider;
}

function renderTicketRows() {
  const list = document.getElementById('tickets-list');
  const empty = document.getElementById('tickets-empty');
  if (!list) return;
  const scrollTop = list.scrollTop;
  clear(list);
  const filtered = allTickets
    .filter((ticket) => ticketMatches(ticket, ticketQuery))
    .sort((left, right) => publishedAt(right) - publishedAt(left));
  const active = filtered.filter((ticket) => ticket.status !== 'done');
  const archived = filtered.filter((ticket) => ticket.status === 'done');
  for (const ticket of active) list.append(renderTicketRow(ticket));
  if (archived.length > 0) {
    list.append(renderArchiveDivider());
    for (const ticket of archived) list.append(renderTicketRow(ticket));
  }
  if (empty) {
    empty.textContent = ticketQuery
      ? '没有匹配的工单。'
      : '还没有工单。';
    empty.classList.toggle('hidden', filtered.length > 0);
  }
  list.scrollTop = scrollTop;
  document.title = `YAH - 工单 · ${filtered.length}`;
}

async function loadTickets() {
  if (!pageActive || document.hidden) return;
  try {
    const data = await requestJson(
      `/api/tickets?managerId=${encodeURIComponent(
        managerId
      )}&archivedLimit=${ARCHIVE_PAGE_SIZE}`
    );
    const baseTickets = Array.isArray(data?.tickets) ? data.tickets : [];
    const baseIds = new Set(baseTickets.map((ticket) => ticket.id));
    archivedExtra = archivedExtra.filter(
      (ticket) => !baseIds.has(ticket.id)
    );
    allTickets = [...baseTickets, ...archivedExtra];
    if (Number.isFinite(Number(data?.archivedTotal))) {
      archivedTotal = Number(data.archivedTotal);
    }
    renderTicketRows();
  } catch (error) {
    const empty = document.getElementById('tickets-empty');
    if (empty) {
      empty.textContent = `加载失败：${error.message}`;
      empty.classList.remove('hidden');
    }
  }
}

function archivedOffset() {
  return Math.min(ARCHIVE_PAGE_SIZE + archivedExtra.length, archivedTotal);
}

async function loadMoreArchivedTickets() {
  if (archivedLoading || archivedOffset() >= archivedTotal) return;
  archivedLoading = true;
  try {
    const data = await requestJson(
      `/api/tickets/archive?managerId=${encodeURIComponent(
        managerId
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
    if (items.length > 0) await loadTickets();
  } catch (error) {
    console.error('load archived tickets failed', error);
  } finally {
    archivedLoading = false;
  }
}

/* ------------------------------------------------------------------ */
/* Ticket detail                                                       */
/* ------------------------------------------------------------------ */

let currentTicket = null;
const initialTab = String(params.get('tab') || '').trim();
let activeTab = DETAIL_TABS.has(initialTab) ? initialTab : 'thinking';
let detailSignature = '';
let thinkingRenderToken = 0;
const panelDirty = {
  tasks: true,
  reports: true,
  flow: true,
};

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
    reply: '回复',
    retry: '重试',
    done: '完成',
    blocked: '阻塞',
  };
  return labels[stage] || stage || '事件';
}

function renderFlow(ticket) {
  const host = document.getElementById('ticket-timeline');
  if (!host) return;
  const scrollState = capturePanelScroll(host);
  clear(host);
  const flow = Array.isArray(ticket.flow)
    ? [...ticket.flow].sort((left, right) => (left.at || 0) - (right.at || 0))
    : [];
  if (flow.length === 0) {
    host.append(el('div', 'tickets-empty', '还没有流转记录。'));
    restorePanelScroll(scrollState);
    return;
  }
  for (const event of flow) {
    const row = el('div', 'ticket-event');
    const line = el('div', 'ticket-event-line');
    const action = String(
      event.action || stageText(event.stage) || '事件'
    ).trim();
    const content = String(event.note || event.result || '')
      .replace(/\s+/g, ' ')
      .trim();
    line.append(el('span', 'ticket-event-action', action));
    if (content) {
      line.append(el('span', 'ticket-event-sep', '：'));
      line.append(el('span', 'ticket-event-content', content));
    }
    row.title = content ? `${action}：${content}` : action;
    row.append(
      line,
      el('span', 'ticket-event-time', dateText(event.at))
    );
    host.append(row);
  }
  restorePanelScroll(scrollState);
}

function reportCard(report, options = {}) {
  const scope = reportScope(report);
  const category = reportCategory(report);
  const item = el('div', 'ticket-report-item');
  const card = el(
    'button',
    `ticket-report${scope === 'task' ? ' task-report' : ''}`
  );
  card.type = 'button';
  const excerpt = reportExcerptText(report);
  card.append(el('div', 'ticket-report-title', report.title || '进展报告'));
  if (excerpt) {
    card.append(el('div', 'ticket-report-summary', excerpt));
  }
  const foot = el('div', 'ticket-report-foot');
  const footLeft = el('span', 'ticket-report-foot-left');
  const read = el(
    'span',
    `ticket-report-read ${reportReadClass(report)}`,
    reportReadLabel(report)
  );
  footLeft.append(
    el(
      'span',
      `ticket-report-category tone-${category}`,
      reportCategoryLabel(category)
    ),
    read
  );
  foot.append(
    footLeft,
    el('span', 'ticket-report-time', dateText(report.at))
  );
  card.append(foot);
  card.addEventListener('click', () => {
    markReportRead(report, read);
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
  const inline = el('div', 'ticket-report-inline hidden');
  let inlineLoaded = false;
  let inlineLoading = false;
  const loadInline = async () => {
    if (inlineLoaded || inlineLoading) return;
    inlineLoading = true;
    inline.replaceChildren(
      el('div', 'ticket-report-loading', '正在加载报告…')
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
      const body = el('div', 'ticket-report-inline-body md-body');
      if (typeof window.YahMarkdown?.render === 'function') {
        window.YahMarkdown.render(body, source || excerpt || '没有报告内容');
      } else {
        body.textContent = source || excerpt || '没有报告内容';
      }
      inline.replaceChildren(body);
      inlineLoaded = true;
    } catch (error) {
      inline.replaceChildren(
        el(
          'div',
          'ticket-report-inline-error',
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

function reportGroupCaption(title, count) {
  const head = el('div', 'ticket-report-group-head');
  head.append(
    el('span', 'ticket-report-group-title', title),
    el('span', 'ticket-report-group-count', `${count} 份`)
  );
  return head;
}

function taskReportGroup(reports, ticket) {
  const details = document.createElement('details');
  details.className = 'ticket-report-group ticket-report-group-task';
  const summary = document.createElement('summary');
  const toggle = el('span', 'ticket-report-group-toggle', '展开');
  const latest = reports[reports.length - 1] || null;
  summary.append(
    el('span', 'ticket-report-group-title', '任务报告'),
    el('span', 'ticket-report-group-count', `${reports.length} 份`),
    el(
      'span',
      'ticket-report-group-latest',
      latest ? `最新：${latest.title || '进展报告'}` : ''
    ),
    toggle
  );
  details.append(summary);
  const list = el('div', 'ticket-report-group-list');
  for (const report of reports) {
    list.append(reportCard(report, { ticket }));
  }
  details.append(list);
  details.addEventListener('toggle', () => {
    toggle.textContent = details.open ? '收起' : '展开';
  });
  return details;
}

function renderReports(ticket, hostId, limit = 0) {
  const host = document.getElementById(hostId);
  if (!host) return;
  const scrollState = capturePanelScroll(host);
  clear(host);
  const reports = Array.isArray(ticket.reports) ? ticket.reports : [];
  const count = document.getElementById('ticket-report-count');
  if (hostId === 'ticket-reports' && count) {
    count.textContent = reports.length > 0 ? `${reports.length} 份` : '';
  }
  const items = limit > 0 ? reports.slice(-limit) : reports;
  if (items.length === 0) {
    host.append(el('div', 'tickets-empty', '还没有报告。'));
    restorePanelScroll(scrollState);
    return;
  }
  const ticketInfo = {
    key: ticket.key,
    title: ticket.title,
    status: ticket.status,
  };
  const ticketReports = items.filter(
    (report) => reportScope(report) !== 'task'
  );
  const taskReports = items.filter((report) => reportScope(report) === 'task');
  if (ticketReports.length > 0) {
    if (taskReports.length > 0) {
      host.append(reportGroupCaption('工单报告', ticketReports.length));
    }
    for (const report of ticketReports) {
      host.append(reportCard(report, { ticket: ticketInfo }));
    }
  }
  if (taskReports.length > 0) {
    host.append(taskReportGroup(taskReports, ticketInfo));
  }
  restorePanelScroll(scrollState);
}

function renderTaskOverview(ticket) {
  const host = document.getElementById('ticket-task-overview');
  const count = document.getElementById('ticket-task-count');
  if (!host) return;
  const scrollState = capturePanelScroll(host);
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
    restorePanelScroll(scrollState);
    return;
  }
  const grid = el('div', 'ticket-task-overview-grid');
  for (const task of tasks) {
    const card = el('button', 'ticket-task-overview-card');
    card.type = 'button';
    card.classList.add(`tone-${statusTone(task.status)}`);
    card.addEventListener('click', () => {
      try {
        if (window.parent && typeof window.parent.yahOpenTask === 'function') {
          window.parent.yahOpenTask(task.id);
          return;
        }
      } catch {
        /* ignore cross-window access */
      }
      const url = new URL('/tasks.html', location.href);
      url.searchParams.set('taskId', task.id);
      if (managerId) url.searchParams.set('managerId', managerId);
      location.href = url.toString();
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
        [
          task.agentName || task.agentId || '未分配',
          task.model,
          task.reasoningEffort,
          `${(task.runs || []).length} 轮对话`,
        ]
          .filter(Boolean)
          .join(' · ')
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
  restorePanelScroll(scrollState);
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
  const progressLine = document.getElementById('ticket-progress-line');
  if (progressLine) {
    const headline = progressHeadline(ticket);
    const text =
      headline ||
      (ticket.status === 'draft' ? '等待提交需求' : '');
    progressLine.textContent = text;
    progressLine.classList.toggle('hidden', !text);
  }
  renderTicketMarkdown(
    document.getElementById('ticket-description'),
    ticket.description,
    '无'
  );
  renderTicketMarkdown(
    document.getElementById('ticket-acceptance'),
    ticket.acceptance,
    '无'
  );
  renderTicketMarkdown(
    document.getElementById('ticket-result'),
    ticket.result,
    '尚未完成'
  );
  const architectMeta = document.getElementById('ticket-architect-meta');
  if (architectMeta) {
    architectMeta.textContent = ticket.architect?.sessionId
      ? `${ticket.architect.title || '架构师'} · ${ticket.architect.agentId || ''}`
      : ticket.status === 'draft'
        ? '需求确认后由项目经理提交，系统会为这张工单创建专属架构师会话。'
        : '未创建架构师会话';
  }
  panelDirty.tasks = true;
  panelDirty.reports = true;
  panelDirty.flow = true;
  if (activeTab === 'tasks') {
    renderTaskOverview(ticket);
    panelDirty.tasks = false;
  } else if (activeTab === 'reports') {
    renderReports(ticket, 'ticket-reports');
    panelDirty.reports = false;
  } else if (activeTab === 'flow') {
    renderFlow(ticket);
    panelDirty.flow = false;
  }
  const retry = document.getElementById('ticket-retry');
  if (retry) {
    retry.classList.toggle(
      'hidden',
      !['blocked', 'review'].includes(ticket.status)
    );
  }
  if (activeTab === 'thinking') void loadThinkingPanel(ticket);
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
  postDetailTabState();
  if (tab !== 'thinking') {
    const thinking = document.getElementById('ticket-thinking');
    if (thinking?.dataset.rendering === '1') {
      thinkingRenderToken += 1;
      thinking.dataset.rendering = '0';
      thinking.dataset.signature = '';
    }
  }
  if (!currentTicket) return;
  if (tab === 'thinking') {
    void loadThinkingPanel(currentTicket);
  } else if (tab === 'tasks' && panelDirty.tasks) {
    renderTaskOverview(currentTicket);
    panelDirty.tasks = false;
  } else if (tab === 'reports' && panelDirty.reports) {
    renderReports(currentTicket, 'ticket-reports');
    panelDirty.reports = false;
  } else if (tab === 'flow' && panelDirty.flow) {
    renderFlow(currentTicket);
    panelDirty.flow = false;
  }
  window.YahMountainNav?.refresh?.();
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

function foldPreview(value) {
  const line = String(value || '')
    .split(/\r?\n/)
    .map((item) => item.trim())
    .find(Boolean);
  if (!line) return '';
  const cleaned = line.replace(/^#+\s*/, '').trim();
  return cleaned.length > 96 ? `${cleaned.slice(0, 96)}…` : cleaned;
}

function bestUsageMetrics(usage) {
  const rounds = usage?.rounds;
  if (rounds && typeof rounds === 'object') {
    let best = null;
    for (const [key, round] of Object.entries(rounds)) {
      if (!round || typeof round !== 'object') continue;
      const total =
        (Number(round.hit) || 0) +
        (Number(round.miss) || 0) +
        (Number(round.output) || 0);
      if (!best || total > best.total) {
        best = { round: Number(key) || 0, metrics: round, total };
      }
    }
    if (best) return best;
  }
  if (!usage || typeof usage !== 'object') return null;
  return {
    round: null,
    metrics: usage,
    total:
      (Number(usage.hit) || 0) +
      (Number(usage.miss) || 0) +
      (Number(usage.output) || 0),
  };
}

function usageStats(metrics, options = {}) {
  if (!metrics || !window.YahUsage) return null;
  return window.YahUsage.create(metrics, {
    className: 'block-stats-inline',
    ...options,
  });
}

function stepUsage(msg, step, options = {}) {
  if (!step || step.round === undefined) return null;
  const metrics = msg?.usage?.rounds?.[step.round] || null;
  if (!metrics) return null;
  return usageStats(metrics, { round: step.round, ...options });
}

function foldedTextBlock(label, body, className, bodyClass, entry = null) {
  const content = String(body || '');
  const details = document.createElement('details');
  details.className = className;
  const summary = document.createElement('summary');
  const toggle = el('span', 'convo-fold-toggle', '展开');
  summary.append(
    el('span', 'convo-role', label),
    el('span', 'convo-fold-preview', foldPreview(content)),
    el('span', 'convo-fold-meta', `${content.trim().length} 字`),
    toggle
  );
  const stats = entry ? usageStats(entry.metrics, { round: entry.round }) : null;
  if (stats) summary.append(stats);
  details.append(summary);
  details.append(el('div', bodyClass, content));
  details.addEventListener('toggle', () => {
    toggle.textContent = details.open ? '收起' : '展开';
  });
  return details;
}

function foldRow({
  className = '',
  label,
  name = '',
  meta = '',
  preview = '',
  body = '',
  bodyClass = 'convo-fold-body',
  bodyTag = 'div',
  stats = null,
}) {
  const details = document.createElement('details');
  details.className = `convo-row convo-fold${className ? ` ${className}` : ''}`;
  const summary = document.createElement('summary');
  summary.className = 'convo-row-head';
  summary.append(el('span', 'convo-step-label', label));
  if (name) summary.append(el('span', 'convo-tool-name', name));
  if (meta) summary.append(el('span', 'convo-step-meta', meta));
  if (preview) summary.append(el('span', 'convo-fold-preview', preview));
  const toggle = el('span', 'convo-fold-toggle', '展开');
  summary.append(toggle);
  if (stats) summary.append(stats);
  const bodyNode =
    bodyTag === 'pre'
      ? el('pre', bodyClass, body)
      : el('div', bodyClass, body);
  details.append(summary, bodyNode);
  details.addEventListener('toggle', () => {
    toggle.textContent = details.open ? '收起' : '展开';
  });
  return details;
}

function stepBlock(step, msg) {
  if (!step || step.placeholder === true) return null;
  if (step.kind === 'thinking') {
    const body = String(step.text || '').trim();
    if (!body) return null;
    return foldRow({
      className: 'convo-thinking',
      label: '思考',
      meta: `${body.length} 字`,
      preview: foldPreview(body),
      body,
      bodyClass: 'convo-pre convo-fold-body',
      bodyTag: 'pre',
      stats: stepUsage(msg, step),
    });
  }
  if (step.kind === 'text') {
    const body = String(step.text || '').trim();
    if (!body) return null;
    return foldRow({
      label: '过程',
      meta: `${body.length} 字`,
      preview: foldPreview(body),
      body,
      bodyClass: 'convo-text convo-fold-body',
      stats: stepUsage(msg, step),
    });
  }
  if (step.kind === 'call') {
    const args = prettyArgs(step.arguments);
    return foldRow({
      className: 'convo-tool',
      label: '工具调用',
      name: step.name || '',
      meta: '参数',
      body: args,
      bodyClass: 'convo-pre convo-args convo-fold-body',
      bodyTag: 'pre',
      stats: stepUsage(msg, step, { tool: true }),
    });
  }
  if (step.kind === 'result') {
    const output = String(step.output || '');
    return foldRow({
      className: step.ok === false ? 'convo-result error' : 'convo-result',
      label: '工具结果',
      name: step.name || '',
      meta: step.ok === false ? '失败' : '完成',
      body: output,
      bodyClass: 'convo-pre convo-fold-body',
      bodyTag: 'pre',
      stats: stepUsage(msg, step, {
        tool: true,
        durationMs: step.metrics?.durationMs,
      }),
    });
  }
  if (step.kind === 'status') {
    return el(
      'div',
      step.ok === false ? 'convo-status error' : 'convo-status',
      step.label || ''
    );
  }
  if (step.kind === 'goal' || step.kind === 'compact') {
    const body = String(step.text || '').slice(0, 4000);
    return foldRow({
      label: step.kind === 'goal' ? '目标检查' : '上下文压缩',
      preview: foldPreview(body),
      body,
      bodyClass: 'convo-text convo-fold-body',
    });
  }
  return null;
}

const systemPromptCache = new Map();

async function fetchSystemPromptInfo(sessionId) {
  const id = String(sessionId || '').trim();
  if (!id) return null;
  if (systemPromptCache.has(id)) return systemPromptCache.get(id);
  try {
    const data = await requestJson(
      `/api/sessions/${encodeURIComponent(id)}/system`
    );
    const info = {
      agent: data?.agent || null,
      tools: Array.isArray(data?.tools) ? data.tools : [],
      system: String(data?.system || ''),
    };
    systemPromptCache.set(id, info);
    return info;
  } catch (error) {
    const info = { error: error.message || String(error) };
    systemPromptCache.set(id, info);
    return info;
  }
}

function renderThinkingContext(phase, info) {
  const section = el('section', 'ticket-thinking-context');
  const head = el('div', 'ticket-thinking-context-head');
  head.append(el('span', 'ticket-thinking-context-title', phase));
  const agentName = info?.agent?.name || info?.agent?.id || 'Agent';
  head.append(
    el(
      'span',
      'ticket-thinking-context-meta',
      info?.error
        ? `系统提示词加载失败：${info.error}`
        : `${agentName} · ${(info?.tools || []).length} 个工具 · ${
            String(info?.system || '').length
          } 字`
    )
  );
  section.append(head);
  if (info && !info.error) {
    const details = document.createElement('details');
    details.className = 'ticket-thinking-system';
    const summary = document.createElement('summary');
    const toggle = el('span', 'ticket-thinking-system-toggle', '展开');
    summary.append(
      el('span', 'ticket-thinking-system-label', '系统提示词'),
      toggle
    );
    details.append(summary);
    const tools = el('div', 'convo-tools');
    for (const tool of info.tools || []) {
      tools.append(el('span', 'convo-tool-chip', tool));
    }
    details.append(
      tools,
      el('pre', 'ticket-thinking-system-text', info.system || '')
    );
    details.addEventListener('toggle', () => {
      toggle.textContent = details.open ? '收起' : '展开';
    });
    section.append(details);
  }
  return section;
}

function renderThinkingMessage(host, message, index) {
  const role = String(message?.role || 'User');
  if (role === 'User') {
    host.append(
      foldedTextBlock(
        '用户',
        message.text || '',
        'convo-msg user convo-fold',
        'convo-user-text convo-fold-body'
      )
    );
    return;
  }
  if (role === 'Compact') {
    host.append(
      foldedTextBlock(
        '上下文压缩',
        message.text || '',
        'convo-msg system convo-fold',
        'convo-text convo-fold-body'
      )
    );
    return;
  }
  const card = el('article', 'convo-msg agent');
  const head = el('div', 'convo-head');
  head.append(
    el('span', 'convo-role', 'Agent'),
    el('span', 'convo-index', `#${index + 1}`)
  );
  card.append(head);
  const steps = Array.isArray(message.steps) ? message.steps : [];
  const finalText = String(message.text || '').trim();
  for (const step of steps) {
    if (step.kind === 'text') {
      const body = String(step.text || '').trim();
      if (!body || body === finalText) continue;
    }
    const block = stepBlock(step, message);
    if (block) card.append(block);
  }
  if (finalText) {
    card.append(
      foldedTextBlock(
        '最终输出',
        finalText,
        'convo-row convo-output convo-fold',
        'convo-text convo-fold-body',
        bestUsageMetrics(message.usage)
      )
    );
  }
  if (steps.length === 0 && !finalText) {
    card.append(el('div', 'convo-status', '等待输出…'));
  }
  host.append(card);
}

async function loadThinkingPanel(ticket) {
  const host = document.getElementById('ticket-thinking');
  if (!host) return;
  if (!pageActive || document.hidden) return;
  if (!ticket) return;
  const draft = ticket.status === 'draft';
  const sessionId = draft
    ? String(ticket.managerId || '').trim()
    : String(ticket.architect?.sessionId || '').trim();
  if (!sessionId) {
    clear(host);
    host.append(
      el('div', 'tickets-empty', '这张工单还没有可查看的思考。')
    );
    return;
  }
  if (
    draft &&
    (ticket.draftStartSeq === null || ticket.draftStartSeq === undefined)
  ) {
    clear(host);
    host.append(
      el(
        'div',
        'tickets-empty',
        '这里会显示这张工单的思考。请从首页底部输入新的需求。'
      )
    );
    return;
  }

  try {
    const requests = [
      requestJson(`/api/sessions/${encodeURIComponent(sessionId)}`),
      fetchSystemPromptInfo(ticket.managerId),
    ];
    if (!draft) {
      requests.push(fetchSystemPromptInfo(sessionId));
    }
    const [sessionData, managerInfo, architectInfo] = await Promise.all(
      requests
    );
    const session = sessionData?.session || null;
    if (!session) {
      clear(host);
      host.append(el('div', 'tickets-empty', '会话不存在。'));
      return;
    }
    const sliceFrom = draft ? Number(ticket.draftStartSeq) || 0 : 0;
    const messages = Array.isArray(session.msgs)
      ? session.msgs.slice(sliceFrom)
      : [];
    let transition = -1;
    if (!draft) {
      transition = messages.findIndex(
        (message) =>
          message.role === 'User' &&
          String(message.text || '').startsWith(
            `你是工单 ${ticket.key} 的专属架构师`
          )
      );
      if (transition < 0) transition = 0;
    }

    const size = messages.reduce(
      (sum, message) =>
        sum +
        String(message.text || '').length +
        (Array.isArray(message.steps)
          ? message.steps.reduce(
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
    const signature = JSON.stringify([
      sessionId,
      messages.length,
      size,
      managerInfo?.system?.length || 0,
      architectInfo?.system?.length || 0,
      transition,
    ]);
    if (host.dataset.signature === signature) return;
    const previousScrollTop = host.scrollTop;
    const atBottom =
      host.scrollHeight - host.scrollTop - host.clientHeight < 48;
    host.dataset.rendering = '1';
    const token = ++thinkingRenderToken;
    // Build the next transcript off-screen and swap it in at the end. Clearing
    // the live host first makes the whole panel blink while a long thinking
    // log is re-rendered (for example during the manager -> architect handoff).
    const next = document.createDocumentFragment();

    next.append(renderThinkingContext('项目经理', managerInfo));
    if (messages.length === 0) {
      next.append(
        el(
          'div',
          'tickets-empty',
          '还没有思考。从首页发起需求后，项目经理和架构师的完整思考会显示在这里。'
        )
      );
      host.replaceChildren(next);
      host.dataset.signature = signature;
      host.dataset.rendering = '0';
      return;
    }

    const managerMessages = draft
      ? messages
      : transition > 0
        ? messages.slice(0, transition)
        : [];
    const architectMessages = draft ? [] : messages.slice(transition);
    const queue = [];
    managerMessages.forEach((message, index) =>
      queue.push({ kind: 'message', message, index })
    );
    if (!draft) {
      queue.push({ kind: 'context' });
      architectMessages.forEach((message, index) =>
        queue.push({ kind: 'message', message, index: transition + index })
      );
    }

    let cursor = 0;
    const flush = () => {
      if (token !== thinkingRenderToken) return;
      const end = Math.min(cursor + 4, queue.length);
      for (; cursor < end; cursor += 1) {
        const item = queue[cursor];
        if (item.kind === 'context') {
          next.append(renderThinkingContext('架构师', architectInfo));
        } else {
          renderThinkingMessage(next, item.message, item.index);
        }
      }
      if (cursor < queue.length) {
        requestAnimationFrame(flush);
        return;
      }
      host.replaceChildren(next);
      host.dataset.signature = signature;
      host.dataset.rendering = '0';
      host.scrollTop = atBottom ? host.scrollHeight : previousScrollTop;
    };
    requestAnimationFrame(flush);
  } catch (error) {
    host.dataset.signature = '';
    clear(host);
    host.append(
      el('div', 'tickets-empty', `思考加载失败：${error.message}`)
    );
  }
}

async function loadTicket() {
  if (!pageActive || document.hidden) return;
  try {
    const data = await requestJson(
      `/api/tickets/detail/${encodeURIComponent(ticketId)}?summary=1`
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
  const list = document.getElementById('tickets-list');
  list?.addEventListener(
    'scroll',
    () => {
      if (archivedLoading) return;
      if (Date.now() - archivedLoadedAt < 700) return;
      const remaining = list.scrollHeight - list.scrollTop - list.clientHeight;
      if (remaining > 120) return;
      void loadMoreArchivedTickets();
    },
    { passive: true }
  );
  void loadTickets();
  setInterval(() => void loadTickets(), 2000);
}

function leaveTicketDetail() {
  try {
    if (
      window.parent &&
      window.parent !== window &&
      typeof window.parent.yahCloseTicket === 'function'
    ) {
      window.parent.yahCloseTicket();
      return;
    }
  } catch {
    /* ignore cross-window access */
  }
  if (embedded) {
    const url = new URL('/tickets.html', location.href);
    url.searchParams.set('embed', '1');
    if (managerId) url.searchParams.set('managerId', managerId);
    location.href = url.toString();
    return;
  }
  if (history.length > 1) history.back();
  else window.close();
}

async function deleteCurrentTicket() {
  const button = document.getElementById('ticket-delete');
  const ticket = currentTicket;
  if (!ticket || !button) return;
  const confirmed = window.confirm(
    `删除工单 ${ticket.key}「${ticket.title}」？相关架构师 / 任务对话和报告都会一起删除。`
  );
  if (!confirmed) return;
  const label = button.textContent;
  button.disabled = true;
  button.textContent = '删除中…';
  try {
    await requestJson(`/api/tickets/${encodeURIComponent(ticket.id)}`, {
      method: 'DELETE',
    });
    leaveTicketDetail();
  } catch (error) {
    button.disabled = false;
    button.textContent = label;
    window.alert(error.message);
  }
}

function setupTicketNavs() {
  const attach = window.YahMountainNav?.attach;
  if (!attach) return;
  const thinking = document.getElementById('ticket-thinking');
  const thinkingHost = document.getElementById('ticket-panel-thinking');
  if (thinking && thinkingHost) {
    attach({
      scroll: thinking,
      host: thinkingHost,
      targets: () => thinking.querySelectorAll('.convo-msg'),
      label: '思考',
    });
  }
  const reports = document.getElementById('ticket-panel-reports');
  const shell = document.querySelector('.ticket-shell');
  if (reports && shell) {
    attach({
      scroll: reports,
      host: shell,
      mutationRoot: document.getElementById('ticket-reports'),
      targets: () => reports.querySelectorAll('.ticket-report'),
      label: '报告',
    });
  }
}

function initTicket() {
  bindTitlebar();
  setupTicketNavs();
  document.getElementById('ticket-retry')?.addEventListener('click', retryTicket);
  document
    .getElementById('ticket-back')
    ?.addEventListener('click', leaveTicketDetail);
  document
    .getElementById('ticket-delete')
    ?.addEventListener('click', () => void deleteCurrentTicket());
  for (const button of document.querySelectorAll('.ticket-tab')) {
    button.addEventListener('click', () => setTab(button.dataset.tab));
  }
  if (!ticketId) {
    const title = document.getElementById('ticket-title');
    if (title) title.textContent = '缺少 ticketId';
    return;
  }
  setTab(activeTab);
  void loadTicket();
  setInterval(() => void loadTicket(), 2000);
  setInterval(() => {
    if (!currentTicket) return;
    if (activeTab === 'thinking') {
      void loadThinkingPanel(currentTicket);
    }
  }, 2500);
}

if (document.body.classList.contains('tickets-window')) initManager();
else initTicket();
