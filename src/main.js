'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  screen,
  shell,
} = require('electron');

app.setName('YAH - Yet Another Harness');

// 独立数据目录 %APPDATA%\yah；首次升级时从旧的 Electron 目录复制。
const appData = app.getPath('appData');
const userData = path.join(appData, 'yah');
const previousUserData = path.join(appData, 'miniharness-electron');
if (!fs.existsSync(userData) && fs.existsSync(previousUserData)) {
  fs.cpSync(previousUserData, userData, { recursive: true });
}
app.setPath('userData', userData);
app.setAppUserModelId('com.yah.harness');
nativeTheme.themeSource = 'light';

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
}

const LOCAL_PORT = Number(process.env.YAH_LOCAL_PORT) || 3789;
const LOCAL_URL = `http://127.0.0.1:${LOCAL_PORT}`;
const WINDOW_STATE_FILE = path.join(userData, 'window.json');
const WINDOW_BOUNDS_FILE = path.join(userData, 'window-bounds.json');

let mainWindow = null;
let backendProcess = null;
let saveBoundsTimer = null;
const contentWindows = new Map();
const chatWindows = new Map();
const configWindows = new Map();
const archiveWindows = new Map();
const systemNodeWindows = new Map();
const ticketManagerWindows = new Map();
const ticketWindows = new Map();
const windowBoundsTargets = new Map();
const windowBoundsTimers = new Map();
let windowBoundsStore = null;
let dragState = null;
let resizeState = null;

function loadWindowState() {
  try {
    return JSON.parse(fs.readFileSync(WINDOW_STATE_FILE, 'utf8'));
  } catch {
    return null;
  }
}

function saveWindowState(bounds) {
  try {
    fs.mkdirSync(path.dirname(WINDOW_STATE_FILE), { recursive: true });
    fs.writeFileSync(
      WINDOW_STATE_FILE,
      `${JSON.stringify(bounds, null, 2)}\n`,
      'utf8'
    );
  } catch {
    /* ignore */
  }
}

function clampBounds(bounds, options = {}) {
  const display = bounds
    ? screen.getDisplayMatching({
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
      })
    : screen.getPrimaryDisplay();
  const area = display.workArea;

  const minWidth = Math.min(options.minWidth || 900, area.width);
  const minHeight = Math.min(options.minHeight || 520, area.height);
  const width = Math.max(
    minWidth,
    Math.min(area.width, Number(bounds?.width) || options.width || 1120)
  );
  const height = Math.max(
    minHeight,
    Math.min(area.height, Number(bounds?.height) || options.height || 740)
  );

  const requestedX =
    bounds && Number.isFinite(Number(bounds.x)) ? Number(bounds.x) : area.x;
  const requestedY =
    bounds && Number.isFinite(Number(bounds.y)) ? Number(bounds.y) : area.y;

  const x = bounds
    ? Math.max(area.x, Math.min(area.x + area.width - width, requestedX))
    : Math.round(area.x + (area.width - width) / 2);
  const y = bounds
    ? Math.max(area.y, Math.min(area.y + area.height - height, requestedY))
    : Math.round(area.y + (area.height - height) / 2);

  return { x, y, width, height };
}

function loadWindowBoundsStore() {
  if (windowBoundsStore) return windowBoundsStore;
  try {
    const text = fs
      .readFileSync(WINDOW_BOUNDS_FILE, 'utf8')
      .replace(/^\uFEFF/, '');
    const raw = JSON.parse(text);
    windowBoundsStore =
      raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch {
    windowBoundsStore = {};
  }
  return windowBoundsStore;
}

function saveWindowBoundsStore() {
  try {
    fs.mkdirSync(path.dirname(WINDOW_BOUNDS_FILE), { recursive: true });
    fs.writeFileSync(
      WINDOW_BOUNDS_FILE,
      `${JSON.stringify(loadWindowBoundsStore(), null, 2)}\n`,
      'utf8'
    );
  } catch {
    /* ignore */
  }
}

function storedWindowBounds(key) {
  if (!key) return null;
  const value = loadWindowBoundsStore()[key];
  return value && typeof value === 'object' ? value : null;
}

function boundsForWindow(key, options = {}, fallback = null) {
  return clampBounds(storedWindowBounds(key) || fallback, options);
}

function rememberWindowBounds(key, win) {
  if (!key || !win || win.isDestroyed()) return;
  try {
    const bounds =
      typeof win.getNormalBounds === 'function'
        ? win.getNormalBounds()
        : win.getBounds();
    if (!bounds) return;
    loadWindowBoundsStore()[key] = {
      x: Math.round(Number(bounds.x) || 0),
      y: Math.round(Number(bounds.y) || 0),
      width: Math.round(Number(bounds.width) || 0),
      height: Math.round(Number(bounds.height) || 0),
    };
    saveWindowBoundsStore();
  } catch {
    /* ignore */
  }
}

function scheduleWindowBoundsSave(key, win) {
  if (!key) return;
  clearTimeout(windowBoundsTimers.get(key));
  windowBoundsTimers.set(
    key,
    setTimeout(() => {
      windowBoundsTimers.delete(key);
      rememberWindowBounds(key, win);
    }, 250)
  );
}

function attachWindowBounds(key, win) {
  if (!key || !win) return;
  windowBoundsTargets.set(key, win);
  win.on('move', () => scheduleWindowBoundsSave(key, win));
  win.on('resize', () => scheduleWindowBoundsSave(key, win));
  win.on('moved', () => rememberWindowBounds(key, win));
  win.on('resized', () => rememberWindowBounds(key, win));
  win.on('close', () => rememberWindowBounds(key, win));
  win.on('closed', () => {
    clearTimeout(windowBoundsTimers.get(key));
    windowBoundsTimers.delete(key);
    if (windowBoundsTargets.get(key) === win) {
      windowBoundsTargets.delete(key);
    }
  });
}

function flushWindowBounds() {
  for (const key of [...windowBoundsTimers.keys()]) {
    clearTimeout(windowBoundsTimers.get(key));
    windowBoundsTimers.delete(key);
  }
  for (const [key, win] of [...windowBoundsTargets.entries()]) {
    rememberWindowBounds(key, win);
  }
}

function scheduleBoundsSave() {
  clearTimeout(saveBoundsTimer);
  saveBoundsTimer = setTimeout(saveBounds, 300);
}

function saveBounds() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  saveWindowState(mainWindow.getBounds());
}

function prepareContentPayload(payload) {
  const next = { ...(payload || {}) };
  const kind = String(next.kind || 'text');
  if (kind !== 'code' && kind !== 'pdf' && kind !== 'html') return next;
  const filePath = path.resolve(String(next.path || ''));
  next.path = filePath;
  next.title = String(next.title || path.basename(filePath) || 'YAH');
  next.key = String(next.key || `${kind}:${filePath}`);
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) throw new Error('not a file');
    if (kind === 'code') {
      if (stat.size > 4 * 1024 * 1024) {
        throw new Error('code file is larger than 4 MB');
      }
      const buffer = fs.readFileSync(filePath);
      if (buffer.subarray(0, 8192).includes(0)) {
        throw new Error('code file looks binary');
      }
      next.text = buffer.toString('utf8');
    } else if (kind === 'html') {
      if (stat.size > 2 * 1024 * 1024) {
        throw new Error('HTML is larger than 2 MB');
      }
      next.html = fs.readFileSync(filePath, 'utf8');
    } else {
      if (stat.size > 80 * 1024 * 1024) {
        throw new Error('PDF is larger than 80 MB');
      }
      const buffer = fs.readFileSync(filePath);
      if (buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
        throw new Error('file is not a PDF');
      }
      next.data = buffer.toString('base64');
    }
  } catch (error) {
    next.error = error.message;
  }
  return next;
}

function openContentWindow(payload) {
  payload = prepareContentPayload(payload);
  const key = String(payload?.key || '');
  const title = String(payload?.title || 'YAH - Content');
  const kind = String(payload?.kind || 'text');

  if (key) {
    for (const entry of contentWindows.values()) {
      if (entry.key !== key || entry.win.isDestroyed()) continue;
      entry.payload = payload;
      entry.win.setTitle(title);
      if (!entry.win.webContents.isLoading()) {
        entry.win.webContents.send('content:init', payload);
      }
      entry.win.show();
      entry.win.focus();
      return entry.win.id;
    }
  }

  const minWidth =
    kind === 'pdf' || kind === 'code' || kind === 'html' ? 720 : 520;
  const minHeight =
    kind === 'pdf' || kind === 'code' || kind === 'html' ? 520 : 360;
  const boundsKey = `content:${key || `${kind}:${title}`}`;
  const bounds = boundsForWindow(boundsKey, {
    width:
      kind === 'pdf' ? 1180 : kind === 'code' || kind === 'html' ? 1100 : 940,
    height:
      kind === 'pdf' ? 900 : kind === 'code' || kind === 'html' ? 820 : 760,
    minWidth,
    minHeight,
  });

  const win = new BrowserWindow({
    ...bounds,
    minWidth,
    minHeight,
    title,
    icon: path.join(__dirname, '..', 'assets', 'yah.ico'),
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    roundedCorners: false,
    thickFrame: true,
    hasShadow: false,
    show: false,
    resizable: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });
  attachWindowBounds(boundsKey, win);

  const webContentsId = win.webContents.id;
  const entry = { win, key, payload };
  contentWindows.set(webContentsId, entry);

  win.loadURL(`${LOCAL_URL}/content.html?shell=electron`);
  win.once('ready-to-show', () => win.show());
  win.webContents.on('did-finish-load', () => {
    if (!win.isDestroyed()) win.webContents.send('content:init', entry.payload);
  });
  win.on('closed', () => {
    contentWindows.delete(webContentsId);
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });
  return win.id;
}

function isWorkspaceWindow(win) {
  if (!win || win.isDestroyed()) return false;
  try {
    const current = new URL(win.webContents.getURL());
    if (current.origin !== new URL(LOCAL_URL).origin) return false;
    const params = current.searchParams;
    return (
      !params.get('chat') &&
      !params.get('systemNode') &&
      !params.get('archive') &&
      !params.get('panel')
    );
  } catch {
    return false;
  }
}

function openChatWindow(sessionId, options = {}) {
  const id = String(sessionId || '').trim();
  if (!id) return null;
  const compose = options && options.compose === true;
  const existing = chatWindows.get(id);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
    if (compose) {
      const send = () => {
        if (!existing.isDestroyed()) {
          existing.webContents.send('chat:compose');
        }
      };
      if (existing.webContents.isLoading()) {
        existing.webContents.once('did-finish-load', send);
      } else {
        send();
      }
    }
    return existing.id;
  }

  const boundsKey = `chat:${id}`;
  const bounds = boundsForWindow(boundsKey, {
    width: 1040,
    height: 840,
    minWidth: 640,
    minHeight: 480,
  });
  const win = new BrowserWindow({
    ...bounds,
    minWidth: 640,
    minHeight: 480,
    title: 'YAH - Chat',
    icon: path.join(__dirname, '..', 'assets', 'yah.ico'),
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    roundedCorners: false,
    thickFrame: true,
    hasShadow: false,
    show: false,
    resizable: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });
  attachWindowBounds(boundsKey, win);

  chatWindows.set(id, win);
  win.loadURL(
    `${LOCAL_URL}/?chat=1&sessionId=${encodeURIComponent(id)}&shell=electron${
      compose ? '&compose=1' : ''
    }`
  );
  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) win.show();
  });
  win.on('closed', () => {
    if (chatWindows.get(id) === win) chatWindows.delete(id);
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });
  return win.id;
}

const CONFIG_WINDOW_KINDS = {
  agents: 'Agent',
  tools: 'tool',
  skills: 'Skill',
  mcp: 'MCP',
  settings: 'Settings',
};

function openConfigWindow(kind) {
  const key = String(kind || '').trim();
  const label = CONFIG_WINDOW_KINDS[key];
  if (!label) return null;

  const existing = configWindows.get(key);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
    return existing.id;
  }

  const boundsKey = `config:${key}`;
  const bounds = boundsForWindow(boundsKey, {
    width: 1080,
    height: 780,
    minWidth: 720,
    minHeight: 520,
  });
  const win = new BrowserWindow({
    ...bounds,
    minWidth: 720,
    minHeight: 520,
    title: `YAH - ${label}`,
    icon: path.join(__dirname, '..', 'assets', 'yah.ico'),
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    roundedCorners: false,
    thickFrame: true,
    hasShadow: false,
    show: false,
    resizable: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });
  attachWindowBounds(boundsKey, win);

  configWindows.set(key, win);
  win.loadURL(`${LOCAL_URL}/?panel=${key}&shell=electron`);
  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) win.show();
  });
  win.on('closed', () => {
    if (configWindows.get(key) === win) configWindows.delete(key);
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });
  return win.id;
}

function openSystemNodeWindow(nodeId) {
  const id = String(nodeId || '').trim();
  if (!id) return null;
  const existing = systemNodeWindows.get(id);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
    return existing.id;
  }

  const boundsKey = `system-node:${id}`;
  const bounds = boundsForWindow(boundsKey, {
    width: 760,
    height: 760,
    minWidth: 520,
    minHeight: 520,
  });
  const win = new BrowserWindow({
    ...bounds,
    minWidth: 520,
    minHeight: 520,
    title: 'YAH - Node',
    icon: path.join(__dirname, '..', 'assets', 'yah.ico'),
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    roundedCorners: false,
    thickFrame: true,
    hasShadow: false,
    show: false,
    resizable: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });
  attachWindowBounds(boundsKey, win);

  systemNodeWindows.set(id, win);
  win.loadURL(
    `${LOCAL_URL}/?systemNode=${encodeURIComponent(id)}&shell=electron`
  );
  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) win.show();
  });
  win.on('closed', () => {
    if (systemNodeWindows.get(id) === win) systemNodeWindows.delete(id);
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });
  return win.id;
}

function openArchiveWindow(sessionId) {
  const id = String(sessionId || '').trim();
  if (!id) return null;

  const existing = archiveWindows.get(id);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
    return existing.id;
  }

  const boundsKey = `archive:${id}`;
  const bounds = boundsForWindow(boundsKey, {
    width: 1040,
    height: 780,
    minWidth: 720,
    minHeight: 520,
  });
  const win = new BrowserWindow({
    ...bounds,
    minWidth: 720,
    minHeight: 520,
    title: 'YAH - Archived',
    icon: path.join(__dirname, '..', 'assets', 'yah.ico'),
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    roundedCorners: false,
    thickFrame: true,
    hasShadow: false,
    show: false,
    resizable: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });
  attachWindowBounds(boundsKey, win);

  archiveWindows.set(id, win);
  win.loadURL(
    `${LOCAL_URL}/?archive=${encodeURIComponent(id)}&shell=electron`
  );
  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) win.show();
  });
  win.on('closed', () => {
    if (archiveWindows.get(id) === win) archiveWindows.delete(id);
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event) => {
    event.preventDefault();
  });
  return win.id;
}

function openTicketManagerWindow(managerId = '') {
  const id = String(managerId || '').trim() || 'all';
  const existing = ticketManagerWindows.get(id);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
    return existing.id;
  }
  const boundsKey = `tickets:manager:${id}`;
  const bounds = boundsForWindow(boundsKey, {
    width: 1180,
    height: 820,
    minWidth: 760,
    minHeight: 520,
  });
  const win = new BrowserWindow({
    ...bounds,
    minWidth: 760,
    minHeight: 520,
    title: 'YAH - 工单管理器',
    icon: path.join(__dirname, '..', 'assets', 'yah.ico'),
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    roundedCorners: false,
    thickFrame: true,
    hasShadow: false,
    show: false,
    resizable: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });
  attachWindowBounds(boundsKey, win);
  const url = new URL(`${LOCAL_URL}/tickets.html`);
  url.searchParams.set('shell', 'electron');
  if (managerId) url.searchParams.set('managerId', String(managerId));
  win.loadURL(url.toString());
  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) win.show();
  });
  win.on('closed', () => {
    if (ticketManagerWindows.get(id) === win) ticketManagerWindows.delete(id);
  });
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:/i.test(target)) shell.openExternal(target);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  ticketManagerWindows.set(id, win);
  return win.id;
}

function openTicketWindow(ticketId, managerId = '') {
  const id = String(ticketId || '').trim();
  if (!id) return null;
  const existing = ticketWindows.get(id);
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
    return existing.id;
  }
  const boundsKey = `ticket:${id}`;
  const bounds = boundsForWindow(boundsKey, {
    width: 1240,
    height: 860,
    minWidth: 820,
    minHeight: 560,
  });
  const win = new BrowserWindow({
    ...bounds,
    minWidth: 820,
    minHeight: 560,
    title: 'YAH - 工单',
    icon: path.join(__dirname, '..', 'assets', 'yah.ico'),
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    roundedCorners: false,
    thickFrame: true,
    hasShadow: false,
    show: false,
    resizable: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });
  attachWindowBounds(boundsKey, win);
  const url = new URL(`${LOCAL_URL}/ticket.html`);
  url.searchParams.set('shell', 'electron');
  url.searchParams.set('ticketId', id);
  if (managerId) url.searchParams.set('managerId', String(managerId));
  win.loadURL(url.toString());
  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) win.show();
  });
  win.on('closed', () => {
    if (ticketWindows.get(id) === win) ticketWindows.delete(id);
  });
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (/^https?:/i.test(target)) shell.openExternal(target);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  ticketWindows.set(id, win);
  return win.id;
}

async function backendHealthy() {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 800);
    const response = await fetch(`${LOCAL_URL}/api/health`, {
      signal: controller.signal,
    });
    clearTimeout(timer);
    return response.ok;
  } catch {
    return false;
  }
}

async function ensureBackend() {
  if (await backendHealthy()) return;

  const serverPath = path.join(__dirname, '..', 'server', 'index.js');
  backendProcess = spawn(process.execPath, [serverPath], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      YAH_DATA_DIR: process.env.YAH_DATA_DIR || userData,
      YAH_LOCAL_PORT: String(LOCAL_PORT),
    },
    stdio: 'ignore',
    windowsHide: true,
  });
  backendProcess.on('error', (error) => {
    console.error('backend spawn failed', error);
  });

  for (let i = 0; i < 60; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    if (await backendHealthy()) return;
    if (backendProcess.exitCode !== null) break;
  }
  throw new Error('本地后端没有启动成功');
}

function createWindow() {
  const bounds = clampBounds(loadWindowState());

  mainWindow = new BrowserWindow({
    ...bounds,
    minWidth: 900,
    minHeight: 520,
    title: 'YAH - Yet Another Harness',
    icon: path.join(__dirname, '..', 'assets', 'yah.ico'),
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    roundedCorners: false,
    thickFrame: true,
    hasShadow: false,
    show: false,
    resizable: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });

  mainWindow.loadURL(`${LOCAL_URL}/?shell=electron`);

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  mainWindow.on('resize', scheduleBoundsSave);
  mainWindow.on('move', scheduleBoundsSave);
  mainWindow.on('resized', saveBounds);
  mainWindow.on('moved', saveBounds);
  mainWindow.on('close', saveBounds);
  mainWindow.on('closed', () => {
    mainWindow = null;
    for (const win of [...ticketManagerWindows.values()]) {
      if (!win.isDestroyed()) win.close();
    }
    ticketManagerWindows.clear();
    for (const win of [...ticketWindows.values()]) {
      if (!win.isDestroyed()) win.close();
    }
    ticketWindows.clear();
    for (const entry of [...contentWindows.values()]) {
      if (!entry.win.isDestroyed()) entry.win.close();
    }
    contentWindows.clear();
    for (const win of [...configWindows.values()]) {
      if (!win.isDestroyed()) win.close();
    }
    configWindows.clear();
    for (const win of [...systemNodeWindows.values()]) {
      if (!win.isDestroyed()) win.close();
    }
    systemNodeWindows.clear();
    for (const win of [...archiveWindows.values()]) {
      if (!win.isDestroyed()) win.close();
    }
    archiveWindows.clear();
  });

  mainWindow.webContents.on('context-menu', (event) => {
    event.preventDefault();
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    event.preventDefault();
    if (/^https?:/i.test(url)) shell.openExternal(url);
  });
}

if (gotLock) {
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);

    try {
      await ensureBackend();
    } catch (error) {
      dialog.showErrorBox('YAH', error.message || String(error));
      app.quit();
      return;
    }

    createWindow();

    ipcMain.on('window:minimize', (event) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      (win || mainWindow)?.minimize();
    });
    ipcMain.on('window:maximize', (event) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      const target = win || mainWindow;
      if (!target) return;
      if (target.isMaximized()) target.unmaximize();
      else target.maximize();
    });
    ipcMain.on('window:close', (event) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      (win || mainWindow)?.close();
    });
    ipcMain.handle('content:open', (_event, payload) =>
      openContentWindow(payload)
    );
    ipcMain.handle('viewer:ask', (_event, payload) => {
      const sessionId = String(payload?.sessionId || '').trim();
      if (sessionId) {
        openChatWindow(sessionId);
        const win = chatWindows.get(sessionId);
        if (win && !win.isDestroyed()) {
          const send = () => {
            if (!win.isDestroyed()) win.webContents.send('viewer:ask', payload);
          };
          if (win.webContents.isLoading()) {
            win.webContents.once('did-finish-load', send);
          } else {
            send();
          }
          if (win.isMinimized()) win.restore();
          win.show();
          win.focus();
          return true;
        }
      }
      const win = mainWindow;
      if (!win || win.isDestroyed()) return false;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      win.webContents.send('viewer:ask', payload);
      return true;
    });
    ipcMain.handle('tickets:open', (_event, managerId) =>
      openTicketManagerWindow(managerId)
    );
    ipcMain.handle('ticket:open', (_event, ticketId, managerId) =>
      openTicketWindow(ticketId, managerId)
    );
    ipcMain.handle('system-node:open', (_event, nodeId) =>
      openSystemNodeWindow(nodeId)
    );
    ipcMain.handle('config:open', (_event, kind) => openConfigWindow(kind));
    ipcMain.handle('archive:open', (_event, sessionId) =>
      openArchiveWindow(sessionId)
    );
    ipcMain.handle('chat:open', (event, sessionId, options) => {
      const sender = BrowserWindow.fromWebContents(event.sender);
      if (isWorkspaceWindow(sender)) {
        sender.webContents.send('home:open-inline-chat', {
          sessionId,
          options: options || {},
        });
        return null;
      }
      return openChatWindow(sessionId, options);
    });
    ipcMain.handle('chat:open-external', (_event, sessionId, options) =>
      openChatWindow(sessionId, options)
    );
    ipcMain.on('content:update', (_event, payload) => {
      const key = String(payload?.key || '');
      if (!key) return;
      for (const entry of contentWindows.values()) {
        if (entry.key !== key || entry.win.isDestroyed()) continue;
        entry.win.webContents.send('content:update', payload);
      }
    });
    ipcMain.on('window:drag-start', (event) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      if (!win || win.isDestroyed() || win.isMaximized() || win.isFullScreen()) {
        return;
      }
      const cursor = screen.getCursorScreenPoint();
      dragState = {
        win,
        cursorX: cursor.x,
        cursorY: cursor.y,
        bounds: win.getBounds(),
      };
    });
    ipcMain.on('window:drag-move', (event) => {
      if (!dragState || dragState.win.isDestroyed()) return;
      if (dragState.win !== BrowserWindow.fromWebContents(event.sender)) return;
      const cursor = screen.getCursorScreenPoint();
      dragState.win.setPosition(
        Math.round(dragState.bounds.x + cursor.x - dragState.cursorX),
        Math.round(dragState.bounds.y + cursor.y - dragState.cursorY)
      );
    });
    ipcMain.on('window:drag-end', (event) => {
      if (!dragState) return;
      if (dragState.win !== BrowserWindow.fromWebContents(event.sender)) return;
      dragState = null;
    });
    ipcMain.on('window:resize-start', (event, payload) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      if (!win || win.isDestroyed() || win.isMaximized() || win.isFullScreen()) {
        return;
      }
      const direction = String(payload?.direction || '');
      if (!/^(n|s|e|w|ne|nw|se|sw)$/.test(direction)) return;
      resizeState = {
        win,
        direction,
        cursor: screen.getCursorScreenPoint(),
        bounds: win.getBounds(),
      };
    });
    ipcMain.on('window:resize-move', (event) => {
      if (!resizeState || resizeState.win.isDestroyed()) return;
      if (resizeState.win !== BrowserWindow.fromWebContents(event.sender)) return;

      const { bounds, direction } = resizeState;
      const cursor = screen.getCursorScreenPoint();
      const dx = cursor.x - resizeState.cursor.x;
      const dy = cursor.y - resizeState.cursor.y;
      const [minWidth, minHeight] = resizeState.win.getMinimumSize();
      let { x, y, width, height } = bounds;

      if (direction.includes('e')) width = bounds.width + dx;
      if (direction.includes('s')) height = bounds.height + dy;
      if (direction.includes('w')) {
        width = bounds.width - dx;
        x = bounds.x + dx;
      }
      if (direction.includes('n')) {
        height = bounds.height - dy;
        y = bounds.y + dy;
      }
      if (width < minWidth) {
        if (direction.includes('w')) x = bounds.x + bounds.width - minWidth;
        width = minWidth;
      }
      if (height < minHeight) {
        if (direction.includes('n')) y = bounds.y + bounds.height - minHeight;
        height = minHeight;
      }

      resizeState.win.setBounds({
        x: Math.round(x),
        y: Math.round(y),
        width: Math.round(width),
        height: Math.round(height),
      });
    });
    ipcMain.on('window:resize-end', (event) => {
      if (!resizeState) return;
      if (resizeState.win !== BrowserWindow.fromWebContents(event.sender)) return;
      resizeState = null;
    });
    ipcMain.handle('window:is-maximized', (event) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      return win?.isMaximized() ?? false;
    });
    ipcMain.handle('app:version', () => app.getVersion());
    ipcMain.handle('dialog:pick-directories', async (event) => {
      const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
      const result = await dialog.showOpenDialog(win, {
        properties: ['openDirectory', 'multiSelections'],
      });
      return result.canceled ? [] : result.filePaths;
    });
    ipcMain.handle('fs:is-directory', (_event, target) => {
      try {
        return fs.statSync(String(target || '')).isDirectory();
      } catch {
        return false;
      }
    });

    app.on('activate', async () => {
      if (BrowserWindow.getAllWindows().length !== 0) return;
      try {
        await ensureBackend();
        createWindow();
      } catch (error) {
        console.error('activate failed', error);
      }
    });

    app.on('will-quit', () => {
      if (backendProcess && process.env.YAH_STOP_SERVER_ON_QUIT === '1') {
        try {
          backendProcess.kill();
        } catch {
          /* ignore */
        }
      }
    });
  });

  app.on('window-all-closed', () => {
    app.quit();
  });

  app.on('before-quit', () => {
    clearTimeout(saveBoundsTimer);
    saveBounds();
    flushWindowBounds();
  });
}
