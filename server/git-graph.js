'use strict';

const { execFileSync } = require('node:child_process');

const SEP = '\u001f';
const LOG_LIMIT = 300;
const MAINLINE_LIMIT = 240;
const SIDE_LIMIT = 40;

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 20000,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
}

function findRepository(directories) {
  for (const directory of directories || []) {
    try {
      const root = String(
        git(directory, ['rev-parse', '--show-toplevel'])
      ).trim();
      if (root) return root;
    } catch {
      /* try the next project directory */
    }
  }
  return '';
}

function shortHash(hash) {
  return String(hash || '').slice(0, 7);
}

function quote(value) {
  return JSON.stringify(String(value || ''));
}

function parseDecoration(value) {
  return String(value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => {
      if (item.startsWith('HEAD -> ')) return item.slice('HEAD -> '.length);
      if (item.startsWith('tag: ')) return item.slice('tag: '.length);
      return item;
    });
}

function readBranches(root) {
  const raw = git(root, [
    'branch',
    '--format=%(refname:short)\t%(objectname)\t%(HEAD)\t%(upstream:short)',
  ]);
  return String(raw)
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [name, hash, head, upstream] = line.split('\t');
      return {
        name: name || '',
        hash: hash || '',
        current: String(head || '').trim() === '*',
        upstream: upstream || '',
      };
    })
    .filter((branch) => branch.name);
}

function readTags(root) {
  try {
    const raw = git(root, [
      'tag',
      '--list',
      '--format=%(refname:short)\t%(objectname)',
    ]);
    return String(raw)
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [name, hash] = line.split('\t');
        return { name: name || '', hash: hash || '' };
      })
      .filter((tag) => tag.name);
  } catch {
    return [];
  }
}

function readCommits(root) {
  const raw = git(root, [
    'log',
    '--all',
    '--date-order',
    '-n',
    String(LOG_LIMIT),
    '--pretty=format:%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s%x1f%D',
  ]);
  return String(raw)
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [hash, parents, author, email, at, subject, decoration] =
        line.split(SEP);
      return {
        hash: hash || '',
        short: shortHash(hash),
        parents: parents ? parents.split(' ').filter(Boolean) : [],
        author: author || '',
        email: email || '',
        timestamp: Number(at) * 1000 || 0,
        subject: subject || '',
        refs: parseDecoration(decoration),
      };
    })
    .filter((commit) => commit.hash);
}

function readMainline(root, head) {
  const raw = git(root, [
    'rev-list',
    '--first-parent',
    `--max-count=${MAINLINE_LIMIT}`,
    head,
  ]);
  return String(raw)
    .split(/\r?\n/)
    .filter(Boolean)
    .reverse();
}

function readSideCommits(root, sideHash, firstParentHash) {
  try {
    const raw = git(root, [
      'rev-list',
      '--first-parent',
      '--reverse',
      `--max-count=${SIDE_LIMIT}`,
      sideHash,
      `^${firstParentHash}`,
    ]);
    return String(raw).split(/\r?\n/).filter(Boolean);
  } catch {
    return [];
  }
}

function branchAlias(name, hash, used) {
  let alias = String(name || '').replace(/^yah\//i, '');
  const ticket = alias.match(/t-\d{3,4}/i);
  if (ticket) {
    alias = ticket[0].toUpperCase();
  } else {
    alias = alias.replace(/[-_]+/g, ' ').trim();
    if (alias.length > 28) alias = `${alias.slice(0, 27)}…`;
  }
  if (!alias) alias = `side-${shortHash(hash)}`;
  let candidate = alias;
  let index = 2;
  while (used.has(candidate)) {
    candidate = `${alias} ${index}`;
    index += 1;
  }
  used.add(candidate);
  return candidate;
}

function buildMermaid({
  root,
  mainBranch,
  mainline,
  commitsByHash,
  branches,
  tags,
}) {
  const usedNames = new Set([mainBranch]);
  const created = new Set([mainBranch]);
  const aliases = new Map();
  const tagsByHash = new Map();
  for (const tag of tags) {
    if (tag.hash && tag.name) tagsByHash.set(tag.hash, tag.name);
  }
  const mergeSide = (hash) => {
    const commit = commitsByHash.get(hash);
    if (!commit || commit.parents.length < 2) return null;
    const sideHash = commit.parents[1];
    const branch =
      branches.find((item) => item.hash === sideHash && !item.current) ||
      branches.find((item) => item.hash === sideHash) ||
      null;
    const fullName = branch?.name || `side-${shortHash(sideHash)}`;
    if (!aliases.has(sideHash)) {
      aliases.set(sideHash, branchAlias(fullName, sideHash, usedNames));
    }
    return {
      alias: aliases.get(sideHash),
      hash: sideHash,
      commits: readSideCommits(root, sideHash, commit.parents[0]),
    };
  };

  const lines = [
    '---',
    'config:',
    '  theme: base',
    '  gitGraph:',
    `    mainBranchName: ${quote(mainBranch)}`,
    '    parallelCommits: true',
    '    rotateCommitLabel: false',
    '    showCommitLabel: true',
    '  themeVariables:',
    '    git0: "#b96f3d"',
    '    git1: "#3d6b8c"',
    '    git2: "#3f7358"',
    '    git3: "#6b5a8c"',
    '    git4: "#a07a2c"',
    '    git5: "#8c3d4a"',
    '    git6: "#5a6b7a"',
    '    git7: "#7a5a3d"',
    '    commitLabelColor: "#6c5a4b"',
    '    commitLabelBackground: "#f7f0e7"',
    '---',
    'gitGraph TB:',
  ];

  for (const hash of mainline) {
    const commit = commitsByHash.get(hash);
    if (!commit) continue;
    const side = mergeSide(hash);
    if (side && side.commits.length > 0) {
      if (!created.has(side.alias)) {
        lines.push(`  branch ${quote(side.alias)}`);
        created.add(side.alias);
      } else {
        lines.push(`  checkout ${quote(side.alias)}`);
      }
      for (const sideCommit of side.commits) {
        lines.push(`  commit id:${quote(shortHash(sideCommit))}`);
      }
      lines.push(`  checkout ${quote(mainBranch)}`);
      const mergeTag = tagsByHash.get(hash);
      lines.push(
        `  merge ${quote(side.alias)} id:${quote(shortHash(hash))}${
          mergeTag ? ` tag:${quote(mergeTag)}` : ''
        }`
      );
    } else {
      const tag = tagsByHash.get(hash);
      const attributes = [
        `id:${quote(shortHash(hash))}`,
        tag ? `tag:${quote(tag)}` : '',
      ]
        .filter(Boolean)
        .join(' ');
      lines.push(`  commit ${attributes}`);
    }
  }
  return lines.join('\n');
}

function readGitGraph(directories) {
  const root = findRepository(directories);
  if (!root) {
    return {
      ok: true,
      repository: null,
      message: '当前项目目录不是 Git 仓库',
      branches: [],
      tags: [],
      commits: [],
    };
  }
  let currentBranch = '';
  let head = '';
  try {
    currentBranch = String(
      git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])
    ).trim();
    head = String(git(root, ['rev-parse', 'HEAD'])).trim();
  } catch {
    return {
      ok: true,
      repository: root,
      message: '仓库还没有提交',
      branches: [],
      tags: [],
      commits: [],
    };
  }
  if (!currentBranch || currentBranch === 'HEAD') currentBranch = 'main';
  const branches = readBranches(root);
  const tags = readTags(root);
  const commits = readCommits(root);
  const commitsByHash = new Map(
    commits.map((commit) => [commit.hash, commit])
  );
  const mainline = readMainline(root, head);
  let dirty = false;
  try {
    dirty = Boolean(String(git(root, ['status', '--porcelain'])).trim());
  } catch {
    /* ignore status errors */
  }
  const mermaid = buildMermaid({
    root,
    mainBranch: currentBranch,
    mainline,
    commitsByHash,
    branches,
    tags,
  });
  return {
    ok: true,
    repository: root,
    currentBranch,
    head,
    shortHead: shortHash(head),
    dirty,
    branches,
    tags,
    commits,
    mainlineSize: mainline.length,
    truncated: commits.length >= LOG_LIMIT,
    mermaid,
  };
}

module.exports = { readGitGraph };
