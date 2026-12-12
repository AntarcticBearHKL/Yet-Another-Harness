'use strict';

const crypto = require('node:crypto');
const {
  LEAD_ENGINEER_AGENT_ID,
} = require('../src/agent-defaults');
const backgroundTools = require('../src/tools/process');

function systemNodeId() {
  return `sys-${crypto.randomUUID()}`;
}

function createSystemNodeService({
  store,
  runner,
  canvasStore,
  createEngineer,
  closeEngineer,
  ensureWorktree,
  getAgent,
  ticketForSession,
  notify,
} = {}) {
  const watched = new Map();
  let timer = null;
  let ticking = false;
  let started = false;

  function publish(managerId, nodeId) {
    try {
      notify?.({ type: 'systemnodes.changed', managerId, nodeId });
    } catch {
      /* ignore */
    }
  }

  function createNode(input = {}) {
    const node = store.createSystemNode({
      id: input.id || systemNodeId(),
      managerId: input.managerId,
      type: input.type,
      status: input.status || 'idle',
      title: input.title || input.type,
      missionId: input.missionId || null,
      taskId: input.taskId || null,
      sessionId: input.sessionId || null,
      payload: input.payload || {},
    });
    publish(node.managerId, node.id);
    return node;
  }

  function updateNode(id, patch = {}) {
    const node = store.updateSystemNode(id, patch);
    if (node) publish(node.managerId, node.id);
    return node;
  }

  function findNode(managerId, type, predicate = null) {
    return (
      store
        .listSystemNodes(managerId)
        .find(
          (node) =>
            node.type === type && (!predicate || predicate(node))
        ) || null
    );
  }

  function appendStep(node, message, extra = {}) {
    if (!node?.id) return node;
    const current = store.getSystemNode(node.id);
    if (!current) return node;
    const steps = Array.isArray(current.payload?.steps)
      ? current.payload.steps
      : [];
    steps.push({
      at: Date.now(),
      message: String(message || ''),
      ...extra,
    });
    return updateNode(current.id, {
      payload: {
        ...(current.payload || {}),
        steps: steps.slice(-100),
      },
    });
  }

  function managerSession(managerId) {
    const session = store.getSession(managerId);
    return session && session.nodeRole === 'manager' ? session : null;
  }

  function managerEngineerCount(manager) {
    return Math.max(
      3,
      Math.min(12, Math.round(Number(manager?.nodeConfig?.engineerCount) || 3))
    );
  }

  function leadAgent() {
    return getAgent?.(LEAD_ENGINEER_AGENT_ID) || null;
  }

  async function ensureManagerEngineers(manager) {
    const count = managerEngineerCount(manager);
    let engineers = store
      .listWorkNodesMeta(manager.id)
      .filter(
        (session) =>
          session.nodeConfig?.engineer === true && !session.archivedAt
      )
      .sort(
        (left, right) =>
          (Number(left.nodeConfig?.engineerIndex) || 0) -
          (Number(right.nodeConfig?.engineerIndex) || 0)
      );
    for (let index = 1; index <= count; index += 1) {
      if (
        engineers.some(
          (session) => Number(session.nodeConfig?.engineerIndex) === index
        )
      ) {
        continue;
      }
      if (typeof createEngineer !== 'function') break;
      try {
        const created = await createEngineer(manager, index);
        if (created?.workNode) engineers.push(created.workNode);
      } catch (engineerError) {
        throw new Error(`create engineer failed: ${engineerError.message}`);
      }
    }
    engineers = engineers
      .filter(
        (session) => Number(session.nodeConfig?.engineerIndex) <= count
      )
      .sort(
        (left, right) =>
          (Number(left.nodeConfig?.engineerIndex) || 0) -
          (Number(right.nodeConfig?.engineerIndex) || 0)
      );
    const leadAgentConfig = leadAgent();
    for (const engineer of engineers) {
      const index = Number(engineer.nodeConfig?.engineerIndex) || 0;
      if (index === 1 && leadAgentConfig) {
        const needsUpdate =
          engineer.title !== '架构师' ||
          engineer.agentId !== leadAgentConfig.id ||
          engineer.nodeConfig?.lead !== true;
        if (needsUpdate) {
          const updated = store.updateSessionNode(engineer.id, {
            title: '架构师',
            agentId: leadAgentConfig.id,
            nodeConfig: {
              ...(engineer.nodeConfig || {}),
              lead: true,
              tools: [...(leadAgentConfig.tools || [])],
            },
          });
          if (updated) Object.assign(engineer, updated);
          publish(manager.id, engineer.id);
        }
        continue;
      }
      if (index >= 2) {
        const workerNumber = Math.max(1, index - 1);
        const workerTitle = `工程师 ${workerNumber}`;
        const currentTitle = String(engineer.title || '').trim();
        const separator = currentTitle.indexOf(' · ');
        const baseTitle =
          separator >= 0 ? currentTitle.slice(0, separator) : currentTitle;
        if (!baseTitle || /^工程师\s*\d+$/.test(baseTitle)) {
          const suffix =
            separator >= 0 ? currentTitle.slice(separator) : '';
          const nextTitle = `${workerTitle}${suffix}`.slice(0, 120);
          if (nextTitle !== currentTitle) {
            const updated = store.updateSessionNode(engineer.id, {
              title: nextTitle,
            });
            if (updated) Object.assign(engineer, updated);
            publish(manager.id, engineer.id);
          }
        }
      }
      if (
        index >= 2 &&
        typeof ensureWorktree === 'function' &&
        !(Array.isArray(engineer.nodeConfig?.branches) &&
          engineer.nodeConfig.branches.length > 0) &&
        !runner.activeRunForSession?.(engineer.id)
      ) {
        try {
          const updated = ensureWorktree(manager, engineer);
          if (updated) Object.assign(engineer, updated);
        } catch (worktreeError) {
          console.error('ensure engineer worktree failed', worktreeError);
        }
      }
    }
    const extras = store
      .listWorkNodesMeta(manager.id)
      .filter(
        (session) =>
          session.nodeConfig?.engineer === true &&
          !session.archivedAt &&
          Number(session.nodeConfig?.engineerIndex) > count &&
          !runner.activeRunForSession?.(session.id)
      );
    for (const extra of extras) {
      if (typeof closeEngineer !== 'function') break;
      try {
        await closeEngineer(manager, extra.id);
      } catch (closeError) {
        console.error('retire engineer failed', closeError);
      }
    }
    return engineers;
  }

  function ensureBackgroundNode(manager) {
    let node = findNode(manager.id, 'background');
    if (!node) {
      node = createNode({
        managerId: manager.id,
        type: 'background',
        status: 'idle',
        title: '后台',
        payload: {
          projectId: manager.projectId,
          jobs: [],
          running: 0,
          createdAt: Date.now(),
        },
      });
    }
    return node;
  }

  function refreshBackgroundNode(manager) {
    const node = ensureBackgroundNode(manager);
    const jobs = backgroundTools.listJobs(manager.projectId);
    const running = jobs.filter((job) => job.running).length;
    const signature = JSON.stringify(
      jobs.map((job) => [
        job.id,
        job.status,
        job.running,
        job.endedAt,
        job.note,
        job.creatorSessionId,
        job.creatorTitle,
        job.command,
        job.cwd,
      ])
    );
    const status = running > 0 ? 'running' : 'idle';
    if (node.payload?.signature === signature && node.status === status) {
      return node;
    }
    return updateNode(node.id, {
      status,
      payload: {
        ...(node.payload || {}),
        projectId: manager.projectId,
        jobs,
        running,
        signature,
        updatedAt: Date.now(),
      },
    });
  }

  function ownerManager(session) {
    if (!session) return null;
    if (session.nodeRole === 'manager') return managerSession(session.id);
    if (session.managerId) return managerSession(session.managerId);
    return null;
  }

  function createApprovalNode(session, payload = {}) {
    const manager = ownerManager(session);
    if (!manager) return null;
    const approvalId = String(payload.id || '').trim();
    if (!approvalId) return null;
    const existing = findNode(
      manager.id,
      'approval',
      (node) => node.payload?.approvalId === approvalId
    );
    if (existing) return existing;
    return createNode({
      managerId: manager.id,
      type: 'approval',
      status: 'pending',
      title: `审批 · ${payload.tool || 'action'}`,
      taskId: session.nodeConfig?.taskId || null,
      sessionId: session.id,
      payload: {
        approvalId,
        tool: String(payload.tool || 'action'),
        path: String(payload.path || ''),
        allowedDirs: Array.isArray(payload.allowedDirs)
          ? payload.allowedDirs.map(String).slice(0, 50)
          : [],
        blockedBy: {
          sessionId: session.id,
          title: session.title || 'worker',
        },
        requestedAt: Date.now(),
        sourceTitle: session.title || '',
        steps: [
          {
            at: Date.now(),
            message: `请求审批：${String(payload.tool || 'action')}${
              payload.path ? ` · ${payload.path}` : ''
            }`,
          },
        ],
      },
    });
  }

  function updateApprovalNode(payload = {}) {
    const approvalId = String(payload.id || '').trim();
    if (!approvalId) return;
    for (const node of store.listSystemNodes()) {
      if (node.type !== 'approval') continue;
      if (node.payload?.approvalId !== approvalId) continue;
      updateNode(node.id, {
        status: payload.approved === true ? 'approved' : 'denied',
        payload: {
          ...(node.payload || {}),
          decidedAt: Date.now(),
          reason: String(payload.reason || ''),
        },
      });
      appendStep(
        store.getSystemNode(node.id),
        payload.approved === true ? '审批已通过' : '审批已拒绝',
        { kind: 'decision' }
      );
    }
  }

  function createQuestionNode(session, payload = {}) {
    const manager = ownerManager(session);
    if (!manager) return null;
    const questionId = String(payload.id || '').trim();
    if (!questionId) return null;
    const existing = findNode(
      manager.id,
      'questionnaire',
      (node) => node.payload?.questionId === questionId
    );
    if (existing) return existing;
    const questions = Array.isArray(payload.questions) ? payload.questions : [];
    const header = String(questions[0]?.header || session.title || '询问').trim();
    let ticketId = '';
    try {
      ticketId = String(ticketForSession?.(session)?.id || '').trim();
    } catch {
      ticketId = '';
    }
    return createNode({
      managerId: manager.id,
      type: 'questionnaire',
      status: 'pending',
      title: `询问 · ${header}`,
      taskId: session.nodeConfig?.taskId || null,
      sessionId: session.id,
      payload: {
        questionId,
        questions,
        mode: String(payload.mode || 'blocking'),
        timeoutSeconds: Number(payload.timeoutSeconds) || 0,
        sourceTitle: session.title || '',
        requestedAt: Date.now(),
        ticketId: ticketId || null,
      },
    });
  }

  function updateQuestionNode(payload = {}) {
    const questionId = String(payload.id || '').trim();
    if (!questionId) return;
    for (const node of store.listSystemNodes()) {
      if (node.type !== 'questionnaire') continue;
      if (node.payload?.questionId !== questionId) continue;
      updateNode(node.id, {
        status: 'resolved',
        payload: {
          ...(node.payload || {}),
          resolvedAt: Date.now(),
          answers: payload.answers || null,
          cancelled: payload.cancelled === true,
          timedOut: payload.timedOut === true,
          resolvedBy: payload.timedOut
            ? 'llm'
            : payload.cancelled === true
              ? 'none'
              : 'user',
        },
      });
      appendStep(store.getSystemNode(node.id), '询问已处理', {
        kind: 'decision',
      });
    }
  }

  function watchWorkNode(session) {
    if (!session?.id || watched.has(session.id)) return;
    const unsubscribe = runner.subscribe(session.id, (event) => {
      if (!event) return;
      const current = store.getSession(session.id) || session;
      if (event.type === 'tool.approval') {
        createApprovalNode(current, event.payload);
      } else if (event.type === 'tool.approval.resolved') {
        updateApprovalNode(event.payload);
      } else if (event.type === 'tool.question') {
        createQuestionNode(current, event.payload);
      } else if (event.type === 'tool.question.resolved') {
        updateQuestionNode(event.payload);
      }
    });
    watched.set(session.id, unsubscribe);
  }

  function unwatchWorkNode(sessionId) {
    const key = String(sessionId || '').trim();
    const unsubscribe = watched.get(key);
    if (!unsubscribe) return;
    try {
      unsubscribe();
    } catch {
      /* ignore */
    }
    watched.delete(key);
  }

  function action(nodeId, actionName, input = {}) {
    const node = store.getSystemNode(nodeId);
    if (!node) throw new Error('system node not found');
    const name = String(actionName || '').trim();
    if (node.type === 'approval') {
      if (name !== 'approve' && name !== 'deny') {
        throw new Error(`unknown approval action: ${name}`);
      }
      const approved = name === 'approve';
      const approvalId = String(node.payload?.approvalId || '').trim();
      if (!approvalId) throw new Error('approval id is missing');
      runner.resolveApproval(approvalId, approved);
      const updated = updateNode(node.id, {
        status: approved ? 'approved' : 'denied',
        payload: {
          ...(node.payload || {}),
          decidedAt: Date.now(),
          decision: approved ? 'approved' : 'denied',
        },
      });
      return appendStep(
        updated,
        approved ? '审批已通过' : '审批已拒绝',
        { kind: 'decision' }
      );
    }
    if (node.type === 'background') {
      if (name !== 'stop') {
        throw new Error(`unknown background action: ${name}`);
      }
      const manager = managerSession(node.managerId);
      if (!manager) throw new Error('manager not found');
      const jobId = String(input.jobId || input.id || '').trim();
      if (!jobId) throw new Error('jobId is required');
      const job = backgroundTools.cancelJob(jobId, manager.projectId);
      if (!job) throw new Error('background task not found');
      const updated = refreshBackgroundNode(manager);
      return appendStep(
        updated,
        `后台服务已停止：${job.note || job.id}`,
        { kind: 'control', jobId: job.id }
      );
    }
    throw new Error(`system node has no actions: ${node.type}`);
  }

  function list(managerId = '') {
    return store.listSystemNodes(managerId);
  }

  function closeStaleApprovals() {
    if (typeof runner?.isApprovalPending !== 'function') return 0;
    let closed = 0;
    for (const node of store.listSystemNodes()) {
      if (node.type !== 'approval' || node.status !== 'pending') continue;
      const approvalId = String(node.payload?.approvalId || '').trim();
      if (approvalId && runner.isApprovalPending(approvalId)) continue;
      updateNode(node.id, {
        status: 'closed',
        payload: {
          ...(node.payload || {}),
          decision: 'run ended before approval',
          closedAt: Date.now(),
        },
      });
      closed += 1;
    }
    return closed;
  }

  function closeStaleQuestions() {
    if (typeof runner?.isQuestionPending !== 'function') return 0;
    let closed = 0;
    for (const node of store.listSystemNodes()) {
      if (node.type !== 'questionnaire' || node.status !== 'pending') continue;
      const questionId = String(node.payload?.questionId || '').trim();
      if (questionId && runner.isQuestionPending(questionId)) continue;
      updateNode(node.id, {
        status: 'closed',
        payload: {
          ...(node.payload || {}),
          cancelled: true,
          closedReason: 'run ended before the question was answered',
          closedAt: Date.now(),
        },
      });
      closed += 1;
    }
    return closed;
  }

  function removeLegacyNodes() {
    for (const node of store.listSystemNodes()) {
      if (!['agile', 'orchestrator'].includes(node.type)) {
        continue;
      }
      try {
        store.deleteSystemNode(node.id);
      } catch {
        /* best effort */
      }
    }
  }

  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      const managers = store.listManagerSessions();
      for (const manager of managers) {
        refreshBackgroundNode(manager);
        watchWorkNode(manager);
      }
    } finally {
      ticking = false;
    }
  }

  function start() {
    if (started) return;
    started = true;
    removeLegacyNodes();
    closeStaleApprovals();
    closeStaleQuestions();
    timer = setInterval(() => void tick(), 1500);
    timer.unref?.();
    void tick();
  }

  function stop() {
    started = false;
    if (timer) clearInterval(timer);
    timer = null;
    for (const unsubscribe of watched.values()) {
      try {
        unsubscribe();
      } catch {
        /* ignore */
      }
    }
    watched.clear();
  }

  return {
    createNode,
    updateNode,
    list,
    ensureManagerEngineers,
    ensureBackgroundNode,
    refreshBackgroundNode,
    watchWorkNode,
    unwatchWorkNode,
    action,
    closeStaleApprovals,
    closeStaleQuestions,
    tick,
    start,
    stop,
  };
}

module.exports = { createSystemNodeService };
