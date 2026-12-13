'use strict';

// MCP server configuration store. Everything lives in
// %APPDATA%\yah\mcp.json, next to chats.db and settings.json.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const CONFIG_FILE = 'mcp.json';

function stringMap(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    const name = String(key || '').trim();
    if (!name) continue;
    out[name] = String(value ?? '');
  }
  return out;
}

function normalizeTransport(raw, command, url) {
  const value = String(raw || '').trim().toLowerCase();
  if (['local', 'stdio', 'process'].includes(value)) return 'stdio';
  if (
    ['remote', 'http', 'streamable-http', 'streamablehttp', 'streamable_http'].includes(
      value
    )
  ) {
    return 'http';
  }
  if (value === 'sse' || value === 'legacy-sse') return 'sse';
  if (command) return 'stdio';
  if (url) return 'http';
  return 'stdio';
}

function normalizeServer(raw, options = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  let command = raw.command;
  let args = [];
  if (Array.isArray(command)) {
    const parts = command.map((item) => String(item ?? '')).filter(Boolean);
    command = parts.shift() || '';
    args = parts;
  } else {
    command = typeof command === 'string' ? command.trim() : '';
  }
  if (Array.isArray(raw.args)) {
    args = raw.args.map((item) => String(item ?? '')).filter(Boolean);
  } else if (typeof raw.args === 'string' && raw.args.trim()) {
    args = raw.args.trim().split(/\s+/);
  }

  const url = String(raw.url || raw.serverUrl || raw.endpoint || '').trim();
  const transport = normalizeTransport(raw.transport || raw.type, command, url);

  if (transport === 'stdio' && !command) return null;
  if (transport !== 'stdio' && !url) return null;
  if (url && !/^https?:\/\//i.test(url)) return null;

  const name = String(raw.name || raw.title || '').trim();
  if (!name) return null;

  const id =
    String(options.id || raw.id || '').trim() ||
    `mcp-${crypto.randomUUID()}`;

  return {
    id,
    name,
    transport,
    command: transport === 'stdio' ? command : '',
    args: transport === 'stdio' ? args : [],
    cwd: String(raw.cwd || raw.workingDirectory || '').trim(),
    env: stringMap(raw.env || raw.environment),
    url: transport === 'stdio' ? '' : url,
    headers: stringMap(raw.headers),
  };
}

function uniqueName(name, used) {
  const base = String(name || 'mcp-server').trim() || 'mcp-server';
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  let index = 2;
  while (used.has(`${base} ${index}`)) index += 1;
  const next = `${base} ${index}`;
  used.add(next);
  return next;
}

class McpConfigStore {
  constructor(dataDir) {
    this.dir = dataDir;
    this.file = path.join(dataDir, CONFIG_FILE);
    this.data = { servers: [] };
    this.load();
  }

  load() {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const raw = Array.isArray(parsed?.servers) ? parsed.servers : [];
      const used = new Set();
      const servers = [];
      for (const item of raw) {
        const server = normalizeServer(item, { id: item?.id });
        if (!server) continue;
        server.name = uniqueName(server.name, used);
        servers.push(server);
      }
      this.data = { servers };
    } catch {
      this.data = { servers: [] };
    }
    return this.data;
  }

  save() {
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(this.data, null, 2)}\n`, 'utf8');
    try {
      fs.renameSync(tmp, this.file);
    } catch {
      fs.copyFileSync(tmp, this.file);
      try {
        fs.unlinkSync(tmp);
      } catch {
        /* ignore */
      }
    }
  }

  list() {
    return this.data.servers.map((server) => ({ ...server }));
  }

  find(id) {
    return this.data.servers.find((server) => server.id === id) || null;
  }

  update(id, raw) {
    const index = this.data.servers.findIndex((server) => server.id === id);
    if (index < 0) throw new Error('服务器不存在');
    const server = normalizeServer(raw, { id });
    if (!server) throw new Error('服务器配置不完整，需要 command 或 url');
    if (
      this.data.servers.some(
        (item) => item.id !== id && item.name === server.name
      )
    ) {
      throw new Error(`已经存在同名服务器：${server.name}`);
    }
    this.data.servers[index] = server;
    this.save();
    return server;
  }

  remove(id) {
    const before = this.data.servers.length;
    this.data.servers = this.data.servers.filter((server) => server.id !== id);
    if (this.data.servers.length === before) return false;
    this.save();
    return true;
  }
}

module.exports = {
  McpConfigStore,
  normalizeServer,
};
