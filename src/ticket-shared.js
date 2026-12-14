'use strict';

/* Shared helpers for the ticket and task browser windows. */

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

function el(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

function clear(node) {
  if (node) node.replaceChildren();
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
