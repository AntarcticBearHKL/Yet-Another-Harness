'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const store = require('../src/store');

function withStoreDir(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yah-store-'));
  store.init({
    getPath(name) {
      return name === 'userData' ? dir : path.dirname(dir);
    },
  });
  try {
    run(dir);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('default chats can be completely empty', () => {
  const chats = store.defaultChats();
  assert.equal(chats.projects.length, 0);
  assert.equal(chats.sessions.length, 0);
  assert.equal(chats.current, 0);
  assert.equal(chats.seq, 0);
});

test('normalizing an empty chat list keeps it empty', () => {
  const chats = store.normalizeChats({ sessions: [], current: 0, seq: 3 });
  assert.equal(chats.projects.length, 0);
  assert.equal(chats.sessions.length, 0);
  assert.equal(chats.seq, 0);
});

test('normalizing existing chats keeps them', () => {
  const chats = store.normalizeChats({
    projects: [{ id: 'p1', name: 'Project 1', directories: ['C:\\work'] }],
    sessions: [{ title: 'Chat 3', system: 'sys', msgs: [] }],
    current: 0,
    seq: 3,
  });
  assert.equal(chats.sessions.length, 1);
  assert.equal(chats.sessions[0].title, 'Chat 3');
  assert.equal(chats.sessions[0].projectId, 'p1');
  assert.equal(chats.seq, 3);
});

test('saveStructure rejects a new project without directories', () => {
  withStoreDir(() => {
    assert.throws(
      () =>
        store.saveStructure({
          projects: [{ id: 'p-empty', name: 'Empty', directories: [] }],
          sessions: [],
          current: 0,
          seq: 0,
        }),
      /至少需要一个工作目录/
    );
    assert.equal(store.loadChats().projects.length, 0);
  });
});

test('saveStructure allows deleting every project', () => {
  withStoreDir(() => {
    store.saveStructure({
      projects: [
        { id: 'p1', name: 'Project 1', directories: ['C:\\work'] },
      ],
      sessions: [],
      current: 0,
      seq: 0,
    });
    store.saveStructure({
      projects: [],
      sessions: [],
      current: 0,
      seq: 0,
    });
    const loaded = store.loadChats();
    assert.equal(loaded.projects.length, 0);
    assert.equal(loaded.sessions.length, 0);
  });
});

test('forkSession copies messages and protects subagent sessions', () => {
  withStoreDir(() => {
    store.saveStructure({
      projects: [
        { id: 'p1', name: 'Project 1', directories: ['C:\\work'] },
      ],
      sessions: [
        {
          id: 's1',
          title: 'Chat 1',
          system: 'sys',
          agentId: 'basic',
          projectId: 'p1',
          frozen: false,
          mcpDisabled: [],
          msgs: [],
        },
      ],
      current: 0,
      seq: 1,
    });
    const userSeq = store.appendMessage('s1', 'User', 'hello', null);
    store.updateMessage('s1', userSeq, {
      role: 'User',
      text: 'hello',
      request: null,
      steps: [],
      requests: [],
      usage: null,
    });
    const agentSeq = store.appendMessage('s1', 'Agent', 'hi', '');
    store.updateMessage('s1', agentSeq, {
      role: 'Agent',
      text: 'hi',
      request: '',
      steps: [{ kind: 'text', text: 'hi', round: 0 }],
      requests: [],
      usage: { output: 2 },
    });

    const title = store.nextSessionTitle('Chat 1');
    assert.equal(title, '#1-Chat 1');
    const forked = store.forkSession('s1', {
      title,
      frozen: true,
      subagent: true,
      parentSessionId: 's1',
    });
    assert.equal(forked.title, '#1-Chat 1');
    assert.equal(forked.frozen, true);
    assert.equal(forked.subagent, true);
    assert.equal(forked.parentSessionId, 's1');
    assert.equal(forked.msgs.length, 2);
    assert.equal(forked.msgs[0].text, 'hello');
    assert.equal(forked.msgs[1].steps[0].text, 'hi');
    assert.equal(store.nextSessionTitle('Chat 1'), '#2-Chat 1');

    store.saveStructure({
      projects: [
        { id: 'p1', name: 'Project 1', directories: ['C:\\work'] },
      ],
      sessions: [
        {
          id: 's1',
          title: 'Chat 1',
          system: 'sys',
          agentId: 'basic',
          projectId: 'p1',
          frozen: false,
          mcpDisabled: [],
          msgs: [],
        },
      ],
      current: 0,
      seq: 1,
    });
    const loaded = store.loadChats();
    assert.ok(
      loaded.sessions.some(
        (session) =>
          session.id === forked.id &&
          session.subagent &&
          session.parentSessionId === 's1'
      )
    );

    store.deleteSession(forked.id);
    assert.equal(store.loadChats().sessions.length, 1);
  });
});

test('compact messages, frozen sessions and compact queue items round-trip', () => {
  withStoreDir(() => {
    const chats = store.defaultChats();
    chats.projects.push({
      id: 'p1',
      name: 'Project 1',
      directories: ['C:\\work'],
    });
    chats.sessions.push({
      id: 's-compact',
      title: '#1 Chat',
      system: 'sys',
      agentId: 'basic',
      projectId: 'p1',
      frozen: true,
      mcpDisabled: [],
      pendingQueue: [
        {
          kind: 'compact',
          text: '压缩上下文',
          skills: [],
          agentId: 'basic',
        },
        {
          text: 'Background task completed: test',
          skills: [],
          agentId: 'basic',
          background: true,
          jobId: 'bg-1',
          note: 'test note',
        },
      ],
      msgs: [
        {
          role: 'Compact',
          text: 'summary',
          request: '',
          steps: [],
          requests: [],
          usage: { beforeTokens: 10, afterTokens: 5, auto: false },
        },
      ],
    });
    store.saveChats(chats);
    const loaded = store.loadChats();
    assert.equal(loaded.sessions[0].frozen, true);
    assert.equal(loaded.sessions[0].msgs[0].role, 'Compact');
    assert.equal(loaded.sessions[0].msgs[0].usage.beforeTokens, 10);
    assert.equal(loaded.sessions[0].pendingQueue[0].kind, 'compact');
    assert.equal(loaded.sessions[0].pendingQueue[1].background, true);
    assert.equal(loaded.sessions[0].pendingQueue[1].jobId, 'bg-1');
    assert.equal(loaded.sessions[0].pendingQueue[1].note, 'test note');
  });
});

test('createSession stores compaction, pending queue and frozen state', () => {
  withStoreDir(() => {
    const id = store.createSession({
      id: 'new-compact',
      title: '#1 Chat',
      system: 'sys',
      agentId: 'basic',
      projectId: null,
      parentSessionId: 'parent-1',
      compaction: { summary: 's', recent: 'r', through: 1 },
      pendingQueue: [
        {
          kind: 'compact',
          text: '压缩上下文',
          skills: [],
          agentId: 'basic',
        },
      ],
      frozen: false,
    });
    const seq = store.appendMessage(id, 'Compact', 'summary', '', {
      beforeTokens: 1,
      afterTokens: 2,
    });
    store.setSessionFrozen(id, true);
    store.updateSessionPendingQueue(id, [
      {
        kind: 'compact',
        text: '压缩上下文',
        skills: [],
        agentId: 'basic',
      },
    ]);
    const session = store
      .loadChats()
      .sessions.find((item) => item.id === id);
    assert.equal(seq, 0);
    assert.equal(session.frozen, true);
    assert.equal(session.msgs[0].role, 'Compact');
    assert.equal(session.msgs[0].usage.afterTokens, 2);
    assert.equal(session.pendingQueue[0].kind, 'compact');
    assert.equal(session.compaction.through, 1);
    assert.equal(session.parentSessionId, 'parent-1');
  });
});

test('subagent parent links backfill from canvas nodes', () => {
  withStoreDir((dir) => {
    store.saveStructure({
      projects: [
        { id: 'p1', name: 'Project 1', directories: ['C:\\work'] },
      ],
      sessions: [
        {
          id: 'root-1',
          title: 'Root',
          system: 'sys',
          agentId: 'basic',
          projectId: 'p1',
          frozen: false,
          subagent: false,
          mcpDisabled: [],
          msgs: [],
        },
        {
          id: 'child-1',
          title: '#1-Root',
          system: 'sys',
          agentId: 'basic',
          projectId: 'p1',
          frozen: true,
          subagent: true,
          parentSessionId: null,
          mcpDisabled: [],
          msgs: [],
        },
      ],
      current: 0,
      seq: 1,
    });
    fs.writeFileSync(
      path.join(dir, 'canvas.json'),
      JSON.stringify({
        version: 1,
        nodes: {
          'root-1': { x: 0, y: 0, width: 420, height: 134 },
          'child-1': {
            x: 500,
            y: 0,
            width: 280,
            height: 170,
            parentSessionId: 'root-1',
          },
        },
      })
    );
    store.close();
    store.init({
      getPath(name) {
        return name === 'userData' ? dir : path.dirname(dir);
      },
    });
    const child = store
      .loadChats()
      .sessions.find((session) => session.id === 'child-1');
    assert.equal(child.parentSessionId, 'root-1');
  });
});

test('structure saves from a chat window preserve the main current session', () => {
  withStoreDir(() => {
    const base = {
      projects: [
        { id: 'p1', name: 'Project 1', directories: ['C:\\work'] },
      ],
      sessions: [
        {
          id: 'main-1',
          title: 'Main',
          system: 'sys',
          agentId: 'basic',
          projectId: 'p1',
          frozen: false,
          subagent: false,
          mcpDisabled: [],
          msgs: [],
        },
        {
          id: 'child-1',
          title: '#1-Main',
          system: 'sys',
          agentId: 'basic',
          projectId: 'p1',
          frozen: true,
          subagent: true,
          parentSessionId: 'main-1',
          mcpDisabled: [],
          msgs: [],
        },
      ],
      current: 0,
      seq: 1,
    };
    store.saveStructure(base);
    store.saveStructure({
      ...base,
      current: 1,
      preserveCurrent: true,
    });
    let chats = store.loadChats();
    assert.equal(chats.sessions[chats.current].id, 'main-1');

    store.saveStructure({
      ...base,
      current: 1,
    });
    chats = store.loadChats();
    assert.equal(chats.sessions[chats.current].id, 'child-1');
  });
});

test('tool trace survives normalization', () => {
  const chats = store.normalizeChats({
    sessions: [
      {
        title: 'Chat 4',
        system: 'sys',
        msgs: [
          {
            role: 'Agent',
            text: 'answer',
            request: '',
            steps: [
              { kind: 'text', text: 'let me check' },
              {
                kind: 'call',
                name: 'web_search',
                arguments: '{"query":"rust"}',
              },
              {
                kind: 'result',
                name: 'web_search',
                output: 'Rust 1.90',
                ok: true,
              },
            ],
          },
        ],
      },
    ],
    current: 0,
    seq: 4,
  });
  assert.deepEqual(chats.sessions[0].msgs[0].steps, [
    { kind: 'text', text: 'let me check', round: 0 },
    {
      kind: 'call',
      name: 'web_search',
      arguments: '{"query":"rust"}',
      round: 0,
    },
    {
      kind: 'result',
      name: 'web_search',
      output: 'Rust 1.90',
      ok: true,
      round: 0,
    },
  ]);
});

test('legacy tool status lines become status steps', () => {
  const chats = store.normalizeChats({
    sessions: [
      {
        title: 'Chat 4',
        system: 'sys',
        msgs: [
          {
            role: 'Agent',
            text: 'answer',
            request: '',
            steps: [{ label: 'web_search: rust', ok: false }],
          },
        ],
      },
    ],
    current: 0,
    seq: 4,
  });
  assert.deepEqual(chats.sessions[0].msgs[0].steps, [
    { kind: 'status', label: 'web_search: rust', ok: false },
  ]);
});

test('raw request bodies survive normalization', () => {
  const chats = store.normalizeChats({
    sessions: [
      {
        title: 'Chat 5',
        system: 'sys',
        msgs: [
          {
            role: 'Agent',
            text: 'answer',
            request: '',
            requests: [
              { model: 'deepseek-v4.1-flash', messages: [] },
              { model: 'deepseek-v4.1-flash', messages: [{ role: 'user' }] },
            ],
          },
        ],
      },
    ],
    current: 0,
    seq: 5,
  });
  assert.equal(chats.sessions[0].msgs[0].requests.length, 2);
  assert.equal(
    chats.sessions[0].msgs[0].requests[1].messages[0].role,
    'user'
  );
});

test('legacy api_key is normalized', () => {
  const settings = store.normalizeSettings({ api_key: 'oc_test' });
  assert.equal(settings.apiKey, 'oc_test');
});

test('sqlite round-trips sessions, steps and raw requests', () => {
  withStoreDir(() => {
    store.saveChats({
      projects: [
        { id: 'p1', name: 'Project A' },
        { id: 'p2', name: 'Project B' },
      ],
      sessions: [
        {
          id: 's1',
          title: 'Chat 1',
          system: 'sys',
          projectId: 'p2',
          msgs: [
            {
              role: 'User',
              text: 'hi',
              request: null,
              steps: [],
              requests: [],
            },
            {
              role: 'Agent',
              text: 'hello',
              request: '',
              steps: [
                { kind: 'thinking', text: 'pondering', round: 0 },
                { kind: 'text', text: 'hello', round: 0 },
                {
                  kind: 'call',
                  name: 'web_search',
                  arguments: '{"query":"hi"}',
                  round: 0,
                },
                {
                  kind: 'result',
                  name: 'web_search',
                  output: 'ok',
                  ok: true,
                  round: 0,
                },
              ],
              requests: [
                { model: 'deepseek-v4.1-flash', messages: [] },
              ],
            },
          ],
        },
      ],
      current: 0,
      seq: 1,
    });

    const loaded = store.loadChats();
    assert.equal(loaded.projects.length, 2);
    assert.equal(loaded.projects[1].name, 'Project B');
    assert.equal(loaded.sessions.length, 1);
    assert.equal(loaded.sessions[0].projectId, 'p2');
    assert.equal(loaded.sessions[0].msgs.length, 2);
    assert.deepEqual(loaded.sessions[0].msgs[1].steps[0], {
      kind: 'thinking',
      text: 'pondering',
      round: 0,
    });
    assert.deepEqual(loaded.sessions[0].msgs[1].steps[2], {
      kind: 'call',
      name: 'web_search',
      arguments: '{"query":"hi"}',
      round: 0,
    });
    assert.equal(
      loaded.sessions[0].msgs[1].requests[0].model,
      'deepseek-v4.1-flash'
    );
    assert.equal(loaded.current, 0);
    assert.equal(loaded.seq, 1);
  });
});

test('structure saves keep messages and run events', () => {
  withStoreDir(() => {
    store.saveChats({
      projects: [{ id: 'p1', name: 'Project 1' }],
      sessions: [
        {
          id: 's1',
          title: 'Chat 1',
          system: 'sys',
          projectId: 'p1',
          msgs: [{ role: 'User', text: 'hi', request: null, steps: [] }],
        },
      ],
      current: 0,
      seq: 1,
    });

    const userSeq = store.appendMessage('s1', 'User', 'hello', null);
    const agentSeq = store.appendMessage('s1', 'Agent', '', '');
    assert.equal(userSeq, 1);
    assert.equal(agentSeq, 2);

    store.updateMessage('s1', agentSeq, {
      text: 'world',
      request: '',
      steps: [{ kind: 'text', text: 'world', round: 0 }],
      requests: [{ model: 'test' }],
      usage: { hit: 100, miss: 20, output: 30 },
    });
    store.appendEvent('s1', 'r1', 'assistant.delta', { text: 'world' });
    store.createRun('r1', 's1', 'running');
    assert.equal(store.activeRunForSession('s1').id, 'r1');
    store.updateRun('r1', 'done');
    assert.equal(store.activeRunForSession('s1'), null);

    store.saveStructure({
      projects: [{ id: 'p1', name: 'Project 1' }],
      sessions: [
        {
          id: 's1',
          title: 'Renamed Chat',
          system: 'sys',
          projectId: 'p1',
          msgs: [],
        },
      ],
      current: 0,
      seq: 1,
    });

    const loaded = store.loadChats();
    assert.equal(loaded.sessions.length, 1);
    assert.equal(loaded.sessions[0].title, 'Renamed Chat');
    assert.equal(loaded.sessions[0].msgs.length, 3);
    assert.equal(loaded.sessions[0].msgs[2].text, 'world');
    assert.deepEqual(loaded.sessions[0].msgs[2].usage, {
      hit: 100,
      miss: 20,
      output: 30,
    });
    assert.deepEqual(
      store.listEvents('s1', 0).map((event) => event.type),
      ['assistant.delta']
    );

    store.deleteSession('s1');
    assert.equal(store.loadChats().sessions.length, 0);
  });
});

test('session MCP switches and step metrics round-trip', () => {
  withStoreDir(() => {
    store.saveChats({
      projects: [{ id: 'p1', name: 'Project 1' }],
      sessions: [
        {
          id: 's1',
          title: 'Chat 1',
          system: 'sys',
          agentId: 'agent-test',
          projectId: 'p1',
          mcpDisabled: ['m1', 'm2'],
          foldState: {
            openKey: 'a:1',
            collapsedProcessKeys: ['p:0'],
            contextCollapsed: ['system'],
            viewMode: null,
          },
          pendingQueue: [
            'next question',
            {
              text: 'another',
              agentId: 'agent-test',
              skills: [
                {
                  id: 'builtin:test-skill',
                  name: '测试 Skill',
                  arguments: { topic: 'skills' },
                },
              ],
            },
          ],
          msgs: [
            { role: 'User', text: 'hi', request: null, steps: [], requests: [] },
            {
              role: 'Agent',
              text: 'done',
              request: '',
              steps: [
                {
                  kind: 'call',
                  name: 'read_file',
                  arguments: '{}',
                  round: 0,
                  metrics: { startedAt: 100 },
                },
                {
                  kind: 'result',
                  name: 'read_file',
                  output: 'ok',
                  ok: true,
                  round: 0,
                  metrics: { startedAt: 100, durationMs: 250 },
                },
              ],
              requests: [],
              usage: {
                hit: 10,
                miss: 20,
                output: 5,
                rounds: {
                  0: { hit: 10, miss: 20, output: 5 },
                },
              },
            },
          ],
        },
      ],
      current: 0,
      seq: 1,
    });

    let loaded = store.loadChats();
    assert.deepEqual(loaded.sessions[0].mcpDisabled, ['m1', 'm2']);
    assert.deepEqual(loaded.sessions[0].foldState, {
      openKey: 'a:1',
      collapsedProcessKeys: ['p:0'],
      contextCollapsed: ['system'],
      viewMode: null,
      contextFoldVersion: 1,
    });
    assert.deepEqual(loaded.sessions[0].pendingQueue, [
      { text: 'next question', skills: [], agentId: '' },
      {
        text: 'another',
        skills: [
          {
            id: 'builtin:test-skill',
            name: '测试 Skill',
            arguments: { topic: 'skills' },
          },
        ],
        agentId: 'agent-test',
      },
    ]);
    assert.equal(loaded.sessions[0].agentId, 'agent-test');
    assert.deepEqual(loaded.sessions[0].msgs[1].usage, {
      hit: 10,
      miss: 20,
      output: 5,
      rounds: {
        0: { hit: 10, miss: 20, output: 5 },
      },
    });
    assert.deepEqual(loaded.sessions[0].msgs[1].steps[0].metrics, {
      startedAt: 100,
    });
    assert.deepEqual(loaded.sessions[0].msgs[1].steps[1].metrics, {
      startedAt: 100,
      durationMs: 250,
    });

    store.saveStructure({
      projects: [{ id: 'p1', name: 'Project 1' }],
      sessions: [
        {
          id: 's1',
          title: 'Chat 1',
          system: 'sys',
          projectId: 'p1',
          mcpDisabled: ['m2'],
          foldState: {
            openKey: null,
            collapsedProcessKeys: ['p:0', 'p:1'],
            viewMode: 'replies',
          },
          pendingQueue: [
            {
              text: 'edited question',
              skills: [
                { id: 'user:mine', name: 'My Skill', arguments: {} },
              ],
            },
          ],
          msgs: [],
        },
      ],
      current: 0,
      seq: 1,
    });

    loaded = store.loadChats();
    assert.deepEqual(loaded.sessions[0].mcpDisabled, ['m2']);
    assert.deepEqual(loaded.sessions[0].foldState, {
      openKey: null,
      collapsedProcessKeys: ['p:0', 'p:1'],
      contextCollapsed: [],
      viewMode: 'replies',
      contextFoldVersion: 1,
    });
    assert.deepEqual(loaded.sessions[0].pendingQueue, [
      {
        text: 'edited question',
        skills: [{ id: 'user:mine', name: 'My Skill', arguments: {} }],
        agentId: '',
      },
    ]);
    assert.equal(loaded.sessions[0].msgs.length, 2);
  });
});

test('structure saves keep missing sessions unless deletion is explicit', () => {
  withStoreDir(() => {
    store.saveChats({
      projects: [
        { id: 'p1', name: 'Keep' },
        { id: 'p2', name: 'Drop' },
      ],
      sessions: [
        {
          id: 's1',
          title: 'Keep Chat',
          system: 'sys',
          projectId: 'p1',
          msgs: [{ role: 'User', text: 'hi', request: null, steps: [], requests: [] }],
        },
        {
          id: 's2',
          title: 'Drop Chat',
          system: 'sys',
          projectId: 'p2',
          msgs: [{ role: 'User', text: 'bye', request: null, steps: [], requests: [] }],
        },
      ],
      current: 0,
      seq: 2,
    });

    store.saveStructure({
      projects: [{ id: 'p1', name: 'Keep' }],
      sessions: [
        {
          id: 's1',
          title: 'Keep Chat',
          system: 'sys',
          projectId: 'p1',
          msgs: [],
        },
      ],
      current: 0,
      seq: 2,
    });

    const loaded = store.loadChats();
    assert.deepEqual(
      loaded.projects.map((project) => project.id),
      ['p1']
    );
    assert.deepEqual(
      loaded.sessions.map((session) => session.id),
      ['s1', 's2']
    );
    assert.equal(loaded.sessions[0].msgs.length, 1);

    store.saveStructure({
      projects: [{ id: 'p1', name: 'Keep' }],
      sessions: [
        {
          id: 's1',
          title: 'Keep Chat',
          system: 'sys',
          projectId: 'p1',
          msgs: [],
        },
      ],
      current: 0,
      seq: 2,
      allowDeleteSessions: true,
    });
    assert.deepEqual(
      store.loadChats().sessions.map((session) => session.id),
      ['s1']
    );
  });
});

test('legacy chats.json migrates into sqlite and is kept as a backup', () => {
  withStoreDir((dir) => {
    fs.writeFileSync(
      path.join(dir, 'chats.json'),
      JSON.stringify({
        sessions: [
          {
            id: 'old-session',
            title: 'Old Chat',
            system: 'sys',
            msgs: [{ role: 'User', text: 'hello', request: null }],
          },
        ],
        current: 0,
        seq: 3,
      }),
      'utf8'
    );

    const loaded = store.loadChats();
    assert.equal(loaded.projects.length, 1);
    assert.equal(loaded.sessions.length, 1);
    assert.equal(
      loaded.sessions[0].projectId,
      loaded.projects[0].id
    );
    assert.equal(loaded.sessions[0].title, 'Old Chat');
    assert.equal(loaded.sessions[0].msgs[0].text, 'hello');
    assert.ok(fs.existsSync(path.join(dir, 'chats.json.pre-sqlite')));
    assert.ok(fs.existsSync(path.join(dir, 'chats.db')));
  });
});

test('clearSession removes messages and transient conversation state', () => {
  withStoreDir(() => {
    const id = store.createSession({
      id: 'clear-me',
      title: 'Clear Chat',
      system: 'sys',
      agentId: 'sub-programmer',
      projectId: null,
      pendingQueue: [],
    });
    store.appendMessage(id, 'User', 'hello', null);
    store.appendMessage(id, 'Agent', 'hi there', null);
    store.updateSessionGoal(id, {
      id: 'g1',
      objective: 'ship it',
      status: 'active',
    });
    store.updateSessionCompaction(id, {
      summary: 'summary',
      recent: 'recent',
      through: 1,
    });
    store.updateSessionPendingQueue(id, [
      { text: 'queued', skills: [], agentId: 'sub-programmer' },
    ]);
    assert.equal(store.getSession(id).msgs.length, 2);
    assert.equal(store.clearSession(id), true);
    const session = store.getSession(id);
    assert.deepEqual(session.msgs, []);
    assert.equal(session.goal, null);
    assert.equal(session.compaction, null);
    assert.deepEqual(session.pendingQueue, []);
    assert.equal(session.title, 'Chat');
  });
});

test('replaceSessionMessages keeps only the supplied messages', () => {
  withStoreDir(() => {
    const id = store.createSession({
      id: 'replace-me',
      title: 'Replace Chat',
      system: 'sys',
      agentId: 'sub-programmer',
      projectId: null,
      pendingQueue: [{ text: 'keep me', skills: [], agentId: 'sub-programmer' }],
    });
    store.appendMessage(id, 'User', 'old question', null);
    const answerSeq = store.appendMessage(id, 'Agent', 'old answer', null);
    store.updateMessage(id, answerSeq, {
      role: 'Agent',
      text: 'old answer',
      steps: [{ kind: 'text', text: 'old answer', round: 0 }],
      requests: [],
    });
    const seqs = store.replaceSessionMessages(id, [
      {
        role: 'Compact',
        text: '## Objective\n- new checkpoint',
        request: '',
        usage: { beforeTokens: 120, afterTokens: 40 },
      },
    ]);
    assert.deepEqual(seqs, [0]);
    const session = store.getSession(id);
    assert.equal(session.msgs.length, 1);
    assert.equal(session.msgs[0].role, 'Compact');
    assert.equal(session.msgs[0].text, '## Objective\n- new checkpoint');
    assert.equal(session.msgs[0].usage.beforeTokens, 120);
    assert.deepEqual(session.msgs[0].steps, []);
    assert.deepEqual(session.msgs[0].requests, []);
    assert.equal(session.pendingQueue.length, 1);
    assert.equal(session.pendingQueue[0].text, 'keep me');
  });
});

test('goal and compaction state round-trip through sqlite', () => {
  withStoreDir(() => {
    const chats = store.defaultChats();
    chats.projects.push({
      id: 'p1',
      name: 'Project 1',
      directories: ['C:\\work'],
    });
    chats.sessions.push({
      id: 's-goal',
      title: 'Goal Chat',
      system: 'sys',
      agentId: '',
      projectId: 'p1',
      mcpDisabled: [],
      pendingQueue: [],
      goal: {
        id: 'g1',
        objective: 'ship it',
        status: 'active',
        tokenBudget: 5000,
        tokensUsed: 12,
        turnsUsed: 1,
        maxTurns: 20,
      },
      compaction: {
        summary: '## Objective\n- ship it',
        recent: '[User]: go',
        through: 4,
      },
      msgs: [],
    });
    store.saveChats(chats);
    const loaded = store.loadChats();
    assert.equal(loaded.sessions[0].goal.objective, 'ship it');
    assert.equal(loaded.sessions[0].goal.tokenBudget, 5000);
    assert.equal(loaded.sessions[0].compaction.through, 4);
    assert.match(loaded.sessions[0].compaction.summary, /ship it/);

    const nextGoal = store.updateSessionGoal('s-goal', {
      ...loaded.sessions[0].goal,
      status: 'paused',
      statusReason: 'paused by user',
    });
    assert.equal(nextGoal.status, 'paused');
    const nextCompaction = store.updateSessionCompaction('s-goal', {
      ...loaded.sessions[0].compaction,
      through: 9,
    });
    assert.equal(nextCompaction.through, 9);
    const again = store.loadChats();
    assert.equal(again.sessions[0].goal.status, 'paused');
    assert.equal(again.sessions[0].compaction.through, 9);

    store.updateSessionGoal('s-goal', null);
    assert.equal(store.loadChats().sessions[0].goal, null);
  });
});

test('sessions always default to the built-in agent', () => {
  withStoreDir(() => {
    const chats = store.defaultChats();
    chats.projects.push({
      id: 'p1',
      name: 'Project 1',
      directories: ['C:\\work'],
    });
    chats.sessions.push({
      id: 's-agent',
      title: 'Agent Chat',
      system: 'sys',
      projectId: 'p1',
      mcpDisabled: [],
      pendingQueue: [],
      msgs: [],
    });
    store.saveChats(chats);
    const loaded = store.loadChats();
    assert.equal(loaded.sessions[0].agentId, 'sub-programmer');
  });
});

test('image references round-trip through messages and the pending queue', () => {
  withStoreDir(() => {
    const image = {
      id: 'a.png',
      url: '/api/attachments/a.png',
      mime: 'image/png',
      name: 'a.png',
      width: 10,
      height: 20,
      size: 30,
    };
    store.saveStructure({
      projects: [
        { id: 'p1', name: 'Project 1', directories: ['C:\\work'] },
      ],
      sessions: [
        {
          id: 's1',
          title: 'Chat 1',
          system: 'sys',
          agentId: 'basic',
          projectId: 'p1',
          frozen: false,
          mcpDisabled: [],
          pendingQueue: [{ text: '', images: [image], skills: [], agentId: '' }],
          msgs: [],
        },
      ],
      current: 0,
      seq: 1,
    });
    const loaded = store.loadChats();
    assert.deepEqual(loaded.sessions[0].pendingQueue[0].images, [image]);

    const seq = store.appendMessage('s1', 'User', 'again', null, null, [image]);
    store.updateMessage('s1', seq, {
      role: 'User',
      text: 'again',
      images: [image],
      request: null,
      steps: [],
      requests: [],
    });
    const session = store.getSession('s1');
    assert.deepEqual(session.msgs.at(-1).images, [image]);
  });
});

test('finished subagents and background tasks archive with the node', () => {
  withStoreDir(() => {
    store.saveStructure({
      projects: [
        { id: 'p1', name: 'Project 1', directories: ['C:\\work'] },
      ],
      sessions: [
        {
          id: 'root-1',
          title: 'Root',
          system: 'sys',
          agentId: 'basic',
          projectId: 'p1',
          frozen: false,
          subagent: false,
          mcpDisabled: [],
          msgs: [],
        },
        {
          id: 'child-1',
          title: 'Child',
          system: 'sys',
          agentId: 'basic',
          projectId: 'p1',
          frozen: true,
          subagent: true,
          parentSessionId: 'root-1',
          mcpDisabled: [],
          msgs: [],
        },
      ],
      current: 0,
      seq: 1,
    });

    assert.equal(store.archiveSubagent('child-1', 'done'), true);
    const child = store
      .loadChats()
      .sessions.find((session) => session.id === 'child-1');
    assert.ok(child.archivedAt);
    assert.equal(child.archivedStatus, 'done');

    assert.deepEqual(
      store.sessionSubtreeIds('root-1').sort(),
      ['child-1', 'root-1']
    );

    store.archiveBackgroundJob('child-1', {
      id: 'bg-1',
      sessionId: 'child-1',
      note: 'watch',
      command: 'npm run dev',
      cwd: 'C:\\work',
      status: 'done',
      exitCode: 0,
      startedAt: 1,
      endedAt: 2,
      output: 'ok',
      stderr: '',
      truncated: false,
    });
    const jobs = store.listArchivedJobs(['child-1']);
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].note, 'watch');
    assert.equal(store.getArchivedJob('bg-1').output, 'ok');

    const removed = store.deleteSessionsTree('root-1');
    assert.deepEqual(removed.sort(), ['child-1', 'root-1']);
    assert.equal(store.loadChats().sessions.length, 0);
    assert.equal(store.listArchivedJobs(['child-1']).length, 0);
  });
});

test('active runs list is exposed for the canvas', () => {
  withStoreDir(() => {
    store.saveStructure({
      projects: [
        { id: 'p1', name: 'Project 1', directories: ['C:\\work'] },
      ],
      sessions: [
        {
          id: 's1',
          title: 'One',
          system: 'sys',
          agentId: 'basic',
          projectId: 'p1',
          frozen: false,
          mcpDisabled: [],
          msgs: [],
        },
        {
          id: 's2',
          title: 'Two',
          system: 'sys',
          agentId: 'basic',
          projectId: 'p1',
          frozen: false,
          mcpDisabled: [],
          msgs: [],
        },
      ],
      current: 0,
      seq: 2,
    });
    store.createRun('run-1', 's1');
    store.createRun('run-2', 's2');
    store.updateRun('run-1', 'done');
    const runs = store.listActiveRuns();
    assert.deepEqual(
      runs.map((run) => run.sessionId),
      ['s2']
    );
    assert.equal(runs[0].status, 'running');
  });
});

test('manager and work node fields round-trip through sqlite', () => {
  withStoreDir(() => {
    store.saveStructure({
      projects: [
        { id: 'p1', name: 'Project 1', directories: ['C:\\work'] },
      ],
      sessions: [
        {
          id: 'm1',
          title: 'Renamed by chat',
          system: 'sys',
          agentId: 'manager',
          projectId: 'p1',
          nodeRole: 'manager',
          nodeConfig: {
            kind: 'manager',
            directories: ['C:\\work'],
            files: ['C:\\work\\outline.md'],
          },
          msgs: [],
        },
        {
          id: 'w1',
          title: 'Work',
          system: 'sys',
          agentId: 'basic',
          projectId: 'p1',
          nodeRole: 'work',
          managerId: 'm1',
          nodeConfig: {
            kind: 'work',
            task: 'read the files',
            tools: ['read'],
            skills: ['user:demo'],
            mcp: ['server-1'],
          },
          mcpDisabled: ['server-2'],
          msgs: [],
        },
      ],
      current: 0,
      seq: 2,
    });
    const manager = store.getSession('m1');
    const work = store.getSession('w1');
    assert.equal(manager.nodeRole, 'manager');
    assert.equal(manager.title, '产品经理');
    assert.equal(manager.managerId, null);
    assert.deepEqual(manager.nodeConfig.directories, [
      path.resolve('C:\\work'),
    ]);
    assert.equal(work.nodeRole, 'work');
    assert.equal(work.managerId, 'm1');
    assert.equal(work.nodeConfig.task, 'read the files');
    assert.deepEqual(work.nodeConfig.tools, ['read']);
    assert.deepEqual(work.mcpDisabled, ['server-2']);
    assert.deepEqual(
      store.listWorkNodes('m1').map((session) => session.id),
      ['w1']
    );
    store.updateSessionNode('w1', {
      nodeConfig: { ...work.nodeConfig, task: 'next task' },
    });
    assert.equal(store.getSession('w1').nodeConfig.task, 'next task');
    assert.equal(
      store.updateSessionNode('m1', { title: 'Another name' }).title,
      '产品经理'
    );
    assert.equal(store.detachWorkNodes('m1'), 1);
    assert.equal(store.getSession('w1').managerId, null);
  });
});

test('deleteManagerGroup removes work nodes, subagents and system nodes', () => {
  withStoreDir(() => {
    const manager = (id) => ({
      id,
      title: id,
      system: 'sys',
      agentId: 'manager',
      projectId: 'p1',
      nodeRole: 'manager',
      managerId: null,
      mcpDisabled: [],
      pendingQueue: [],
      msgs: [],
    });
    store.saveChats({
      projects: [{ id: 'p1', name: 'Project 1', directories: ['C:\\work'] }],
      sessions: [
        manager('m1'),
        manager('m2'),
        {
          id: 'w1',
          title: 'Work 1',
          system: 'sys',
          agentId: 'basic',
          projectId: 'p1',
          nodeRole: 'work',
          managerId: 'm1',
          mcpDisabled: [],
          pendingQueue: [],
          msgs: [],
        },
        {
          id: 'w2',
          title: 'Work 2',
          system: 'sys',
          agentId: 'basic',
          projectId: 'p1',
          nodeRole: 'work',
          managerId: 'm2',
          mcpDisabled: [],
          pendingQueue: [],
          msgs: [],
        },
        {
          id: 'sub1',
          title: 'Sub 1',
          system: 'sys',
          agentId: 'basic',
          projectId: 'p1',
          subagent: true,
          parentSessionId: 'w1',
          mcpDisabled: [],
          pendingQueue: [],
          msgs: [],
        },
      ],
      current: 0,
      seq: 5,
    });
    store.createSystemNode({
      id: 'sys-m1',
      managerId: 'm1',
      type: 'agile',
      status: 'idle',
      title: 'Agile',
    });
    store.createSystemNode({
      id: 'sys-m2',
      managerId: 'm2',
      type: 'agile',
      status: 'idle',
      title: 'Agile',
    });

    const group = store.deleteManagerGroup('m1');
    assert.deepEqual(
      new Set(group.sessionIds),
      new Set(['m1', 'w1', 'sub1'])
    );
    assert.deepEqual(group.systemNodeIds, ['sys-m1']);
    for (const id of ['m1', 'w1', 'sub1']) {
      assert.equal(store.getSession(id), null);
    }
    assert.ok(store.getSession('m2'));
    assert.ok(store.getSession('w2'));
    assert.equal(store.getSystemNode('sys-m1'), null);
    assert.ok(store.getSystemNode('sys-m2'));
  });
});

test('resetManagerGroup clears records but keeps the manager and project', () => {
  withStoreDir(() => {
    store.saveChats({
      projects: [{ id: 'p1', name: 'Project 1', directories: ['C:\\work'] }],
      sessions: [
        {
          id: 'm1',
          title: 'Manager',
          system: 'sys',
          agentId: 'manager',
          projectId: 'p1',
          nodeRole: 'manager',
          nodeConfig: {
            kind: 'manager',
            directories: ['C:\\work'],
            files: ['C:\\work\\old.md'],
            engineerCount: 4,
            task: 'old task',
            taskId: 'tsk-old',
            reportId: 'sys-old-report',
          },
          mcpDisabled: [],
          pendingQueue: [],
          msgs: [],
        },
        {
          id: 'w1',
          title: 'Worker',
          system: 'sys',
          agentId: 'basic',
          projectId: 'p1',
          nodeRole: 'work',
          managerId: 'm1',
          mcpDisabled: [],
          pendingQueue: [],
          msgs: [],
        },
        {
          id: 'sub1',
          title: 'Subagent',
          system: 'sys',
          agentId: 'basic',
          projectId: 'p1',
          subagent: true,
          parentSessionId: 'w1',
          mcpDisabled: [],
          pendingQueue: [],
          msgs: [],
        },
        {
          id: 'm2',
          title: 'Manager 2',
          system: 'sys',
          agentId: 'manager',
          projectId: 'p1',
          nodeRole: 'manager',
          mcpDisabled: [],
          pendingQueue: [],
          msgs: [],
        },
      ],
      current: 0,
      seq: 5,
    });
    store.appendMessage('m1', 'User', 'hello manager');
    store.appendMessage('w1', 'User', 'hello worker');
    store.createSystemNode({
      id: 'sys-m1',
      managerId: 'm1',
      type: 'agile',
      status: 'running',
      title: 'Agile',
    });
    store.createSystemNode({
      id: 'sys-m2',
      managerId: 'm2',
      type: 'agile',
      status: 'running',
      title: 'Agile',
    });

    const reset = store.resetManagerGroup('m1');
    assert.deepEqual(new Set(reset.workSessionIds), new Set(['w1', 'sub1']));
    assert.deepEqual(reset.systemNodeIds, ['sys-m1']);

    const manager = store.getSession('m1');
    assert.ok(manager);
    assert.equal(manager.title, '产品经理');
    assert.equal(manager.nodeRole, 'manager');
    assert.equal(manager.managerId, null);
    assert.equal(manager.msgs.length, 0);
    assert.deepEqual(manager.nodeConfig.directories, ['C:\\work']);
    assert.equal(manager.nodeConfig.engineerCount, 4);
    assert.equal(manager.nodeConfig.task, '');
    assert.equal(manager.nodeConfig.taskId, null);
    assert.equal(manager.nodeConfig.reportId, null);
    assert.deepEqual(manager.nodeConfig.files, []);

    assert.equal(store.getSession('w1'), null);
    assert.equal(store.getSession('sub1'), null);
    assert.equal(store.getSystemNode('sys-m1'), null);
    assert.ok(store.getSession('m2'));
    assert.ok(store.getSystemNode('sys-m2'));
    assert.ok(store.loadChats().projects.some((project) => project.id === 'p1'));
  });
});

test('cleanupOrphans removes unattached work chats and orphan system nodes', () => {
  withStoreDir(() => {
    store.saveChats({
      projects: [{ id: 'p1', name: 'Project 1', directories: ['C:\\work'] }],
      sessions: [
        {
          id: 'm1',
          title: 'Manager',
          system: 'sys',
          agentId: 'manager',
          projectId: 'p1',
          nodeRole: 'manager',
          mcpDisabled: [],
          pendingQueue: [],
          msgs: [],
        },
        {
          id: 'orphan',
          title: 'Chat',
          system: 'sys',
          agentId: 'research',
          projectId: 'p1',
          nodeRole: 'work',
          managerId: null,
          mcpDisabled: [],
          pendingQueue: [],
          msgs: [],
        },
      ],
      current: 0,
      seq: 2,
    });
    store.createSystemNode({
      id: 'sys-m1',
      managerId: 'm1',
      type: 'agile',
      status: 'running',
      title: 'Agile',
    });
    store.createSystemNode({
      id: 'sys-orphan',
      managerId: 'missing-manager',
      type: 'agile',
      status: 'running',
      title: 'Agile',
    });

    const cleaned = store.cleanupOrphans();
    assert.deepEqual(cleaned.workSessionIds, ['orphan']);
    assert.deepEqual(cleaned.systemNodeIds, ['sys-orphan']);
    assert.equal(store.getSession('orphan'), null);
    assert.equal(store.getSystemNode('sys-orphan'), null);
    assert.ok(store.getSession('m1'));
    assert.ok(store.getSystemNode('sys-m1'));
  });
});

test('structure saves refuse to wipe every session by accident', () => {
  withStoreDir(() => {
    store.saveStructure({
      projects: [
        { id: 'p1', name: 'Project 1', directories: ['C:\\work'] },
      ],
      sessions: [
        {
          id: 's1',
          title: 'Chat 1',
          system: 'sys',
          agentId: 'basic',
          projectId: 'p1',
          msgs: [],
        },
      ],
      current: 0,
      seq: 1,
    });
    assert.throws(
      () =>
        store.saveStructure({
          projects: [
            { id: 'p1', name: 'Project 1', directories: ['C:\\work'] },
          ],
          sessions: [],
          current: 0,
          seq: 1,
        }),
      /refusing to replace existing sessions/
    );
    assert.equal(store.loadChats().sessions.length, 1);
    store.saveStructure({
      projects: [],
      sessions: [],
      current: 0,
      seq: 1,
      allowEmpty: true,
      allowDeleteSessions: true,
    });
    assert.equal(store.loadChats().sessions.length, 0);
  });
});
