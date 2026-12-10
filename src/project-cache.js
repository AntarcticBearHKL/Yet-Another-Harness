'use strict';

const fs = require('node:fs');
const path = require('node:path');

const YAH_DIR = '.yah';
const IGNORE_TEXT = '*\n';

function isDirectory(target) {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function ensureYahDir(directory) {
  const raw = String(directory || '').trim();
  if (!raw) return null;
  const root = path.resolve(raw);
  if (!isDirectory(root)) return null;
  const dir = path.join(root, YAH_DIR);
  try {
    const existing = fs.lstatSync(dir);
    if (existing.isSymbolicLink() || !existing.isDirectory()) return null;
  } catch {
    /* not created yet */
  }
  fs.mkdirSync(dir, { recursive: true });
  try {
    const ignore = path.join(dir, '.gitignore');
    if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, IGNORE_TEXT, 'utf8');
  } catch {
    /* best effort */
  }
  return dir;
}

function ensureYahDirs(directories) {
  const out = [];
  const seen = new Set();
  for (const directory of Array.isArray(directories) ? directories : []) {
    const dir = ensureYahDir(directory);
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    out.push(dir);
  }
  return out;
}

function firstExistingYah(directories) {
  for (const directory of Array.isArray(directories) ? directories : []) {
    const dir = ensureYahDir(directory);
    if (dir) return dir;
  }
  return null;
}

function cacheDir(context, ...parts) {
  let base =
    context?.cacheDir ||
    firstExistingYah(context?.projectDirs) ||
    firstExistingYah(context?.allowedDirs);
  if (!base) {
    base = path.join(require('node:os').tmpdir(), 'yah-cache');
  }
  base = path.resolve(String(base));
  const dir = parts.length > 0 ? path.join(base, ...parts) : base;
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function cacheFile(context, name) {
  const dir = cacheDir(context);
  return path.join(dir, String(name));
}

module.exports = {
  YAH_DIR,
  ensureYahDir,
  ensureYahDirs,
  firstExistingYah,
  cacheDir,
  cacheFile,
};
