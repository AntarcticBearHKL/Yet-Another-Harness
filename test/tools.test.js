'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tools = require('../src/tools');

const SAMPLE = `
  <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fslint.dev%2F&amp;rut=x">Slint &amp; Rust</a>
  <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fslint.dev%2F">A <b>declarative</b> GUI toolkit.</a>
  <a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fgithub.com%2Fslint-ui%2Fslint&amp;rut=y">GitHub - slint-ui/slint</a>
  <a class="result__snippet" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fgithub.com%2Fslint-ui%2Fslint">Open-source GUI toolkit.</a>
`;

test('result blocks are parsed', () => {
  const results = tools._test.parseResults(SAMPLE, 5);
  assert.equal(results.length, 2);
  assert.equal(results[0].title, 'Slint & Rust');
  assert.equal(results[0].url, 'https://slint.dev/');
  assert.equal(results[0].snippet, 'A declarative GUI toolkit.');
  assert.equal(results[1].url, 'https://github.com/slint-ui/slint');
});

test('html entities are decoded', () => {
  assert.equal(tools._test.decodeEntities('a &amp; b &#39;c&#39;'), "a & b 'c'");
  assert.equal(tools._test.decodeEntities('a&mdash;b'), 'a—b');
});

test('ddg redirect urls are unwrapped', () => {
  const href = '//duckduckgo.com/l/?uddg=https%3A%2F%2Fslint.dev%2F&amp;rut=x';
  assert.equal(tools._test.decodeDdgUrl(href), 'https://slint.dev/');
});

test('definitions expose one websearch and one read tool', () => {
  const defs = tools.definitions();
  const names = defs.map((def) => def.function.name);
  assert.equal(defs[0].type, 'function');
  assert.ok(names.includes('websearch'));
  assert.ok(names.includes('read'));
  assert.ok(!names.includes('read_file'), 'read_file is merged into read');
  assert.ok(!names.includes('web_search'), 'web_search alias is not exposed');
  assert.equal(
    names.filter((name) => name === 'websearch' || name === 'web_search').length,
    1
  );
});

test('read returns LINE#ID anchors and supports paging', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yah-read-'));
  const file = path.join(dir, 'sample.txt');
  fs.writeFileSync(file, 'alpha\nbeta\ngamma\n');
  try {
    const full = await tools.execute(
      'read',
      JSON.stringify({ path: file })
    );
    assert.match(full, /1#[A-Z0-9]+\|alpha/);
    assert.match(full, /2#[A-Z0-9]+\|beta/);
    assert.match(full, /3#[A-Z0-9]+\|gamma/);

    const page = await tools.execute(
      'read',
      JSON.stringify({ path: file, offset: 2, limit: 1 })
    );
    assert.match(page, /2#[A-Z0-9]+\|beta/);
    assert.doesNotMatch(page, /1#[A-Z0-9]+\|alpha/);
    assert.match(page, /offset=3/);

    const binary = path.join(dir, 'binary.dat');
    fs.writeFileSync(binary, Buffer.from([0, 1, 2, 3]));
    assert.match(
      await tools.execute('read', JSON.stringify({ path: binary })),
      /binary file/
    );

    assert.match(
      await tools.execute(
        'read',
        JSON.stringify({ path: path.join(dir, 'missing.txt') })
      ),
      /tool error/
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('allowedTools maps the legacy web_search alias to websearch', () => {
  const defs = tools.definitions({ allowedTools: ['web_search'] });
  assert.deepEqual(
    defs.map((def) => def.function.name),
    ['websearch']
  );
});

test('merged catalog includes OMO-priority and OpenCode tools', () => {
  const defs = tools.definitions();
  const names = new Set(defs.map((def) => def.function.name));
  for (const name of [
    'read',
    'write',
    'edit',
    'glob',
    'grep',
    'shell',
    'webfetch',
    'monitor_start',
    'background_start',
    'background_list',
    'background_stop',
  ]) {
    assert.ok(names.has(name), `${name} is exposed`);
  }
  assert.equal(
    defs.find((def) => def.function.name === 'edit').function.description.includes(
      'LINE#ID'
    ),
    true
  );
});

test('read and edit use LINE#ID hashline anchors', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yah-hashline-'));
  const file = path.join(dir, 'sample.txt');
  fs.writeFileSync(file, 'alpha\nbeta\ngamma\n');
  try {
    const readOut = await tools.execute('read', JSON.stringify({ path: file }));
    assert.match(readOut, /1#[ZPMQVRWSNKTXJBYH]{2}\|alpha/);
    const betaLine = readOut
      .split(/\r?\n/)
      .find((line) => line.includes('|beta'));
    assert.ok(betaLine, 'beta line is tagged');
    const anchor = betaLine.split('|')[0];
    const edited = await tools.execute(
      'edit',
      JSON.stringify({
        filePath: file,
        edits: [{ op: 'replace', pos: anchor, lines: ['BETA'] }],
      })
    );
    assert.match(edited, /Updated/);
    assert.equal(fs.readFileSync(file, 'utf8'), 'alpha\nBETA\ngamma\n');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('glob and grep search the filesystem', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yah-search-'));
  const file = path.join(dir, 'needle.txt');
  fs.writeFileSync(file, 'alpha\nneedle here\ngamma\n');
  try {
    const glob = await tools.execute(
      'glob',
      JSON.stringify({ pattern: '*.txt', path: dir })
    );
    assert.match(glob, /needle\.txt/);
    const grep = await tools.execute(
      'grep',
      JSON.stringify({ pattern: 'needle', path: dir, output_mode: 'content' })
    );
    assert.match(grep, /needle/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('file tools require approval outside project directories', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yah-guard-tools-'));
  const inside = path.join(dir, 'inside.txt');
  const outside = path.join(os.tmpdir(), 'yah-guard-outside.txt');
  fs.writeFileSync(inside, 'inside');
  const context = {
    enforceProjectRoots: true,
    allowedDirs: [dir],
    approve: async () => false,
  };
  try {
    const allowedRead = await tools.execute(
      'read',
      JSON.stringify({ path: inside }),
      context
    );
    assert.match(allowedRead, /inside/);
    const deniedRead = await tools.execute(
      'read',
      JSON.stringify({ path: outside }),
      context
    );
    assert.match(deniedRead, /User denied access/);
    const allowedWrite = await tools.execute(
      'write',
      JSON.stringify({ path: inside, content: 'ok' }),
      context
    );
    assert.match(allowedWrite, /Wrote/);
    const deniedWrite = await tools.execute(
      'write',
      JSON.stringify({ path: outside, content: 'x' }),
      context
    );
    assert.match(deniedWrite, /User denied access/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outside, { force: true });
  }
});

test('shell runs a command', async () => {
  const out = await tools.execute(
    'shell',
    JSON.stringify({ command: 'echo yah-tools' })
  );
  assert.match(out, /yah-tools/);
});

test('interactive_bash is merged into shell', async () => {
  const names = tools.definitions().map((item) => item.function.name);
  assert.ok(names.includes('shell'));
  assert.ok(!names.includes('interactive_bash'));
  const out = await tools.execute(
    'interactive_bash',
    JSON.stringify({ command: 'echo yah-alias' })
  );
  assert.match(out, /yah-alias/);
});

test('double-encoded tool arguments are unwrapped', async () => {
  const raw = JSON.stringify({
    arguments: JSON.stringify({ command: 'echo yah-nested' }),
  });
  assert.deepEqual(tools._test.parseToolArguments(raw).value, {
    command: 'echo yah-nested',
  });
  const out = await tools.execute('shell', raw);
  assert.match(out, /yah-nested/);

  const deep = JSON.stringify({
    arguments: JSON.stringify({
      arguments: JSON.stringify({ command: 'echo yah-deep' }),
    }),
  });
  assert.deepEqual(tools._test.parseToolArguments(deep).value, {
    command: 'echo yah-deep',
  });
  const deepOut = await tools.execute('shell', deep);
  assert.match(deepOut, /yah-deep/);

  const triple = JSON.stringify({
    arguments: JSON.stringify(
      JSON.stringify({ command: 'echo yah-triple' })
    ),
  });
  assert.deepEqual(tools._test.parseToolArguments(triple).value, {
    command: 'echo yah-triple',
  });
  const tripleOut = await tools.execute('shell', triple);
  assert.match(tripleOut, /yah-triple/);

  const quoted = JSON.stringify(
    JSON.stringify({ command: 'echo yah-quoted' })
  );
  const trailing = JSON.stringify({ arguments: `${quoted}}` });
  assert.deepEqual(tools._test.parseToolArguments(trailing).value, {
    command: 'echo yah-quoted',
  });
  const trailingOut = await tools.execute('shell', trailing);
  assert.match(trailingOut, /yah-quoted/);

  const badEscape = JSON.stringify({
    arguments: '{"command":"echo C:\\.txt"}',
  });
  assert.deepEqual(tools._test.parseToolArguments(badEscape).value, {
    command: 'echo C:\\.txt',
  });
  const badEscapeOut = await tools.execute('shell', badEscape);
  assert.match(badEscapeOut, /C:\\\.txt/);

  const withSibling = JSON.stringify({
    arguments: quoted,
    timeout: 60000,
  });
  assert.deepEqual(tools._test.parseToolArguments(withSibling).value, {
    command: 'echo yah-quoted',
    timeout: 60000,
  });
  assert.equal(
    tools.normalizeArguments(withSibling),
    '{"command":"echo yah-quoted","timeout":60000}'
  );

  const broken = tools._test.parseToolArguments(
    JSON.stringify({ arguments: 'not-json' })
  );
  assert.match(broken.error, /nested tool arguments/);

  assert.equal(
    tools.normalizeArguments(
      JSON.stringify({ arguments: JSON.stringify({ command: 'echo yah' }) })
    ),
    '{"command":"echo yah"}'
  );
  assert.equal(
    tools.normalizeArguments(trailing),
    '{"command":"echo yah-quoted"}'
  );
});

test('status label is short and readable', () => {
  assert.equal(
    tools.statusLabel('web_search', '{"query":"rust slint"}'),
    'web_search: rust slint'
  );
});

test('unknown tools fail as strings', async () => {
  const out = await tools.execute('nope', '{}');
  assert.match(out, /unknown tool/);
});

test(
  'live search returns results',
  { skip: process.env.LIVE_SEARCH !== '1' },
  async () => {
    const out = await tools.execute(
      'web_search',
      '{"query":"rust slint","max_results":3}'
    );
    assert.doesNotMatch(out, /tool error/);
    assert.match(out, /http/);
  }
);
