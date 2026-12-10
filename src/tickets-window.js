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
    submitted: '已提交',
    analyzing: '分析中',
    dispatched: '已派发',
    planning: '拆分中',
    assigned: '已分配',
    in_progress: '执行中',
    review: '检查中',
    blocked: '阻塞',
    done: '已完成',
    cancelled: '已取消',
    pending: '待处理',
  };
  return labels[status] || status || '未知';
}

function statusTone(status) {
  if (status === 'done') return 'done';
  if (status === 'blocked' || status === 'cancelled') return 'error';
  if (status === 'review') return 'review';
  if (status === 'in_progress' || status === 'analyzing') return 'active';
  return 'idle';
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

function renderStats(tickets) {
  const host = document.getElementById('tickets-stats');
  if (!host) return;
  clear(host);
  const stats = [
    {
      label: '全部',
      value: tickets.length,
      tone: 'idle',
    },
    {
      label: '进行中',
      value: tickets.filter((ticket) =>
        ['submitted', 'analyzing', 'dispatched', 'planning', 'in_progress'].includes(
          ticket.status
        )
      ).length,
      tone: 'active',
    },
    {
      label: '待检查',
      value: tickets.filter((ticket) => ticket.status === 'review').length,
      tone: 'review',
    },
    {
      label: '已完成',
      value: tickets.filter((ticket) => ticket.status === 'done').length,
      tone: 'done',
    },
    {
      label: '阻塞',
      value: tickets.filter((ticket) => ticket.status === 'blocked').length,
      tone: 'error',
    },
  ];
  for (const stat of stats) {
    const card = el('div', `tickets-stat tone-${stat.tone}`);
    card.append(el('span', 'tickets-stat-value', String(stat.value)));
    card.append(el('span', 'tickets-stat-label', stat.label));
    host.append(card);
  }
}

function renderTicketRow(ticket) {
  const row = el('button', 'ticket-row');
  row.type = 'button';
  row.classList.add(`tone-${statusTone(ticket.status)}`);
  row.addEventListener('click', () => {
    if (api?.openTicketWindow) {
      void api.openTicketWindow(ticket.id, managerId);
      return;
    }
    const url = new URL('/ticket.html', location.href);
    url.searchParams.set('ticketId', ticket.id);
    if (managerId) url.searchParams.set('managerId', managerId);
    window.open(url.toString(), '_blank');
  });

  const main = el('div', 'ticket-row-main');
  const head = el('div', 'ticket-row-head');
  head.append(el('span', 'ticket-row-key', ticket.key));
  head.append(el('span', 'ticket-row-title', ticket.title));
  head.append(
    el('span', `ticket-status tone-${statusTone(ticket.status)}`, statusLabel(ticket.status))
  );
  main.append(head);

  const meta = el('div', 'ticket-row-meta');
  meta.append(
    el(
      'span',
      'ticket-row-sub',
      ticket.assignee?.title
        ? `负责人：${ticket.assignee.title} · ${ticket.assignee.roleName || ''}`
        : '尚未派发'
    )
  );
  meta.append(
    el(
      'span',
      'ticket-row-sub',
      ticket.subtaskCount
        ? `子任务 ${ticket.doneSubtasks}/${ticket.subtaskCount}`
        : '无子任务'
    )
  );
  meta.append(el('span', 'ticket-row-sub', dateText(ticket.updatedAt)));
  main.append(meta);

  const bar = el('div', 'ticket-progress ticket-progress-small');
  const fill = el('span');
  fill.style.width = `${progressValue(ticket.progress)}%`;
  bar.append(fill);
  main.append(bar);

  row.append(main);
  const percent = el('span', 'ticket-row-progress', `${progressValue(ticket.progress)}%`);
  row.append(percent);
  return row;
}

async function loadTickets() {
  const subtitle = document.getElementById('tickets-subtitle');
  const summary = document.getElementById('tickets-summary');
  const list = document.getElementById('tickets-list');
  const empty = document.getElementById('tickets-empty');
  try {
    const data = await requestJson(
      `/api/tickets?managerId=${encodeURIComponent(managerId)}`
    );
    const tickets = Array.isArray(data?.tickets) ? data.tickets : [];
    if (subtitle) {
      subtitle.textContent = managerId
        ? `项目经理 · ${managerId}`
        : '所有项目工单';
    }
    if (summary) {
      summary.textContent = `${tickets.length} 张工单`;
    }
    renderStats(tickets);
    if (list) {
      clear(list);
      for (const ticket of tickets) list.append(renderTicketRow(ticket));
    }
    empty?.classList.toggle('hidden', tickets.length > 0);
    document.title = `YAH - 工单管理器 · ${tickets.length}`;
  } catch (error) {
    if (subtitle) subtitle.textContent = `加载失败：${error.message}`;
  }
}

const FLOW_STAGES = [
  { id: 'submitted', label: '提交' },
  { id: 'scheduling', label: '调度分析' },
  { id: 'dispatched', label: '派发' },
  { id: 'planning', label: '拆分计划' },
  { id: 'executing', label: '执行' },
  { id: 'review', label: '检查' },
  { id: 'done', label: '完成' },
];

function stageIndex(status) {
  if (status === 'submitted') return 0;
  if (status === 'analyzing') return 1;
  if (status === 'dispatched') return 2;
  if (status === 'planning') return 3;
  if (status === 'in_progress') return 4;
  if (status === 'review') return 5;
  if (status === 'done') return 6;
  return -1;
}

function renderFlow(ticket) {
  const host = document.getElementById('ticket-flow');
  if (!host) return;
  clear(host);
  let current = stageIndex(ticket.status);
  const blocked = ticket.status === 'blocked';
  if (blocked) {
    const flow = Array.isArray(ticket.flow) ? ticket.flow : [];
    for (let index = flow.length - 1; index >= 0; index -= 1) {
      const stage = String(flow[index]?.stage || '');
      if (stage === 'blocked') continue;
      current = FLOW_STAGES.findIndex((item) => item.id === stage);
      if (current >= 0) break;
    }
  }
  FLOW_STAGES.forEach((stage, index) => {
    const node = el('article', 'ticket-stage');
    const reached = current >= 0 && index <= current;
    if (reached) node.classList.add('reached');
    if (index === current && !blocked) node.classList.add('current');
    if (blocked && index === Math.max(0, current)) node.classList.add('blocked');
    const dot = el('span', 'ticket-stage-dot');
    if (reached || (blocked && index === Math.max(0, current))) {
      dot.textContent = '✓';
    } else {
      dot.textContent = String(index + 1);
    }
    node.append(dot);
    node.append(el('span', 'ticket-stage-label', stage.label));
    const events = (ticket.flow || []).filter((event) => event.stage === stage.id);
    const list = el('div', 'ticket-stage-events');
    if (events.length === 0) {
      list.append(el('span', 'ticket-stage-empty', '—'));
    } else {
      for (const event of events.slice(-2)) {
        const row = el('div', 'ticket-stage-event');
        row.append(
          el(
            'span',
            'ticket-stage-actor',
            `${event.actor?.title || '系统'} · ${event.action || ''}`
          )
        );
        if (event.note) row.append(el('span', 'ticket-stage-note', event.note));
        list.append(row);
      }
    }
    node.append(list);
    if (index < FLOW_STAGES.length - 1) {
      node.append(el('span', 'ticket-stage-line'));
    }
    host.append(node);
  });
}

function renderSubtasks(ticket) {
  const host = document.getElementById('ticket-subtasks');
  const count = document.getElementById('ticket-subtask-count');
  if (!host) return;
  clear(host);
  const subtasks = Array.isArray(ticket.subtasks) ? ticket.subtasks : [];
  if (count) count.textContent = `${subtasks.length} 个子任务`;
  if (subtasks.length === 0) {
    host.append(
      el(
        'div',
        'tickets-empty',
        '还没有拆分子任务。调度器可能直接派给工程师，或架构师正在分析。'
      )
    );
    return;
  }
  subtasks.forEach((subtask, index) => {
    const card = el('article', `ticket-subtask tone-${statusTone(subtask.status)}`);
    const head = el('div', 'ticket-subtask-head');
    const title = el('div', 'ticket-subtask-title');
    title.append(el('span', 'ticket-subtask-index', String(index + 1)));
    title.append(el('span', '', subtask.title));
    head.append(title);
    head.append(
      el(
        'span',
        `ticket-status tone-${statusTone(subtask.status)}`,
        statusLabel(subtask.status)
      )
    );
    card.append(head);

    const meta = el('div', 'ticket-subtask-meta');
    meta.append(
      el(
        'span',
        'ticket-chip',
        `负责人：${subtask.assignee?.title || '未分配'}`
      )
    );
    meta.append(
      el(
        'span',
        'ticket-chip',
        `进度：${progressValue(subtask.progress || (subtask.status === 'done' ? 100 : 0))}%`
      )
    );
    card.append(meta);

    const bar = el('div', 'ticket-progress ticket-progress-small');
    const fill = el('span');
    fill.style.width = `${progressValue(
      subtask.progress || (subtask.status === 'done' ? 100 : 0)
    )}%`;
    bar.append(fill);
    card.append(bar);

    const fields = [
      ['分配原因', subtask.reason],
      ['处理计划', subtask.plan],
      ['结果', subtask.result],
    ];
    for (const [label, value] of fields) {
      if (!value) continue;
      const field = el('div', 'ticket-subtask-field');
      field.append(el('span', 'ticket-subtask-label', label));
      field.append(el('div', 'ticket-copy', value));
      card.append(field);
    }

    const steps = Array.isArray(subtask.steps) ? subtask.steps : [];
    if (steps.length > 0) {
      const timeline = el('div', 'ticket-mini-timeline');
      for (const step of steps) {
        const row = el('div', 'ticket-mini-step');
        row.append(el('span', 'ticket-mini-time', dateText(step.at)));
        row.append(
          el(
            'span',
            'ticket-mini-actor',
            step.actor?.title ? `${step.actor.title} · ` : ''
          )
        );
        row.append(el('span', 'ticket-mini-action', step.action || ''));
        if (step.note) row.append(el('span', 'ticket-mini-note', step.note));
        if (step.result) row.append(el('span', 'ticket-mini-result', step.result));
        timeline.append(row);
      }
      card.append(timeline);
    }
    host.append(card);
  });
}

function renderTimeline(ticket) {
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
    head.append(
      el(
        'span',
        'ticket-event-actor',
        `${event.actor?.title || '系统'}${
          event.actor?.roleName ? ` · ${event.actor.roleName}` : ''
        }`
      )
    );
    head.append(el('span', 'ticket-event-stage', event.stage || ''));
    head.append(el('span', 'ticket-event-action', event.action || ''));
    row.append(head);
    if (event.note) row.append(el('div', 'ticket-event-note', event.note));
    if (event.result) row.append(el('div', 'ticket-event-result', event.result));
    host.append(row);
  }
}

function renderTicket(ticket) {
  document.title = `YAH - ${ticket.key} ${ticket.title}`;
  const key = document.getElementById('ticket-key');
  if (key) key.textContent = ticket.key;
  const title = document.getElementById('ticket-title');
  if (title) title.textContent = ticket.title;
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
        label: '负责人',
        value: ticket.assignee?.title
          ? `${ticket.assignee.title} · ${ticket.assignee.roleName || ''}`
          : '未派发',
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
  const plan = document.getElementById('ticket-plan');
  if (plan) plan.textContent = text(ticket.plan, '调度器尚未填写计划');
  const result = document.getElementById('ticket-result');
  if (result) result.textContent = text(ticket.result, '尚未完成');
  renderFlow(ticket);
  renderSubtasks(ticket);
  renderTimeline(ticket);
  const retry = document.getElementById('ticket-retry');
  if (retry) {
    retry.classList.toggle(
      'hidden',
      !['blocked', 'submitted', 'dispatched', 'review'].includes(ticket.status)
    );
  }
}

let detailSignature = '';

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
  const note = '从工单窗口重新开始';
  requestJson('/api/tickets/retry', {
    method: 'POST',
    body: JSON.stringify({ ticketId, note }),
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
  document.getElementById('tickets-refresh')?.addEventListener('click', () => {
    void loadTickets();
  });
  void loadTickets();
  setInterval(() => void loadTickets(), 2000);
}

function initTicket() {
  bindTitlebar();
  document.getElementById('ticket-retry')?.addEventListener('click', retryTicket);
  if (!ticketId) {
    const title = document.getElementById('ticket-title');
    if (title) title.textContent = '缺少 ticketId';
    return;
  }
  void loadTicket();
  setInterval(() => void loadTicket(), 1500);
}

if (document.body.classList.contains('tickets-window')) initManager();
else initTicket();
