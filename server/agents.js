'use strict';

const {
  MANAGER_AGENT,
  ROLE_SUBAGENTS,
  DEFAULT_AGENT_ID,
} = require('../src/agent-defaults');

function cloneAgent(agent) {
  return {
    ...agent,
    tools: Array.isArray(agent.tools) ? [...agent.tools] : agent.tools,
    builtin: true,
  };
}

function builtinAgents() {
  return [MANAGER_AGENT, ...ROLE_SUBAGENTS].map(cloneAgent);
}

function loadAgents() {
  return builtinAgents();
}

function getAgent(id) {
  const key = String(id || '').trim();
  const agents = builtinAgents();
  if (!key) {
    return agents.find((agent) => agent.id === DEFAULT_AGENT_ID) || agents[0];
  }
  return (
    agents.find((agent) => agent.id === key) ||
    agents.find((agent) => agent.name === key) ||
    agents.find(
      (agent) => agent.name.toLowerCase() === key.toLowerCase()
    ) ||
    null
  );
}

module.exports = {
  loadAgents,
  getAgent,
};
