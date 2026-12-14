'use strict';

// Merged tool catalog: OpenCode built-ins + oh-my-opencode (OMO) tools.
// For overlapping names OMO wins (glob, grep, edit, skill), per OMO's registry.

function fn(name, description, properties = {}, required = []) {
  return {
    type: 'function',
    function: {
      name,
      description,
      parameters: {
        type: 'object',
        properties,
        ...(required.length ? { required } : {}),
      },
    },
  };
}

const str = (description) => ({ type: 'string', description });
const num = (description) => ({ type: 'number', description });
const bool = (description) => ({ type: 'boolean', description });
const obj = (description) => ({ type: 'object', description });
const arr = (description, items) => ({
  type: 'array',
  description,
  ...(items ? { items } : {}),
});

const READ = fn(
  'read',
  'Read a text file or directory. Text lines are prefixed with LINE#ID|content for hashline edits. Use offset and limit for large files.',
  {
    path: str('File or directory to read'),
    offset: num('1-based line or directory entry to start from'),
    limit: num('Maximum lines or entries (default 2000)'),
  },
  ['path']
);

const WRITE = fn(
  'write',
  'Write a UTF-8 text file, creating parent directories as needed.',
  {
    path: str('Absolute path, or a path relative to the working directory'),
    content: str('Content to write to the file'),
  },
  ['path', 'content']
);

const EDIT = fn(
  'edit',
  'Edit files using LINE#ID anchors from read output for precise, safe modifications. ' +
    'Each read line is "LINE#ID|content". Copy tags exactly. One call can batch edits for one file; ' +
    'all anchors reference the original file state and are applied bottom-up. ' +
    'replace removes pos..end and inserts lines; append/prepend insert after/before an anchor; ' +
    'no anchors mean EOF/BOF. lines:null or [] deletes with replace. ' +
    'For simple edits, path + oldString + newString also works.',
  {
    filePath: str('Absolute path to the file to edit'),
    delete: bool('Delete the file instead of editing'),
    rename: str('Rename the file after edits'),
    edits: arr('Hashline edit operations', {
      type: 'object',
      properties: {
        op: { type: 'string', enum: ['replace', 'append', 'prepend'] },
        pos: str('Primary anchor in LINE#ID format'),
        end: str('Range end anchor in LINE#ID format'),
        lines: {
          anyOf: [arr('Replacement lines'), str('Newline-delimited replacement text'), { type: 'null' }],
        },
      },
      required: ['op', 'lines'],
    }),
    path: str('Simple-edit path (legacy)'),
    oldString: str('Exact text to find (simple edit)'),
    newString: str('Replacement text (simple edit)'),
    replaceAll: bool('Replace all occurrences (simple edit)'),
  }
);

const GLOB = fn(
  'glob',
  'Fast file pattern matching tool with safety limits (60s timeout, 100 file limit). ' +
    'Supports glob patterns like "**/*.js" or "src/**/*.ts". Returns matching file paths sorted by modification time.',
  {
    pattern: str('The glob pattern to match files against'),
    path: str('Directory to search in; defaults to the working directory'),
    hidden: bool('Include hidden files and directories'),
    limit: num('Maximum number of files (default 100)'),
  },
  ['pattern']
);

const GREP = fn(
  'grep',
  'Fast content search tool with safety limits (60s timeout, 256KB output). ' +
    'Searches file contents using regular expressions. Filter files with include (e.g. "*.js", "*.{ts,tsx}"). ' +
    'Output modes: content, files_with_matches (default), count.',
  {
    pattern: str('The regex pattern to search for in file contents'),
    include: str('File pattern to include (e.g. "*.js")'),
    path: str('Directory to search; defaults to the working directory'),
    output_mode: { type: 'string', enum: ['content', 'files_with_matches', 'count'] },
    head_limit: num('Limit output to the first N entries; 0 means no limit'),
  },
  ['pattern']
);

const SHELL = fn(
  'shell',
  'Execute a finite shell command and return stdout, stderr, and exit code. The command runs in an isolated process job: when it ends, any process it left behind is terminated. Long-running servers, watchers and services must use background_start instead. Supports workdir and timeout.',
  {
    command: str('Shell command string to execute'),
    workdir: str('Working directory'),
    timeout: num('Timeout in milliseconds (default 120000, 0 disables)'),
  },
  ['command']
);

const WEBFETCH = fn(
  'webfetch',
  'Fetch content from an HTTP or HTTPS URL and return it as text, markdown, or HTML. Markdown is the default.',
  {
    url: str('The HTTP or HTTPS URL to fetch'),
    format: { type: 'string', enum: ['text', 'markdown', 'html'] },
    timeout: num('Timeout in seconds (1-120, default 30)'),
  },
  ['url']
);

const WEBSEARCH = fn(
  'websearch',
  'Search the public web with DuckDuckGo. Use for current events, facts you are unsure about, or anything beyond training data.',
  {
    query: str("Search query, in the user's language if appropriate"),
    max_results: num('How many results to return (1-8)'),
  },
  ['query']
);

const PATCH = fn(
  'patch',
  'Apply a unified diff patch to the working tree using git apply.',
  { patchText: str('The full patch text describing add, update, and delete operations') },
  ['patchText']
);

const BACKGROUND_START = fn(
  'background_start',
  'Start a sustained project background service (dev server, watcher, npm run dev, a server that must stay up) and return immediately with its id, note and running state. The command must stay in the foreground; do not pass a launcher that daemonizes and exits, or the resulting service will not be tracked. Every call requires a short note. The service is listed in the manager project 后台 node; only its creator or a manager can stop it. For a service that is already running, use background_adopt.',
  {
    command: str('Foreground shell command to run'),
    note: str('Short note describing what this background service is for'),
    workdir: str('Working directory (defaults to the project directory)'),
  },
  ['command', 'note']
);
const BACKGROUND_LIST = fn(
  'background_list',
  "List the project's background services with id, running state, note, creator and command.",
  {}
);
const BACKGROUND_STOP = fn(
  'background_stop',
  'Stop a background service by id. Only its creator or a manager can stop it.',
  { id: str('Background service id') },
  ['id']
);
const BACKGROUND_ADOPT = fn(
  'background_adopt',
  'Adopt an already-running process as a managed background service. Use this when a server was started outside YAH or before the current YAH session. Requires the process id and a short note. The process then appears in background_list and can be stopped with background_stop.',
  {
    pid: num('Process id to adopt'),
    note: str('Short note describing what this service is for'),
    port: num('Listening port for reference, optional'),
    command: str('Command line for display/restart, optional'),
    workdir: str('Working directory for display/restart, optional'),
  },
  ['pid', 'note']
);

const HTML_VIEW = fn(
  'html_view',
  'Create an interactive HTML presentation and open it in a separate viewer window. HTML, CSS and JavaScript run, and forms, modals and same-origin assets are available. The page gets YAH cream typography by default and can use CSS variables such as --background, --surface-card, --text, --dim, --faint, --line, --accent, --accent-deep, --radius, --font and --mono.',
  {
    html: str('HTML document or fragment to display'),
    title: str('Window title; the same title reuses the same window'),
  },
  ['html']
);
const PDF_VIEW = fn(
  'pdf_view',
  'Open a separate PDF viewer window for a local PDF file. Optionally jump to a page and highlight a search query.',
  {
    path: str('PDF file path'),
    page: num('Page number to focus (1-based)'),
    query: str('Text to highlight on the page'),
    title: str('Window title'),
  },
  ['path']
);
const CODE_VIEW = fn(
  'code_view',
  'Open a separate code viewer window for a local text file. Optionally focus and highlight a line range.',
  {
    path: str('Code file path'),
    line: num('First line to focus (1-based)'),
    end_line: num('Last line to focus'),
    title: str('Window title'),
  },
  ['path']
);
const MOUSE = fn(
  'mouse',
  'Control the real Windows mouse. Coordinates are physical screen pixels. Use position to read the cursor, move to place it, click or double-click, drag from one point to another, and scroll. This operates the actual desktop, not a browser page.',
  {
    action: {
      type: 'string',
      enum: ['position', 'move', 'click', 'drag', 'scroll'],
      description: 'What to do with the mouse',
    },
    x: num('Screen X for move, click or drag start'),
    y: num('Screen Y for move, click or drag start'),
    to_x: num('Drag end X'),
    to_y: num('Drag end Y'),
    button: {
      type: 'string',
      enum: ['left', 'right', 'middle'],
      description: 'Click button (default left)',
    },
    count: num('Click count, 1-3 (default 1)'),
    duration_ms: num('Drag duration in milliseconds (default 350)'),
    delta: num('Wheel delta; positive scrolls up, negative down (default 120)'),
  },
  ['action']
);
const CHROME = fn(
  'chrome',
  'Control a real Chrome or Edge window over the DevTools Protocol, without Playwright. ' +
    'Use launch/open to start a visible Chrome with a dedicated profile and remote debugging, then ' +
    'tabs, activate, read, screenshot, click, type, press, eval, wait, console, network, devtools, ' +
    'navigate, back, forward, reload, stop, close and status. ' +
    'read extracts visible text, HTML, headings, links or form fields; click and type use real input events; ' +
    'console and network show what the page is doing; devtools opens the DevTools frontend for the active tab. ' +
    'Coordinates for click are CSS pixels in the page viewport. Chrome is visible by default; headless is optional.',
  {
    action: {
      type: 'string',
      enum: [
        'launch',
        'open',
        'tabs',
        'activate',
        'read',
        'screenshot',
        'click',
        'type',
        'press',
        'eval',
        'wait',
        'console',
        'network',
        'devtools',
        'navigate',
        'back',
        'forward',
        'reload',
        'stop',
        'close',
        'status',
      ],
      description: 'What to do',
    },
    url: str('URL to open or navigate to; accepts http(s), file, localhost:port or a bare domain'),
    tabId: str('Target tab id, id prefix, URL fragment or title fragment; defaults to the active tab'),
    selector: str('CSS selector for read, click, type, screenshot or wait'),
    text: str('Text to type, or text to wait for'),
    expression: str('JavaScript expression for eval'),
    x: num('Viewport X for click when no selector is given'),
    y: num('Viewport Y for click when no selector is given'),
    button: {
      type: 'string',
      enum: ['left', 'right', 'middle'],
      description: 'Mouse button for click (default left)',
    },
    clickCount: num('Click count 1-3 (default 1)'),
    key: str(
      'Key for press: Enter, Tab, Escape, Backspace, Delete, arrows, PageUp, PageDown, Home, End, Space, F5, F12 or a single character'
    ),
    modifiers: arr('Modifier keys for press, e.g. ["ctrl","shift"]', { type: 'string' }),
    mode: {
      type: 'string',
      enum: ['text', 'html', 'summary', 'links', 'forms'],
      description: 'What read returns (default text)',
    },
    maxChars: num('Maximum characters returned by read or eval'),
    format: {
      type: 'string',
      enum: ['png', 'jpeg'],
      description: 'Screenshot format (default png)',
    },
    quality: num('JPEG quality 1-100 (default 82)'),
    fullPage: bool('Capture the full scrollable page'),
    path: str('Screenshot output path; defaults to the project .yah/screenshots cache'),
    timeoutMs: num('Wait timeout for open, navigate or wait (default 10000 or 5000)'),
    waitFor: {
      type: 'string',
      enum: ['selector', 'text', 'url'],
      description: 'What wait should wait for',
    },
    state: {
      type: 'string',
      enum: ['attached', 'visible', 'hidden'],
      description: 'Selector state for wait (default visible)',
    },
    level: {
      type: 'string',
      enum: ['all', 'error', 'warning', 'info', 'log'],
      description: 'Console level filter',
    },
    limit: num('Maximum console entries or network requests (default 50, max 200)'),
    filter: str('Only network requests whose URL contains this text'),
    clear: bool('Clear captured console/network entries after reading, or clear the field before typing'),
    target: {
      type: 'string',
      enum: ['tab', 'browser'],
      description: 'What close should close (default tab)',
    },
    newWindow: bool('Open a new window instead of a new tab'),
    devtools: bool('Open DevTools for the active tab, or auto-open them when launching'),
    headless: bool('Launch Chrome headless (default false; visible Chrome is easier to debug)'),
    port: num('Remote debugging port; defaults to 9222 or the next free port'),
    profile: str('Chrome profile directory or short profile name; defaults to YAH chrome-profile'),
    channel: {
      type: 'string',
      enum: ['chrome', 'edge'],
      description: 'Browser to launch (default chrome)',
    },
    width: num('Launch window width'),
    height: num('Launch window height'),
    waitForLoad: bool('Wait for document readyState complete after open (default true)'),
    ignoreCache: bool('Reload with a cache bypass'),
    awaitPromise: bool('Await promises returned by eval (default true)'),
    waitMs: num('Milliseconds to wait after click, type or press'),
    submit: bool('Press Enter after typing'),
  },
  ['action']
);
const SYSTEM_INFO = fn(
  'systeminfo',
  'Get a compact local system snapshot as plain text: date, time, approximate location, OS, shell, project working directory with its access rule, and system language. No network.',
  {}
);
const WORKTREE_LIST = fn('worktree_list', "List the current git repository's worktrees.", {});
const WORKTREE_CREATE = fn(
  'worktree_create',
  'Create a named git worktree inside the project .yah/worktrees cache.',
  { name: str('Worktree name') },
  ['name']
);
const WORKTREE_REMOVE = fn(
  'worktree_remove',
  'Remove a git worktree.',
  { directory: str('Absolute worktree path'), force: bool('Discard modified/untracked files') },
  ['directory']
);

const REPO_DIR = str('Repository directory; defaults to the project working directory');

const GIT_STATUS = fn(
  'git_status',
  'Show the repository state: branch, upstream, ahead/behind, staged, unstaged, untracked and conflicted files.',
  { repoDir: REPO_DIR }
);
const GIT_DIFF = fn(
  'git_diff',
  'Show changes as per-file insertion/deletion stats and an optional unified patch.',
  {
    repoDir: REPO_DIR,
    staged: bool('Show staged changes (git diff --cached)'),
    rev: str('Compare against a commit or range, for example HEAD~3 or main..HEAD'),
    paths: arr('Limit the diff to these pathspecs', { type: 'string' }),
    context: num('Unified context lines (default 3, max 50)'),
    patch: bool('Include the unified patch text (default true)'),
  }
);
const GIT_LOG = fn(
  'git_log',
  'Show commit history with hash, author, date, subject and body.',
  {
    repoDir: REPO_DIR,
    limit: num('Maximum commits (default 20, max 200)'),
    rev: str('Revision or range to walk (default HEAD)'),
    author: str('Only commits by this author'),
    since: str('Only commits after this date'),
    until: str('Only commits before this date'),
    grep: str('Only commits whose message matches this pattern'),
    path: str('Only commits touching this path'),
  }
);
const GIT_SHOW = fn(
  'git_show',
  'Show one commit: metadata, per-file stats and an optional patch.',
  {
    repoDir: REPO_DIR,
    rev: str('Commit, tag or revision (default HEAD)'),
    context: num('Unified context lines (default 3, max 50)'),
    patch: bool('Include the unified patch text (default true)'),
  }
);
const GIT_BLAME = fn(
  'git_blame',
  'Show which commit and author last changed each line of a file.',
  {
    repoDir: REPO_DIR,
    path: str('File path inside the repository'),
    rev: str('Revision to blame (default HEAD)'),
    startLine: num('First line (1-based)'),
    endLine: num('Last line (inclusive)'),
    maxLines: num('Maximum lines when endLine is omitted (default 200, max 1000)'),
  },
  ['path']
);
const GIT_BRANCH = fn(
  'git_branch',
  'Manage branches: list, create, delete or rename.',
  {
    repoDir: REPO_DIR,
    action: {
      type: 'string',
      enum: ['list', 'create', 'delete', 'rename'],
      description: 'Action (default list)',
    },
    name: str('Branch name'),
    newName: str('New branch name for rename'),
    startPoint: str('Commit or branch to start from when creating'),
    all: bool('Include remote-tracking branches when listing'),
    force: bool('Force delete an unmerged branch (still requires confirm)'),
    confirm: bool('Confirm deletion'),
  }
);
const GIT_CHECKOUT = fn(
  'git_checkout',
  'Switch to a branch, tag or commit. Set create=true to create and switch to a new branch.',
  {
    repoDir: REPO_DIR,
    target: str('Branch, tag or commit to check out'),
    create: bool('Create a new branch named target and switch to it'),
    startPoint: str('Commit or branch to start the new branch from'),
  },
  ['target']
);
const GIT_ADD = fn(
  'git_add',
  'Stage explicit paths, all changes, or tracked changes only.',
  {
    repoDir: REPO_DIR,
    paths: arr('Paths or pathspecs to stage', { type: 'string' }),
    all: bool('Stage all changes, including untracked files'),
    update: bool('Stage tracked changes only'),
  }
);
const GIT_COMMIT = fn(
  'git_commit',
  'Commit staged changes and return the commit hash and statistics. Amending requires confirm=true.',
  {
    repoDir: REPO_DIR,
    message: str('Commit message'),
    amend: bool('Amend the previous commit (requires confirm)'),
    allowEmpty: bool('Allow a commit with no staged changes'),
    confirm: bool('Confirm amending history'),
  },
  ['message']
);
const GIT_STASH = fn(
  'git_stash',
  'Manage stashes: list, push, pop, apply, drop, clear or show.',
  {
    repoDir: REPO_DIR,
    action: {
      type: 'string',
      enum: ['list', 'push', 'pop', 'apply', 'drop', 'clear', 'show'],
      description: 'Action (default list)',
    },
    message: str('Stash message for push'),
    paths: arr('Limit the stash to these paths', { type: 'string' }),
    index: num('Stash index (default 0)'),
    includeUntracked: bool('Include untracked files when pushing'),
    confirm: bool('Confirm drop or clear'),
  }
);
const GIT_FETCH = fn(
  'git_fetch',
  'Download refs from a remote without changing the working tree.',
  {
    repoDir: REPO_DIR,
    remote: str('Remote name'),
    branch: str('Remote branch to fetch'),
    all: bool('Fetch all remotes'),
    prune: bool('Prune deleted remote-tracking branches'),
    tags: bool('Fetch tags'),
  }
);
const GIT_PULL = fn(
  'git_pull',
  'Fetch and integrate remote changes. Fast-forward-only by default.',
  {
    repoDir: REPO_DIR,
    remote: str('Remote name'),
    branch: str('Remote branch to pull'),
    ffOnly: bool('Only allow fast-forward merges (default true)'),
  }
);
const GIT_PUSH = fn(
  'git_push',
  'Push the current branch to a remote. Force pushing is never allowed.',
  {
    repoDir: REPO_DIR,
    remote: str('Remote name'),
    branch: str('Branch to push'),
    setUpstream: bool('Set the upstream branch (requires remote and branch)'),
    tags: bool('Push tags'),
  }
);
const GIT_MERGE = fn(
  'git_merge',
  'Merge a branch, or abort or continue the current merge.',
  {
    repoDir: REPO_DIR,
    action: {
      type: 'string',
      enum: ['merge', 'abort', 'continue'],
      description: 'Action (default merge)',
    },
    branch: str('Branch to merge'),
    noFastForward: bool('Always create a merge commit'),
    message: str('Merge commit message'),
  }
);
const GIT_REMOTE = fn(
  'git_remote',
  'Manage remotes: list, add, remove, change URL or rename.',
  {
    repoDir: REPO_DIR,
    action: {
      type: 'string',
      enum: ['list', 'add', 'remove', 'setUrl', 'rename'],
      description: 'Action (default list)',
    },
    name: str('Remote name'),
    url: str('Remote URL'),
    newName: str('New remote name for rename'),
    confirm: bool('Confirm removal'),
  }
);
const GIT_TAG = fn(
  'git_tag',
  'Manage tags: list, create or delete.',
  {
    repoDir: REPO_DIR,
    action: {
      type: 'string',
      enum: ['list', 'create', 'delete'],
      description: 'Action (default list)',
    },
    name: str('Tag name'),
    message: str('Annotated tag message'),
    target: str('Commit or object to tag (default HEAD)'),
    confirm: bool('Confirm deletion'),
  }
);
const GIT_RESTORE = fn(
  'git_restore',
  'Restore files from a commit or the index. Discarding working tree changes requires confirm=true.',
  {
    repoDir: REPO_DIR,
    paths: arr('Paths to restore', { type: 'string' }),
    staged: bool('Restore the index instead of the working tree'),
    worktree: bool('Restore the working tree (default when staged is false)'),
    source: str('Source revision (default the index, or HEAD with staged)'),
    confirm: bool('Confirm discarding working tree changes'),
  },
  ['paths']
);
const GIT_RESET = fn(
  'git_reset',
  'Reset the current branch to a commit. Soft and mixed only move the branch or index; hard requires confirm=true.',
  {
    repoDir: REPO_DIR,
    mode: {
      type: 'string',
      enum: ['soft', 'mixed', 'hard'],
      description: 'Reset mode (default mixed)',
    },
    target: str('Commit to reset to (default HEAD)'),
    confirm: bool('Confirm a hard reset'),
  }
);
const GIT_REVERT = fn(
  'git_revert',
  'Revert commits by creating new commits, or abort or continue the current revert.',
  {
    repoDir: REPO_DIR,
    action: {
      type: 'string',
      enum: ['start', 'abort', 'continue'],
      description: 'Action (default start)',
    },
    commits: arr('Commits to revert', { type: 'string' }),
    noCommit: bool('Apply changes without creating a commit'),
    mainline: num('Parent number when reverting a merge commit'),
  }
);
const GIT_CHERRY_PICK = fn(
  'git_cherry_pick',
  'Cherry-pick commits onto the current branch, or abort or continue the current cherry-pick.',
  {
    repoDir: REPO_DIR,
    action: {
      type: 'string',
      enum: ['start', 'abort', 'continue'],
      description: 'Action (default start)',
    },
    commits: arr('Commits to cherry-pick', { type: 'string' }),
    noCommit: bool('Apply changes without creating a commit'),
    mainline: num('Parent number when cherry-picking a merge commit'),
  }
);

const GIT_TOOLS = [
  GIT_STATUS,
  GIT_DIFF,
  GIT_LOG,
  GIT_SHOW,
  GIT_BLAME,
  GIT_BRANCH,
  GIT_CHECKOUT,
  GIT_ADD,
  GIT_COMMIT,
  GIT_STASH,
  GIT_FETCH,
  GIT_PULL,
  GIT_PUSH,
  GIT_MERGE,
  GIT_REMOTE,
  GIT_TAG,
  GIT_RESTORE,
  GIT_RESET,
  GIT_REVERT,
  GIT_CHERRY_PICK,
  WORKTREE_LIST,
  WORKTREE_CREATE,
  WORKTREE_REMOVE,
];

const QUESTION = fn(
  'question',
  'Ask the user one or more questions. Choose blocking for a critical question only the user can answer: it waits forever and never times out. Choose timed for a non-critical preference or detail: the timer measures user inactivity, every interaction resets it, and when it expires you must continue with your best judgment. Up to five questions; options are optional.',
  {
    questions: arr('Questions to ask', {
      type: 'object',
      properties: {
        question: str('Complete question text'),
        header: str('Very short label'),
        options: arr('Available choices', {
          type: 'object',
          properties: {
            label: str('Display text'),
            description: str('Explanation of the choice'),
          },
          required: ['label'],
        }),
        multiple: bool('Allow selecting more than one choice'),
      },
      required: ['question', 'header'],
    }),
    mode: {
      type: 'string',
      enum: ['blocking', 'timed'],
      description:
        'blocking waits forever for an answer; timed proceeds after the user is inactive for timeoutSeconds',
    },
    timeoutSeconds: num(
      'Timed mode inactivity timeout in seconds, 15-3600; every user interaction resets it. Ignored for blocking.'
    ),
  },
  ['questions']
);

const BATCH = fn(
  'batch',
  'Run several independent tool calls in one model step. Parallel-safe calls run concurrently; writes to the same file are serialized by a per-file lock, while shell and Git writes stay ordered. Results are returned in call order. Do not nest batch. Use this for independent reads, searches, writes, Git checks or knowledge lookups instead of spending one model turn per call.',
  {
    calls: arr('Tool calls to run, in order', {
      type: 'object',
      properties: {
        name: str('Tool name, for example read, glob, grep, git_diff or knowledge_get'),
        arguments: obj('Tool arguments object'),
      },
      required: ['name', 'arguments'],
    }),
  },
  ['calls']
);

const OPENCODE = [
  READ,
  WRITE,
  SHELL,
  WEBFETCH,
  WEBSEARCH,
  PATCH,
  SYSTEM_INFO,
  MOUSE,
  CODE_VIEW,
  PDF_VIEW,
  HTML_VIEW,
  CHROME,
  QUESTION,
];

const OMO = [
  GLOB,
  GREP,
  EDIT,
  BACKGROUND_START,
  BACKGROUND_LIST,
  BACKGROUND_STOP,
  BACKGROUND_ADOPT,
];

const TICKET_QUESTION = fn(
  'ticket_question',
  'Architect or task agent. Ask the user for information that only they can provide. Choose blocking for a critical question with no safe fallback: it waits forever and never times out. Choose timed for a non-critical decision: the timer measures user inactivity, every interaction resets it, and when it expires you must continue with your best judgment. The question and answer are written to the ticket as reports so the user can follow them on the home page. Up to five questions; options are optional.',
  {
    questions: arr('Questions to ask', {
      type: 'object',
      properties: {
        question: str('Complete question text'),
        header: str('Very short label'),
        options: arr('Available choices', {
          type: 'object',
          properties: {
            label: str('Display text'),
            description: str('Explanation of the choice'),
          },
          required: ['label'],
        }),
        multiple: bool('Allow selecting more than one choice'),
      },
      required: ['question', 'header'],
    }),
    mode: {
      type: 'string',
      enum: ['blocking', 'timed'],
      description:
        'blocking waits forever for an answer; timed proceeds after the user is inactive for timeoutSeconds',
    },
    timeoutSeconds: num(
      'Timed mode inactivity timeout in seconds, 15-3600; every user interaction resets it. Ignored for blocking.'
    ),
  },
  ['questions']
);

const REPORT_MARKDOWN_HELP =
  'Content is a standalone Markdown document, not a link or shortcut to the ticket UI. Supported: headings; paragraphs and hard breaks; bold / italic / bold-italic / strikethrough / highlight; inline code and fenced code blocks with language; ordered, unordered, nested and task lists; GFM tables with alignment; blockquotes; inline, reference and automatic links; images; horizontal rules; footnotes; definition lists; callout blocks ([!NOTE], [!TIP], [!IMPORTANT], [!WARNING], [!CAUTION] and :::note / :::tip / :::warning / :::danger); :::details blocks; YAML frontmatter; math ($...$ and $$...$$); mermaid code blocks; and sanitized HTML (details, summary, kbd, table, mark, sub, sup, etc.). Scripts and unsafe attributes are removed.';

const TICKET_TOOLS = [
  TICKET_QUESTION,
  fn(
    'ticket_progress',
    `Architect only. Update the ticket's current user-facing status. This is a rolling status, not a report: it replaces the previous status line and does not create a new report. Call it at meaningful checkpoints only (after planning, after an accepted or merged task, when blocked), not after every action. Write for a non-technical user in plain Chinese: where the work stands, what it means, what happens next and whether the user must do anything. The headline must be a concrete progress sentence, never a bare status label such as "已完成", "进行中", "分析中" or "执行中". Never include shell commands, file paths, hashes, branch names, tool names, logs, test output, code or implementation minutiae.`,
    {
      headline: str('One concrete sentence describing the latest progress, such as what was just finished or is happening now; never a bare status label like 已完成 / 进行中'),
      summary: str('2-4 plain-language sentences explaining progress and what it means to the user'),
      next: str('One short sentence: what happens next'),
      needs: str('What the user needs to do now, or leave empty'),
      status: str('in_progress, review or blocked; default in_progress'),
    },
    ['summary']
  ),
  fn(
    'ticket_submit',
    'Product manager (项目经理) only. Promote the temporary ticket bound to this conversation into a real ticket after the requirements are clear. The current requirement segment is handed to a dedicated architect session. Include a clear title, description, acceptance criteria and priority.',
    {
      title: str('Ticket title'),
      description: str('Goal, scope, known context and explicit requirements'),
      acceptance: str('Definition of done and acceptance criteria'),
      priority: str('low, normal, high or urgent'),
    },
    ['title', 'description']
  ),
  fn(
    'ticket_list',
    'List tickets for the current project with status, progress and task counts. Draft tickets are the temporary tickets of manager conversations.',
    {}
  ),
  fn(
    'ticket_get',
    'Read one ticket with its architect session, tasks, reports, flow and results. Omit ticketId to read the ticket bound to this conversation.',
    { ticketId: str('Ticket id; omit to use the bound ticket') }
  ),
  fn(
    'ticket_report',
    `Create a durable, user-readable report only when there is something worth reading later: a decision, a blocker, a verification conclusion, or a milestone summary. Never use it for routine progress, task creation, task start, task completion, commits, file changes, tool runs or checks; use ticket_progress for the current status instead. Write in plain language for a non-technical user. Never include shell commands, file paths, hashes, branch names, tool names, logs, test output, code or implementation minutiae. The user cannot see the conversation, so a report must stand on its own. Omit ticketId to use the bound ticket. ${REPORT_MARKDOWN_HELP}`,
    {
      ticketId: str('Ticket id; omit to use the bound ticket'),
      category: {
        type: 'string',
        enum: ['progress', 'report'],
        description:
          'progress for a milestone outcome; report for a decision, blocker or verification conclusion',
      },
      title: str('Short human-readable title'),
      excerpt: str('One-line plain-text teaser for lists and the home feed; omit it to derive from the summary'),
      summary: str('Plain-language report: what happened, what it means for the user, and what remains. No low-level technical detail.'),
      note: str('Optional extra plain-language detail'),
    },
    ['category', 'summary']
  ),
  fn(
    'ticket_task_create',
    'Architect only. Create one task as its own conversation with its own agent, worktree and history. The architect decides the task agent, model and reasoning effort at creation; the model is then fixed for this task. The task conversation only stores context and results. Give the task conversation a complete prompt and acceptance criteria. Set start to false only when you want to prepare it without running.',
    {
      title: str('Task title'),
      prompt: str('Complete prompt for this task conversation'),
      agentId: str('sub-programmer, sub-tester, sub-writer, sub-reviewer or sub-research'),
      model: str('Model id chosen by the architect; fixed for this task after creation'),
      reasoningEffort: {
        type: 'string',
        enum: ['low', 'high', 'max'],
        description: 'Reasoning effort chosen by the architect',
      },
      acceptance: str('Task acceptance criteria'),
      reason: str('Why this task exists and why this agent was chosen'),
      start: bool('Start the task conversation immediately; default true'),
    },
    ['title', 'prompt', 'agentId', 'model', 'reasoningEffort']
  ),
  fn(
    'ticket_task_update',
    'Architect only. Change the next run of a task: prompt, acceptance, title, agent or reasoning effort. The task model is fixed at creation and cannot change. The same task conversation is kept. Use reopen to return an accepted task to the queue.',
    {
      taskId: str('Task id'),
      title: str('New task title'),
      prompt: str('New prompt for the next run'),
      acceptance: str('New acceptance criteria'),
      agentId: str('Agent for the next run'),
      reasoningEffort: {
        type: 'string',
        enum: ['low', 'high', 'max'],
        description: 'Reasoning effort for the next run',
      },
      reason: str('Why the task is changed'),
      reopen: bool('Reopen an accepted task'),
    },
    ['taskId']
  ),
  fn(
    'ticket_task_run',
    'Architect only. Run a task conversation again, optionally with a new prompt, agent and/or reasoning effort. The task model is fixed at creation and cannot change. Previous messages stay in the same task conversation; the task itself only keeps context and results.',
    {
      taskId: str('Task id'),
      prompt: str('Prompt for this run; defaults to the stored task prompt'),
      agentId: str('Agent for this run; defaults to the current task agent'),
      reasoningEffort: {
        type: 'string',
        enum: ['low', 'high', 'max'],
        description: 'Reasoning effort for this run; defaults to the stored task effort',
      },
    },
    ['taskId']
  ),
  fn(
    'ticket_task_complete',
    'Architect only. Accept a task after reviewing its result and mark it done.',
    {
      taskId: str('Task id'),
      result: str('Accepted result and verification'),
    },
    ['taskId', 'result']
  ),
  fn(
    'ticket_complete',
    `Architect only. Finish a ticket after every task is accepted, branches are merged and the acceptance criteria are checked. This creates the single completion report for the user. Write the result in plain language: what the user can do now, how to verify it, and any limitations. Also provide a concrete one-sentence headline for the ticket row; never use a bare status label such as "已完成". Do not include commands, paths, hashes, branch names, logs, test output or implementation minutiae. ${REPORT_MARKDOWN_HELP}`,
    {
      ticketId: str('Ticket id; omit to use the bound ticket'),
      result: str('Plain-language final result: what is now possible, how to verify it, and any limitations'),
      headline: str('One concrete completion sentence for the ticket row; omit to derive from result'),
    },
    ['result']
  ),
  fn(
    'ticket_comment',
    'Add a note to a ticket flow, such as a blocker, decision or explanation. Omit ticketId to use the bound ticket.',
    {
      ticketId: str('Ticket id; omit to use the bound ticket'),
      text: str('Comment text'),
    },
    ['text']
  ),
];

const KNOWLEDGE_TOOLS = [
  fn(
    'knowledge_get',
    'Read project knowledge. Every entry has a one-line summary, full content, optional category, tags and format. Omit key to read every entry, or pass a key to read one entry.',
    { key: str('Knowledge key; omit to return all entries') }
  ),
  fn(
    'knowledge_update',
    'Create or update one project knowledge entry. Write a concise one-line summary and the complete knowledge content; optionally set category, tags and format. Use a stable descriptive key. This writes project knowledge, not product code.',
    {
      key: str('Knowledge key, such as architecture, commands or current-status'),
      summary: str('One-line plain-text introduction shown in the knowledge list'),
      content: str('Full knowledge content; Markdown by default, or plain text / JSON'),
      category: str('Optional category, such as architecture, commands, conventions or status'),
      tags: arr('Optional search tags', { type: 'string' }),
      format: {
        type: 'string',
        enum: ['markdown', 'text', 'json'],
        description: 'How the full content should be rendered; default markdown',
      },
      value: str('Legacy plain text or JSON string; use summary/content for new entries'),
      data: obj('Legacy structured JSON value; use summary/content for new entries'),
    },
    ['key']
  ),
  fn(
    'knowledge_delete',
    'Delete one entry from the project knowledge JSON by key.',
    { key: str('Knowledge key to delete') },
    ['key']
  ),
];

function mergedDefinitions() {
  const byName = new Map();
  for (const definition of [
    ...OPENCODE,
    ...OMO,
    ...TICKET_TOOLS,
    BATCH,
    ...KNOWLEDGE_TOOLS,
    ...GIT_TOOLS,
  ]) {
    byName.set(definition.function.name, definition);
  }
  return [...byName.values()];
}

module.exports = {
  mergedDefinitions,
  OPENCODE,
  OMO,
  TICKET_TOOLS,
  BATCH,
  KNOWLEDGE_TOOLS,
  GIT_TOOLS,
};
