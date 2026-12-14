'use strict';

const params = new URLSearchParams(location.search);
const managerId = String(params.get('managerId') || '').trim();
const initialTaskId = String(params.get('taskId') || '').trim();
const embedded = params.get('embed') === '1';
if (embedded) document.body.classList.add('embed-ticket-window');
const DETAIL_TABS = new Set(['overview', 'conversation']);
let pageActive = !embedded;

function postDetailTabState() {
  if (!embedded) return;
  try {
    window.parent?.postMessage(
      { type: 'yah:detail-tab-active', tab: activeTaskTab },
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
    if (!DETAIL_TABS.has(tab) || tab === activeTaskTab) return;
    setTaskTab(tab);
    return;
  }
  if (event.data?.type !== 'yah:frame-visibility') return;
  const active = event.data.active === true;
  if (active === pageActive) return;
  pageActive = active;
  if (!active) return;
  postDetailTabState();
  void loadTasks();
  if (selectedTaskId && activeTaskTab === 'conversation') {
    const task = tasks.find((item) => item.id === selectedTaskId);
    const convo = document.getElementById('task-convo');
    if (task?.sessionId && convo) {
      void mountConversation(convo, task.sessionId);
    }
  }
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

function text(value, fallback = '—') {
  const raw = String(value ?? '').trim();
  return raw || fallback;
}

function dateText(value) {
  const stamp = Number(value);
  if (!Number.isFinite(stamp) || stamp <= 0) return '';
  return new Date(stamp).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function statusLabel(status) {
  const labels = {
    created: '待开始',
    running: '运行中',
    review: '待验收',
    blocked: '阻塞',
    done: '已完成',
    error: '出错',
  };
  return labels[status] || status || '未知';
}

function statusTone(status) {
  if (status === 'done') return 'done';
  if (status === 'blocked' || status === 'error') return 'error';
  if (status === 'review') return 'review';
  if (status === 'running') return 'active';
  return 'idle';
}

function prettyArgs(value) {
  const raw = String(value ?? '');
  if (!raw.trim()) return '';
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

function bindTitlebar() {
  document
    .getElementById('titlebar-min')
    ?.addEventListener('click', () => window.yah?.minimize?.());
  document
    .getElementById('titlebar-max')
    ?.addEventListener('click', () => window.yah?.maximize?.());
  document
    .getElementById('titlebar-close')
    ?.addEventListener('click', () => window.yah?.close?.());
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

function appendTranscriptMessage(host, msg, index) {
  const role = String(msg.role || 'User');
  if (role === 'User') {
    host.append(
      foldedTextBlock(
        '用户',
        msg.text || '',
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
        msg.text || '',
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
  const steps = Array.isArray(msg.steps) ? msg.steps : [];
  const finalText = String(msg.text || '').trim();
  for (const step of steps) {
    if (step.kind === 'text') {
      const body = String(step.text || '').trim();
      if (!body || body === finalText) continue;
    }
    const block = stepBlock(step, msg);
    if (block) card.append(block);
  }
  if (finalText) {
    card.append(
      foldedTextBlock(
        '最终输出',
        finalText,
        'convo-row convo-output convo-fold',
        'convo-text convo-fold-body',
        bestUsageMetrics(msg.usage)
      )
    );
  }
  if (steps.length === 0 && !finalText) {
    card.append(el('div', 'convo-status', '等待输出…'));
  }
  host.append(card);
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
  const previousScrollTop = host.scrollTop;
  const atBottom =
    host.scrollHeight - host.scrollTop - host.clientHeight < 48;
  host.dataset.signature = signature;
  host.dataset.rendering = '1';
  const token = ++transcriptRenderToken;
  clear(host);
  if (messages.length === 0) {
    host.append(
      el(
        'div',
        'tickets-empty',
        '这个任务还没有对话。架构师启动任务后，完整的系统提示词、思考和工具调用会显示在这里。'
      )
    );
    host.dataset.rendering = '0';
    return;
  }
  let cursor = 0;
  const flush = () => {
    if (token !== transcriptRenderToken) return;
    const end = Math.min(cursor + 4, messages.length);
    for (; cursor < end; cursor += 1) {
      appendTranscriptMessage(host, messages[cursor], cursor);
    }
    if (cursor < messages.length) {
      requestAnimationFrame(flush);
      return;
    }
    host.dataset.rendering = '0';
    host.scrollTop = atBottom ? host.scrollHeight : previousScrollTop;
  };
  requestAnimationFrame(flush);
}

async function renderSystemPrompt(host, sessionId) {
  if (!host || !sessionId) return;
  if (host.dataset.key === sessionId && host.dataset.ready === '1') return;
  host.dataset.key = sessionId;
  host.dataset.ready = '0';
  clear(host);
  host.append(el('div', 'tickets-empty', '正在读取系统提示词…'));
  try {
    const data = await requestJson(
      `/api/sessions/${encodeURIComponent(sessionId)}/system`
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
    details.append(tools, el('pre', 'convo-pre convo-system-text', data.system || ''));
    host.append(details);
    host.dataset.ready = '1';
  } catch (error) {
    clear(host);
    host.append(el('div', 'tickets-empty', `系统提示词加载失败：${error.message}`));
  }
}

let tasks = [];
let selectedTaskId = initialTaskId;
let selectedTaskDetail = null;
let taskDetailRequest = 0;
let taskDetailLoadingFor = '';
let taskQuery = '';
let listSignature = '';
let viewSignature = '';
let activeTaskTab = 'overview';
let overviewDirty = true;
let conversationDirty = true;
let transcriptRenderToken = 0;

function filteredTasks() {
  const query = taskQuery.trim().toLowerCase();
  if (!query) return tasks;
  return tasks.filter((task) =>
    [
      task.title,
      task.promptPreview,
      task.ticketKey,
      task.ticketTitle,
      task.agentName,
      task.agentId,
      task.model,
      statusLabel(task.status),
      task.status,
    ]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(query))
  );
}

function showListView() {
  document.getElementById('tasks-list-view')?.classList.remove('hidden');
  document.getElementById('task-detail-view')?.classList.add('hidden');
  document.title = 'YAH - 任务';
}

function showDetailView() {
  document.getElementById('tasks-list-view')?.classList.add('hidden');
  document.getElementById('task-detail-view')?.classList.remove('hidden');
}

function updateTaskUrl(taskId) {
  const url = new URL(location.href);
  if (taskId) url.searchParams.set('taskId', taskId);
  else url.searchParams.delete('taskId');
  history.replaceState(null, '', url.toString());
}

function openTaskDetail(taskId) {
  const id = String(taskId || '').trim();
  const task = tasks.find((item) => item.id === id);
  if (!task) return;
  selectedTaskId = id;
  selectedTaskDetail = null;
  taskDetailRequest += 1;
  taskDetailLoadingFor = '';
  viewSignature = '';
  updateTaskUrl(id);
  showDetailView();
  setTaskTab('overview');
  renderTaskList();
  renderSelectedTask();
}

function leaveTaskDetail() {
  try {
    if (
      window.parent &&
      window.parent !== window &&
      typeof window.parent.yahCloseTask === 'function'
    ) {
      window.parent.yahCloseTask();
      return;
    }
  } catch {
    /* ignore cross-window access */
  }
  selectedTaskId = '';
  selectedTaskDetail = null;
  taskDetailRequest += 1;
  taskDetailLoadingFor = '';
  viewSignature = '';
  updateTaskUrl('');
  showListView();
  renderTaskList();
  document.getElementById('tasks-search')?.focus();
}

function renderTaskDivider(label) {
  const divider = el('div', 'tickets-archive-divider tasks-done-divider');
  divider.append(el('span', 'tickets-archive-divider-label', label));
  return divider;
}

function renderTaskRow(task) {
  const row = el('button', 'ticket-row');
  row.type = 'button';
  const main = el('div', 'ticket-row-main');
  main.append(el('div', 'ticket-row-title', task.title || '任务'));

  const execution = String(task.promptPreview || task.prompt || '').trim();
  if (execution) {
    main.append(el('div', 'ticket-row-task', execution));
  }

  const foot = el('div', 'ticket-row-foot');
  foot.append(
    el(
      'span',
      `ticket-status tone-${statusTone(task.status)}`,
      statusLabel(task.status)
    )
  );
  foot.append(
    el('span', 'ticket-row-sub', `工单：${task.ticketTitle || '未关联工单'}`)
  );
  foot.append(
    el('span', 'ticket-row-sub', `模型：${task.model || '—'}`)
  );
  const published = dateText(task.createdAt || task.updatedAt);
  if (published) {
    foot.append(el('span', 'ticket-row-time', `发布 ${published}`));
  }
  main.append(foot);

  row.append(main);
  row.addEventListener('click', () => {
    try {
      if (
        window.parent &&
        window.parent !== window &&
        typeof window.parent.yahOpenTask === 'function'
      ) {
        window.parent.yahOpenTask(task.id);
        return;
      }
    } catch {
      /* ignore cross-window access */
    }
    openTaskDetail(task.id);
  });
  return row;
}

function renderTaskList() {
  const host = document.getElementById('tasks-list');
  const empty = document.getElementById('tasks-empty');
  if (!host) return;
  clear(host);
  const items = filteredTasks();
  if (tasks.length === 0) {
    empty?.classList.add('hidden');
    host.append(el('div', 'tickets-empty', '还没有任务'));
    return;
  }
  if (items.length === 0) {
    empty?.classList.remove('hidden');
    return;
  }
  empty?.classList.add('hidden');

  const active = items.filter((task) => task.status !== 'done');
  const completed = items.filter((task) => task.status === 'done');
  for (const task of active) host.append(renderTaskRow(task));
  if (completed.length > 0) {
    host.append(renderTaskDivider('已完成'));
  }
  for (const task of completed) host.append(renderTaskRow(task));
}

function markdownInto(host, value) {
  if (!host) return;
  clear(host);
  if (typeof window.YahMarkdown?.render === 'function') {
    window.YahMarkdown.render(host, String(value || '—'));
  } else {
    host.textContent = text(value);
  }
}

function taskReportCategoryLabel(report) {
  const category = String(report?.category || '').toLowerCase();
  if (category === 'progress') return '进度';
  if (category === 'report') return '报告';
  return '流程';
}

function taskReportExcerpt(report) {
  const provided = String(report?.excerpt || '').trim();
  if (provided) return provided;
  const plain =
    typeof window.YahMarkdown?.plain === 'function'
      ? window.YahMarkdown.plain(report?.summary || '')
      : String(report?.summary || '');
  const line = plain.replace(/\s+/g, ' ').trim();
  return line.length > 160 ? `${line.slice(0, 160)}…` : line;
}

function taskReportReadLabel(report) {
  return report?.readAt ? '已阅读' : '未阅读';
}

function taskReportReadClass(report) {
  return report?.readAt ? 'is-read' : 'is-unread';
}

function markTaskReportRead(report, node) {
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

function renderTaskReports(task) {
  const host = document.getElementById('task-reports');
  if (!host) return;
  clear(host);
  const reports = Array.isArray(task?.reports) ? task.reports : [];
  if (reports.length === 0) {
    host.append(el('div', 'tickets-empty', '还没有任务报告。'));
    return;
  }
  const details = document.createElement('details');
  details.className = 'task-report-fold';
  const summary = document.createElement('summary');
  const toggle = el('span', 'task-report-fold-toggle', '展开');
  const latest = reports[reports.length - 1] || null;
  summary.append(
    el('span', 'task-report-fold-title', '任务报告'),
    el('span', 'task-report-fold-count', `${reports.length} 份`),
    el(
      'span',
      'task-report-fold-latest',
      latest ? `最新：${latest.title || '进展报告'}` : ''
    ),
    toggle
  );
  details.append(summary);
  const list = el('div', 'task-report-fold-list');
  for (const report of reports) {
    const item = el('div', 'ticket-report-item');
    const card = el('button', 'ticket-report task-report');
    card.type = 'button';
    const excerpt = taskReportExcerpt(report);
    card.append(el('div', 'ticket-report-title', report.title || '进展报告'));
    if (excerpt) {
      card.append(el('div', 'ticket-report-summary', excerpt));
    }
    const category = String(report.category || '').toLowerCase();
    const tone =
      category === 'progress' || category === 'report' ? category : 'process';
    const foot = el('div', 'ticket-report-foot');
    const footLeft = el('span', 'ticket-report-foot-left');
    const read = el(
      'span',
      `ticket-report-read ${taskReportReadClass(report)}`,
      taskReportReadLabel(report)
    );
    footLeft.append(
      el(
        'span',
        `ticket-report-category tone-${tone}`,
        taskReportCategoryLabel(report)
      ),
      read
    );
    foot.append(
      footLeft,
      el('span', 'ticket-report-time', dateText(report.at))
    );
    card.append(foot);
    const inline = el('div', 'ticket-report-inline hidden');
    let inlineLoaded = false;
    const loadInline = async () => {
      if (inlineLoaded) return;
      inline.replaceChildren(
        el('div', 'ticket-report-loading', '正在加载报告…')
      );
      try {
        let detail = report;
        if (!String(detail.summary || '').trim() && report.id) {
          const data = await requestJson(
            `/api/reports/${encodeURIComponent(report.id)}`
          );
          if (data?.report) detail = data.report;
        }
        const body = el('div', 'ticket-report-inline-body md-body');
        const source = [
          String(detail.summary || detail.content || ''),
          detail.note ? `\n\n---\n\n${String(detail.note)}` : '',
        ]
          .join('')
          .trim();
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
      }
    };
    card.addEventListener('click', () => {
      markTaskReportRead(report, read);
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
    item.append(card, inline);
    list.append(item);
  }
  details.append(list);
  details.addEventListener('toggle', () => {
    toggle.textContent = details.open ? '收起' : '展开';
  });
  host.append(details);
}

function renderTaskOverviewPanel(task) {
  const panel = document.getElementById('task-panel-overview');
  const previousScrollTop = panel?.scrollTop || 0;
  const wasAtBottom =
    panel &&
    panel.scrollHeight - panel.scrollTop - panel.clientHeight < 48;
  markdownInto(document.getElementById('task-prompt'), task.prompt);
  markdownInto(document.getElementById('task-acceptance'), task.acceptance);
  markdownInto(document.getElementById('task-result'), task.result);
  renderTaskReports(task);
  const runsHost = document.getElementById('task-runs');
  if (runsHost) {
    clear(runsHost);
    if (!task.runs) {
      runsHost.append(el('div', 'tickets-empty', '还没有运行记录。'));
    } else {
      runsHost.append(
        el(
          'div',
          'ticket-copy',
          `${Number(task.runs) || 0} 轮对话 · 当前 ${
            task.agentName || task.agentId || '—'
          }`
        )
      );
    }
  }
  if (panel) {
    panel.scrollTop = wasAtBottom ? panel.scrollHeight : previousScrollTop;
  }
}

function renderTaskConversation(task) {
  const systemHost = document.getElementById('task-system');
  const convo = document.getElementById('task-convo');
  if (conversationDirty) {
    conversationDirty = false;
    if (systemHost) {
      systemHost.dataset.key = '';
      systemHost.dataset.ready = '0';
    }
    if (convo) convo.dataset.signature = '';
  }
  if (task.sessionId) {
    if (systemHost) void renderSystemPrompt(systemHost, task.sessionId);
    if (convo) void mountConversation(convo, task.sessionId);
    return;
  }
  if (systemHost) clear(systemHost);
  if (convo) {
    clear(convo);
    convo.append(
      el('div', 'tickets-empty', '这个任务还没有绑定执行会话。')
    );
  }
}

function renderTaskHeader(task) {
  document.title = `YAH - ${task.title}`;
  const ticket = document.getElementById('task-ticket');
  if (ticket) {
    ticket.textContent = [task.ticketKey, task.ticketTitle]
      .filter(Boolean)
      .join(' · ');
  }
  const title = document.getElementById('task-title');
  if (title) title.textContent = task.title || '任务';
  const status = document.getElementById('task-status');
  if (status) {
    status.textContent = statusLabel(task.status);
    status.className = `ticket-status tone-${statusTone(task.status)}`;
  }
  const meta = document.getElementById('task-meta');
  if (!meta) return;
  clear(meta);
  const entries = [
    ['Agent', task.agentName || task.agentId || '—'],
    ['模型', task.model || '—'],
    ['推理', task.reasoningEffort || '—'],
    ['轮次', String(Number(task.runs) || 0)],
    ['创建', dateText(task.createdAt)],
    ['更新', dateText(task.updatedAt)],
  ];
  if (Array.isArray(task.branches) && task.branches.length > 0) {
    const branches = task.branches
      .map((branch) => branch?.branch || '')
      .filter(Boolean)
      .join(' · ');
    if (branches) entries.push(['分支', branches]);
  }
  for (const [label, value] of entries) {
    const chip = el('span', 'ticket-chip');
    chip.append(el('span', 'ticket-chip-label', label));
    chip.append(el('span', 'ticket-chip-value', value));
    meta.append(chip);
  }
}

async function loadTaskDetail(taskId) {
  const id = String(taskId || '').trim();
  if (!id || taskDetailLoadingFor === id) return;
  taskDetailLoadingFor = id;
  const token = ++taskDetailRequest;
  try {
    const data = await requestJson(
      `/api/tasks/${encodeURIComponent(id)}`
    );
    if (token !== taskDetailRequest || selectedTaskId !== id) return;
    if (data?.task) {
      selectedTaskDetail = data.task;
      renderSelectedTask();
    }
  } catch (error) {
    console.error('load task detail failed', error);
  } finally {
    if (taskDetailLoadingFor === id) taskDetailLoadingFor = '';
  }
}

function renderSelectedTask() {
  const summary = tasks.find((item) => item.id === selectedTaskId) || null;
  if (!summary) {
    selectedTaskId = '';
    selectedTaskDetail = null;
    viewSignature = '';
    updateTaskUrl('');
    showListView();
    renderTaskList();
    return;
  }
  showDetailView();
  renderTaskHeader(summary);
  const detail =
    selectedTaskDetail?.id === summary.id ? selectedTaskDetail : null;
  if (!detail) {
    if (activeTaskTab === 'conversation') {
      renderTaskConversation(summary);
    } else {
      const prompt = document.getElementById('task-prompt');
      if (prompt) prompt.textContent = '正在加载任务详情…';
    }
    void loadTaskDetail(summary.id);
    return;
  }
  const signature = JSON.stringify([
    detail.id,
    detail.sessionId,
    detail.status,
    detail.updatedAt,
    detail.prompt,
    detail.acceptance,
    detail.result,
    detail.runs,
    detail.agentId,
    detail.agentName,
    detail.branches,
    detail.directories,
    Array.isArray(detail.reports) ? detail.reports.length : 0,
  ]);
  if (signature === viewSignature) return;
  viewSignature = signature;
  renderTaskHeader(detail);
  overviewDirty = true;
  conversationDirty = true;
  if (activeTaskTab === 'overview') {
    renderTaskOverviewPanel(detail);
    overviewDirty = false;
  } else if (activeTaskTab === 'conversation') {
    renderTaskConversation(detail);
  }
}

function setTaskTab(tab) {
  const next = tab === 'conversation' ? 'conversation' : 'overview';
  activeTaskTab = next;
  for (const button of document.querySelectorAll('#task-tabs .ticket-tab')) {
    button.classList.toggle('active', button.dataset.tab === next);
  }
  for (const panel of document.querySelectorAll('.task-detail-page .ticket-panel-view')) {
    panel.classList.toggle('active', panel.id === `task-panel-${next}`);
  }
  postDetailTabState();
  if (next !== 'conversation') {
    const convo = document.getElementById('task-convo');
    if (convo?.dataset.rendering === '1') {
      transcriptRenderToken += 1;
      convo.dataset.rendering = '0';
      convo.dataset.signature = '';
    }
  }
  const task = tasks.find((item) => item.id === selectedTaskId) || null;
  const detail =
    selectedTaskDetail?.id === selectedTaskId ? selectedTaskDetail : null;
  if (next === 'overview') {
    if (detail && overviewDirty) {
      renderTaskOverviewPanel(detail);
      overviewDirty = false;
    } else if (!detail && task) {
      const prompt = document.getElementById('task-prompt');
      if (prompt) prompt.textContent = '正在加载任务详情…';
      void loadTaskDetail(task.id);
    }
  } else if (task) {
    renderTaskConversation(detail || task);
  }
  window.YahMountainNav?.refresh?.();
}

async function mountConversation(host, sessionId) {
  if (!host || !sessionId) return;
  if (!pageActive || document.hidden) return;
  try {
    const data = await requestJson(
      `/api/sessions/${encodeURIComponent(sessionId)}`
    );
    if (!pageActive || document.hidden) return;
    if (data?.session) renderTranscript(host, data.session);
  } catch (error) {
    transcriptRenderToken += 1;
    host.dataset.signature = '';
    clear(host);
    host.append(el('div', 'tickets-empty', `对话加载失败：${error.message}`));
  }
}

async function loadTasks() {
  if (!pageActive || document.hidden) return;
  try {
    const data = await requestJson(
      `/api/tasks?managerId=${encodeURIComponent(managerId)}`
    );
    tasks = Array.isArray(data?.tasks) ? data.tasks : [];
    const signature = JSON.stringify(
      tasks.map((task) => [
        task.id,
        task.status,
        task.updatedAt,
        task.createdAt,
        task.title,
        task.promptPreview,
        task.result,
        task.runs,
        task.agentName,
        task.model,
        task.ticketTitle,
      ])
    );
    if (signature !== listSignature) {
      listSignature = signature;
      renderTaskList();
    }
    if (selectedTaskId) {
      const summary = tasks.find((task) => task.id === selectedTaskId);
      if (!summary) {
        selectedTaskId = '';
        selectedTaskDetail = null;
        taskDetailRequest += 1;
        taskDetailLoadingFor = '';
        viewSignature = '';
        updateTaskUrl('');
        showListView();
        renderTaskList();
        return;
      }
      if (
        !selectedTaskDetail ||
        selectedTaskDetail.id !== summary.id ||
        selectedTaskDetail.updatedAt !== summary.updatedAt
      ) {
        void loadTaskDetail(summary.id);
      }
      renderSelectedTask();
    } else {
      showListView();
    }
  } catch (error) {
    const host = document.getElementById('tasks-list');
    if (host) {
      clear(host);
      host.append(el('div', 'tickets-empty', `任务加载失败：${error.message}`));
    }
  }
}

function setupTaskNavs() {
  const attach = window.YahMountainNav?.attach;
  if (!attach) return;
  const convo = document.getElementById('task-convo');
  const host = document.getElementById('task-panel-conversation');
  if (convo && host) {
    attach({
      scroll: convo,
      host,
      targets: () => convo.querySelectorAll('.convo-msg'),
      label: '对话',
    });
  }
}

function init() {
  bindTitlebar();
  setupTaskNavs();
  document.getElementById('tasks-search')?.addEventListener('input', (event) => {
    taskQuery = String(event.target?.value || '').trim();
    renderTaskList();
  });
  document.getElementById('task-back')?.addEventListener('click', leaveTaskDetail);
  for (const button of document.querySelectorAll('#task-tabs .ticket-tab')) {
    button.addEventListener('click', () => setTaskTab(button.dataset.tab));
  }
  if (selectedTaskId) {
    showDetailView();
    setTaskTab('overview');
  } else {
    showListView();
  }
  void loadTasks();
  setInterval(() => void loadTasks(), 3000);
  setInterval(() => {
    if (!selectedTaskId || activeTaskTab !== 'conversation') return;
    const task = tasks.find((item) => item.id === selectedTaskId);
    const convo = document.getElementById('task-convo');
    if (task?.sessionId && convo) void mountConversation(convo, task.sessionId);
  }, 2500);
}

init();
