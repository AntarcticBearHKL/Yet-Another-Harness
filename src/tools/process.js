'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { guardPath } = require('./guard');

const MAX_OUTPUT = 200_000;
const DEFAULT_TIMEOUT = 120_000;
let sequence = 0;
const jobs = new Map();
const JOB_RUNNER = path.join(
  __dirname,
  '..',
  '..',
  'bin',
  'yah-job-runner.exe'
);
const BACKGROUND_STATE = process.env.APPDATA
  ? path.join(process.env.APPDATA, 'yah', 'backgrounds.json')
  : path.join(process.cwd(), '.yah', 'backgrounds.json');

function pidAlive(pid) {
  const value = Number(pid);
  if (!Number.isInteger(value) || value <= 0) return false;
  try {
    process.kill(value, 0);
    return true;
  } catch {
    return false;
  }
}

function readBackgroundState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(BACKGROUND_STATE, 'utf8'));
    return Array.isArray(parsed?.jobs) ? parsed.jobs : [];
  } catch {
    return [];
  }
}

function writeBackgroundState() {
  try {
    const records = [...jobs.values()]
      .filter((job) => job.projectId)
      .map((job) => ({
        id: job.id,
        projectId: job.projectId,
        creatorSessionId: job.creatorSessionId,
        creatorTitle: job.creatorTitle,
        creatorRole: job.creatorRole,
        note: job.note,
        command: job.command,
        cwd: job.cwd,
        status: job.status,
        pid: job.pid || job.child?.pid || null,
        adopted: job.adopted === true,
        port: job.port || null,
        logFile: job.logFile || '',
        startedAt: job.startedAt,
        endedAt: job.endedAt || null,
        exitCode: job.exitCode,
      }));
    fs.mkdirSync(path.dirname(BACKGROUND_STATE), { recursive: true });
    const temporary = `${BACKGROUND_STATE}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify({ jobs: records }, null, 2));
    fs.renameSync(temporary, BACKGROUND_STATE);
  } catch {
    /* background state is best effort */
  }
}

function shellCommand(command) {
  if (process.platform === 'win32') {
    return {
      file: process.env.ComSpec || 'cmd.exe',
      args: ['/d', '/s', '/c', command],
    };
  }
  return {
    file: process.env.SHELL || '/bin/sh',
    args: ['-lc', command],
  };
}

function killProcessTree(child) {
  if (!child?.pid) return;
  if (process.platform === 'win32') {
    try {
      const result = spawnSync(
        'taskkill',
        ['/pid', String(child.pid), '/t', '/f'],
        { windowsHide: true, stdio: 'ignore' }
      );
      if (result.status === 0) return;
    } catch {
      /* fall back to child.kill */
    }
  }
  try {
    child.kill();
  } catch {
    /* ignore */
  }
}

function appendOutput(job, chunk, channel) {
  const text = chunk.toString();
  if (channel === 'stderr') job.stderr += text;
  else job.output += text;
  if (job.output.length + job.stderr.length > MAX_OUTPUT) {
    job.truncated = true;
    job.output = job.output.slice(0, MAX_OUTPUT);
    job.stderr = job.stderr.slice(0, MAX_OUTPUT);
  }
}

function settleJob(job, status, exitCode = null) {
  if (!job || job.settled) return;
  job.settled = true;
  job.status = status;
  job.exitCode = exitCode;
  job.endedAt = Date.now();
  if (job.timer) {
    clearTimeout(job.timer);
    job.timer = null;
  }
  if (job.projectId) {
    jobs.delete(job.id);
    writeBackgroundState();
  }
}

function startJob(command, options = {}) {
  const id = `bg-${Date.now().toString(36)}-${(sequence += 1).toString(36)}`;
  const cwd = options.cwd || process.cwd();
  const contained =
    options.contained === true &&
    process.platform === 'win32' &&
    fs.existsSync(JOB_RUNNER);
  const shell = contained
    ? {
        file: JOB_RUNNER,
        args: [
          '--cwd',
          cwd,
          '--command-base64',
          Buffer.from(command, 'utf8').toString('base64'),
        ],
      }
    : shellCommand(command);
  const spawnOptions = {
    cwd,
    windowsHide: true,
    env: process.env,
  };
  if (options.contained === true && process.platform !== 'win32') {
    spawnOptions.detached = true;
  }
  const persistent = Boolean(options.projectId) && options.capture !== true;
  let logFile = '';
  let logDescriptor = null;
  if (persistent) {
    logFile = path.join(
      path.dirname(BACKGROUND_STATE),
      'logs',
      `${id}.log`
    );
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    logDescriptor = fs.openSync(logFile, 'a');
    spawnOptions.detached = true;
    spawnOptions.stdio = ['ignore', logDescriptor, logDescriptor];
  }
  const child = spawn(shell.file, shell.args, spawnOptions);
  if (logDescriptor !== null) {
    try {
      fs.closeSync(logDescriptor);
    } catch {
      /* child keeps its own handle */
    }
  }
  const capture = options.capture === true;
  const job = {
    id,
    command,
    cwd,
    projectId: options.projectId ? String(options.projectId) : null,
    creatorSessionId: options.creatorSessionId
      ? String(options.creatorSessionId)
      : null,
    creatorTitle: String(options.creatorTitle || '').trim(),
    creatorRole: String(options.creatorRole || '').trim(),
    note: String(options.note || '').trim(),
    status: 'running',
    output: '',
    stderr: '',
    exitCode: null,
    startedAt: Date.now(),
    endedAt: null,
    truncated: false,
    settled: false,
    child,
    pid: child.pid,
    adopted: false,
    logFile,
    timer: null,
  };
  if (capture) {
    child.stdout.on('data', (chunk) => appendOutput(job, chunk, 'stdout'));
    child.stderr.on('data', (chunk) => appendOutput(job, chunk, 'stderr'));
  } else {
    child.stdout?.resume();
    child.stderr?.resume();
  }
  child.on('error', (error) => {
    if (capture) job.stderr += `\n${error.message}`;
    settleJob(job, 'error');
  });
  child.on('close', (code) => {
    if (options.contained === true && process.platform !== 'win32') {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        /* process group already gone */
      }
    }
    settleJob(job, code === 0 ? 'done' : 'error', code);
  });
  if (options.timeout !== 0) {
    const timeout = Math.max(
      1000,
      Math.min(30 * 60_000, Number(options.timeout) || DEFAULT_TIMEOUT)
    );
    job.timer = setTimeout(() => {
      if (job.settled) return;
      killProcessTree(child);
      settleJob(job, 'timeout');
    }, timeout);
  }
  jobs.set(id, job);
  if (job.projectId) writeBackgroundState();
  return job;
}

function jobSummary(job) {
  if (!job) return null;
  return {
    id: job.id,
    projectId: job.projectId,
    creatorSessionId: job.creatorSessionId,
    creatorTitle: job.creatorTitle,
    creatorRole: job.creatorRole,
    note: job.note,
    command: job.command,
    cwd: job.cwd,
    status: job.status,
    running: job.status === 'running',
    adopted: job.adopted === true,
    pid: job.pid || job.child?.pid || null,
    port: job.port || null,
    logFile: job.logFile || '',
    startedAt: job.startedAt,
    endedAt: job.endedAt,
  };
}

function listJobs(projectId = '') {
  const id = String(projectId || '').trim();
  const all = [...jobs.values()].sort(
    (left, right) => left.startedAt - right.startedAt
  );
  const scoped = id
    ? all.filter((job) => job.projectId === id)
    : all;
  let changed = false;
  for (const job of [...scoped]) {
    if (
      job.status === 'running' &&
      job.pid &&
      !pidAlive(job.pid)
    ) {
      jobs.delete(job.id);
      changed = true;
    }
  }
  if (changed) writeBackgroundState();
  return scoped
    .filter((job) => jobs.has(job.id))
    .map(jobSummary);
}

function findJob(id, projectId = '') {
  const job = jobs.get(String(id || ''));
  if (!job) return null;
  const project = String(projectId || '').trim();
  if (project && job.projectId !== project) return null;
  return job;
}

function canStopJob(job, context = null) {
  if (!job || !context) return false;
  const projectId = String(context.projectId || '').trim();
  if (projectId && job.projectId && job.projectId !== projectId) return false;
  return (
    job.creatorSessionId === String(context.sessionId || '') ||
    context.nodeRole === 'manager'
  );
}

function cancelJob(id, projectId = '') {
  const job = findJob(id, projectId);
  if (!job) return null;
  if (job.status === 'running') {
    killProcessTree(job.child || { pid: job.pid });
    settleJob(job, 'cancelled');
  }
  return job;
}

function forgetJobsForProject(projectId) {
  const id = String(projectId || '').trim();
  if (!id) return 0;
  let removed = 0;
  for (const [jobId, job] of [...jobs.entries()]) {
    if (job.projectId !== id) continue;
    if (job.status === 'running') cancelJob(jobId, id);
    jobs.delete(jobId);
    removed += 1;
  }
  writeBackgroundState();
  return removed;
}

function renderJob(job) {
  const parts = [
    `id: ${job.id}`,
    `status: ${job.status}`,
  ];
  if (job.note) parts.push(`note: ${job.note}`);
  parts.push(
    `command: ${job.command}`,
    `cwd: ${job.cwd}`,
    `exit: ${job.exitCode === null ? '-' : job.exitCode}`
  );
  if (job.output.trim()) parts.push(`--- stdout ---\n${job.output.trimEnd()}`);
  if (job.stderr.trim()) parts.push(`--- stderr ---\n${job.stderr.trimEnd()}`);
  if (job.truncated) parts.push('(output truncated)');
  return parts.join('\n');
}

function backgroundProjectId(context = null) {
  return String(context?.projectId || '').trim();
}

function startBackgroundJob(command, options = {}, context = null) {
  return startJob(command, {
    cwd: options.cwd,
    note: options.note,
    projectId: backgroundProjectId(context),
    creatorSessionId: context?.sessionId,
    creatorTitle: context?.sessionTitle,
    creatorRole: context?.nodeRole,
    capture: false,
    timeout: 0,
  });
}

async function backgroundStart(args, context = null) {
  const command = String(args.command || '').trim();
  if (!command) return 'tool error: background_start requires "command"';
  const note = String(args.note || '').trim();
  if (!note) return 'tool error: background_start requires "note"';
  const projectId = backgroundProjectId(context);
  if (!projectId) {
    return 'tool error: background_start requires a project (no project in this conversation)';
  }
  const cwd = args.workdir
    ? path.resolve(String(args.workdir))
    : context?.allowedDirs?.[0] || process.cwd();
  if (args.workdir) {
    await guardPath(cwd, context, { tool: 'background_start' });
  }
  const job = startBackgroundJob(
    command,
    { cwd, note },
    context
  );
  return [
    `Started background task ${job.id}`,
    `note: ${job.note}`,
    'status: running',
    'It runs as a sustained service; use background_stop to stop it.',
  ].join('\n');
}

async function backgroundAdopt(args, context = null) {
  const pid = Number(args.pid || args.processId);
  if (!Number.isInteger(pid) || pid <= 0) {
    return 'tool error: background_adopt requires a numeric "pid"';
  }
  const note = String(args.note || '').trim();
  if (!note) return 'tool error: background_adopt requires "note"';
  const projectId = backgroundProjectId(context);
  if (!projectId) {
    return 'tool error: background_adopt requires a project (no project in this conversation)';
  }
  if (!pidAlive(pid)) {
    return `tool error: process ${pid} is not running`;
  }
  const existing = [...jobs.values()].find(
    (job) => job.projectId === projectId && job.pid === pid
  );
  if (existing) {
    return [
      `Background task already adopted: ${existing.id}`,
      `pid: ${existing.pid}`,
      `note: ${existing.note}`,
      `status: ${existing.status}`,
    ].join('\n');
  }
  const cwd = args.workdir
    ? path.resolve(String(args.workdir))
    : '';
  if (args.workdir) {
    await guardPath(cwd, context, { tool: 'background_adopt' });
  }
  const job = {
    id: `bg-${Date.now().toString(36)}-${(sequence += 1).toString(36)}`,
    command: String(args.command || '').trim(),
    cwd,
    projectId,
    creatorSessionId: context?.sessionId
      ? String(context.sessionId)
      : null,
    creatorTitle: String(context?.sessionTitle || '').trim(),
    creatorRole: String(context?.nodeRole || '').trim(),
    note,
    status: 'running',
    output: '',
    stderr: '',
    exitCode: null,
    startedAt: Date.now(),
    endedAt: null,
    truncated: false,
    settled: false,
    child: null,
    pid,
    adopted: true,
    port: Number(args.port) || null,
    timer: null,
  };
  jobs.set(job.id, job);
  writeBackgroundState();
  return [
    `Adopted background task ${job.id}`,
    `pid: ${job.pid}`,
    `note: ${job.note}`,
    `status: running`,
    'It is now managed by YAH; use background_stop to stop it.',
  ].join('\n');
}

function backgroundList(args = {}, context = null) {
  const projectId = backgroundProjectId(context);
  if (!projectId) return 'tool error: no project in this conversation';
  const list = listJobs(projectId);
  if (list.length === 0) return 'No background tasks.';
  return list
    .map(
      (job) =>
        `${job.id}  ${job.running ? 'running' : 'stopped'}  ${
          job.note || '(no note)'
        }  creator=${job.creatorTitle || job.creatorSessionId || '-'}  pid=${
          job.pid || '-'
        }${job.adopted ? '  adopted' : ''}  ${job.command || ''}`
    )
    .join('\n');
}

function backgroundStop(args = {}, context = null) {
  const id = String(args.id || args.taskId || '').trim();
  if (!id) return 'tool error: background_stop requires "id"';
  const projectId = backgroundProjectId(context);
  if (!projectId) return 'tool error: no project in this conversation';
  const job = findJob(id, projectId);
  if (!job) return `tool error: no background task "${id}"`;
  if (!canStopJob(job, context)) {
    return 'tool error: only the creator or a manager can stop this background task';
  }
  if (job.status !== 'running') {
    return `Background task ${id} is already stopped.`;
  }
  cancelJob(id, projectId);
  return `Stopped background task ${id}${job.note ? ` (${job.note})` : ''}.`;
}

async function shellTool(args, context = null) {
  const command = String(args.command || '').trim();
  if (!command) return 'tool error: shell requires "command"';
  const cwd = args.workdir
    ? String(args.workdir)
    : context?.allowedDirs?.[0] || process.cwd();
  if (args.background === true) {
    return 'tool error: shell is for finite commands; use background_start for long-running services';
  }
  const job = startJob(command, {
    cwd,
    timeout: args.timeout,
    capture: true,
    contained: true,
  });
  await new Promise((resolve) => {
    if (job.status !== 'running') {
      resolve();
      return;
    }
    const check = setInterval(() => {
      if (job.status !== 'running') {
        clearInterval(check);
        resolve();
      }
    }, 50);
  });
  return renderJob(job);
}

function loadBackgroundState() {
  let changed = false;
  for (const record of readBackgroundState()) {
    if (!record?.id) {
      changed = true;
      continue;
    }
    const alive =
      record.status === 'running' && pidAlive(record.pid);
    if (!alive) {
      changed = true;
      continue;
    }
    jobs.set(record.id, {
      id: record.id,
      command: String(record.command || ''),
      cwd: String(record.cwd || ''),
      projectId: String(record.projectId || ''),
      creatorSessionId: record.creatorSessionId || null,
      creatorTitle: String(record.creatorTitle || ''),
      creatorRole: String(record.creatorRole || ''),
      note: String(record.note || ''),
      status: 'running',
      output: '',
      stderr: '',
      exitCode: null,
      startedAt: Number(record.startedAt) || Date.now(),
      endedAt: null,
      truncated: false,
      settled: false,
      child: null,
      pid: Number(record.pid) || null,
      adopted: record.adopted === true,
      port: Number(record.port) || null,
      logFile: String(record.logFile || ''),
      timer: null,
    });
  }
  if (changed) writeBackgroundState();
}

loadBackgroundState();

module.exports = {
  shellTool,
  backgroundStart,
  backgroundList,
  backgroundStop,
  backgroundAdopt,
  listJobs,
  cancelJob,
  forgetJobsForProject,
  jobSummary,
};
