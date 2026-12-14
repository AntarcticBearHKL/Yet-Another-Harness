'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const roots = ['src', 'server', 'llm-gateway', 'scripts'];
const failures = [];
const checked = { js: 0, css: 0, html: 0 };

function walk(directory, visit) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'vendor') continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(full, visit);
    else visit(full);
  }
}

for (const dir of roots) {
  const base = path.join(root, dir);
  if (!fs.existsSync(base)) continue;
  walk(base, (file) => {
    const ext = path.extname(file);
    if (ext === '.js') {
      const result = spawnSync(process.execPath, ['--check', file], {
        encoding: 'utf8',
      });
      checked.js += 1;
      if (result.status !== 0) {
        failures.push(
          `${path.relative(root, file)}: ${result.stderr.trim() || result.stdout.trim()}`
        );
      }
    } else if (ext === '.css') {
      const text = fs.readFileSync(file, 'utf8');
      const open = (text.match(/\{/g) || []).length;
      const close = (text.match(/\}/g) || []).length;
      checked.css += 1;
      if (open !== close) {
        failures.push(
          `${path.relative(root, file)}: unbalanced braces (${open} open, ${close} close)`
        );
      }
    } else if (ext === '.html') {
      const text = fs.readFileSync(file, 'utf8');
      checked.html += 1;
      for (const match of text.matchAll(/(?:src|href)="([^"]+)"/g)) {
        const target = match[1];
        if (!target || target.startsWith('http') || target.startsWith('#')) continue;
        if (target.startsWith('data:')) continue;
        const candidate = path.join(path.dirname(file), target.split('?')[0]);
        if (!fs.existsSync(candidate)) {
          failures.push(`${path.relative(root, file)}: missing asset ${target}`);
        }
      }
    }
  });
}

if (failures.length > 0) {
  console.error(`check failed (${failures.length})`);
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}
console.log(
  `check ok: ${checked.js} js, ${checked.css} css, ${checked.html} html`
);
