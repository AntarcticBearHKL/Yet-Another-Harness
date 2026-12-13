'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const dom = {
    page: $('archive-page'),
    nodeTitle: $('archive-node-title'),
    subagents: $('archive-subagents'),
    subagentCount: $('archive-subagent-count'),
  };
  if (!dom.page) return;

  let sessionId = '';
  let loading = false;
  let reloadTimer = 0;

  function archiveTime(value) {
    const ms = Number(value);
    if (!ms) return '';
    return new Date(ms).toLocaleString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  function archiveStatusLabel(status) {
    const key = String(status || '').toLowerCase();
    if (key === 'done') return '完成';
    if (key === 'error') return '失败';
    if (key === 'cancelled' || key === 'canceled') return '已取消';
    if (key === 'timeout') return '超时';
    if (key === 'interrupted') return '已中断';
    if (key === 'running') return '运行中';
    return status || '完成';
  }

  function archiveEmpty(text) {
    return el('div', 'archive-empty', text);
  }

  function archiveRow({ title, meta, preview, onOpen }) {
    const row = el('button', 'archive-row');
    row.type = 'button';
    row.title = '双击查看';
    row.append(el('span', 'archive-row-title', title));
    const metaRow = el('span', 'archive-row-meta');
    for (const item of meta.filter(Boolean)) {
      metaRow.append(el('span', '', item));
    }
    row.append(metaRow);
    if (preview) row.append(el('span', 'archive-row-preview', preview));
    row.addEventListener('dblclick', onOpen);
    return row;
  }

  function renderSubagents(items) {
    dom.subagents.replaceChildren();
    dom.subagentCount.textContent = String(items.length);
    if (items.length === 0) {
      dom.subagents.append(archiveEmpty('还没有归档的子代理'));
      return;
    }
    for (const item of items) {
      dom.subagents.append(
        archiveRow({
          title: item.title || 'Subagent',
          meta: [
            archiveStatusLabel(item.status),
            item.messages ? `${item.messages} 条消息` : '',
            archiveTime(item.archivedAt),
          ],
          preview: String(item.preview || '').trim(),
          onOpen: () => {
            if (item.id) api.openChatWindow(item.id);
          },
        })
      );
    }
  }

  function renderArchive(data) {
    const session = data?.session || null;
    dom.nodeTitle.textContent =
      session?.title ||
      state.sessions.find((item) => item.id === sessionId)?.title ||
      'Conversation';
    renderSubagents(Array.isArray(data?.subagents) ? data.subagents : []);
  }

  async function loadArchive() {
    if (!sessionId || loading) return;
    loading = true;
    try {
      const data = await api.loadArchive(sessionId);
      renderArchive(data);
    } catch (error) {
      console.error('load archive failed', error);
      dom.subagents.replaceChildren(archiveEmpty('归档加载失败'));
      dom.subagentCount.textContent = '0';
    } finally {
      loading = false;
    }
  }

  function scheduleReload() {
    if (!state.archiveWindow || !sessionId) return;
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => void loadArchive(), 250);
  }

  function openArchivePage(id) {
    sessionId = String(id || '').trim();
    dom.page.classList.remove('hidden');
    dom.page.setAttribute('aria-hidden', 'false');
    const session = state.sessions.find((item) => item.id === sessionId);
    dom.nodeTitle.textContent = session?.title || 'Conversation';
    void loadArchive();
  }

  document.addEventListener(
    'keydown',
    (event) => {
      if (!state.archiveWindow) return;
      if (event.key === 'Tab') {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.code === 'Space' || event.key === ' ') {
        event.stopPropagation();
        return;
      }
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      api.close();
    },
    true
  );

  api.onBackgroundComplete(scheduleReload);
  window.addEventListener('focus', scheduleReload);

  window.openArchivePage = openArchivePage;
})();
