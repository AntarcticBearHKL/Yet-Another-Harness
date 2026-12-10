'use strict';

const embedded =
  new URLSearchParams(location.search).get('embed') === '1';
const api = embedded ? null : window.yah;
if (embedded) document.body.classList.add('embed-chat');

document
  .getElementById('titlebar-min')
  ?.addEventListener('click', () => api?.minimize?.());
document
  .getElementById('titlebar-max')
  ?.addEventListener('click', () => api?.maximize?.());
document
  .getElementById('titlebar-close')
  ?.addEventListener('click', () => api?.close?.());
document.getElementById('app-titlebar')?.addEventListener('dblclick', (event) => {
  if (event.target instanceof Element && event.target.closest('button')) return;
  api?.maximize?.();
});

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

async function requestJson(path, options = {}) {
  const init = {
    method: options.method || 'GET',
    credentials: 'same-origin',
    headers: { ...(options.headers || {}) },
  };
  if (options.body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(options.body);
  }
  const response = await fetch(path, init);
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!response.ok) {
    const error = new Error(
      data?.error || `request failed (${response.status})`
    );
    error.status = response.status;
    throw error;
  }
  return data;
}

let confirmAction = null;

function openConfirm({ text, action }) {
  const overlay = document.getElementById('confirm-overlay');
  const textNode = document.getElementById('confirm-text');
  if (!overlay || !textNode) return;
  textNode.textContent = String(text || '');
  confirmAction = action;
  overlay.classList.remove('hidden');
  overlay.setAttribute('aria-hidden', 'false');
}

function closeConfirm() {
  confirmAction = null;
  const overlay = document.getElementById('confirm-overlay');
  if (!overlay) return;
  overlay.classList.add('hidden');
  overlay.setAttribute('aria-hidden', 'true');
}

function runConfirm() {
  const action = confirmAction;
  closeConfirm();
  if (typeof action === 'function') action();
}

document.getElementById('confirm-cancel')?.addEventListener('click', closeConfirm);
document.getElementById('confirm-ok')?.addEventListener('click', runConfirm);
document.getElementById('confirm-overlay')?.addEventListener('click', (event) => {
  if (event.target === event.currentTarget) closeConfirm();
});

function confirmOpen() {
  const overlay = document.getElementById('confirm-overlay');
  return Boolean(overlay && !overlay.classList.contains('hidden'));
}

let windowDrag = null;
let dragPoint = null;
let dragFrame = 0;

const DRAG_EXCLUDE =
  'button, a, input, textarea, select, label, [contenteditable="true"], .agile-task, .agile-column, .agile-tasks, .agile-iteration-row, .agile-iteration-add, .agile-note, .overlay';

function onWindowDragStart(event) {
  if (!api?.dragStart || event.button !== 0) return;
  const target = event.target;
  if (!(target instanceof Element)) return;
  if (target.closest(DRAG_EXCLUDE)) return;
  if (!target.closest('.agile-sidebar') && !target.closest('.app-titlebar')) {
    return;
  }
  const iterations = target.closest('.agile-iterations');
  if (iterations) {
    const rect = iterations.getBoundingClientRect();
    if (event.clientX >= rect.left + iterations.clientWidth) return;
  }
  windowDrag = { x: event.screenX, y: event.screenY };
  api.dragStart({ x: event.screenX, y: event.screenY });
}

function onWindowDragMove(event) {
  if (!windowDrag) return;
  dragPoint = { x: event.screenX, y: event.screenY };
  if (dragFrame) return;
  dragFrame = requestAnimationFrame(() => {
    dragFrame = 0;
    if (!windowDrag || !dragPoint) return;
    api.dragMove(dragPoint);
  });
}

function onWindowDragEnd() {
  if (!windowDrag) return;
  windowDrag = null;
  dragPoint = null;
  cancelAnimationFrame(dragFrame);
  dragFrame = 0;
  api.dragEnd();
}

document.addEventListener('mousedown', onWindowDragStart);
document.addEventListener('mousemove', onWindowDragMove);
document.addEventListener('mouseup', onWindowDragEnd);
window.addEventListener('blur', onWindowDragEnd);

document.addEventListener('keydown', (event) => {
  if (event.isComposing) return;
  if (event.key === 'Escape') {
    if (confirmOpen()) {
      event.preventDefault();
      closeConfirm();
      return;
    }
    window.handleAgileEscape?.();
    return;
  }
  if (event.key !== ' ') return;
  const target = event.target;
  if (
    target instanceof Element &&
    target.closest('input, textarea, select, [contenteditable="true"]')
  ) {
    return;
  }
  if (confirmOpen()) {
    event.preventDefault();
    runConfirm();
  }
});

document.addEventListener('contextmenu', (event) => {
  event.preventDefault();
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) window.refreshAgileIfChanged?.();
});

window.openAgile?.();
setInterval(() => window.refreshAgileIfChanged?.(), 3000);
