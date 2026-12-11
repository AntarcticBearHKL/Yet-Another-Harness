'use strict';

const fs = require('node:fs');
const path = require('node:path');
const store = require('../src/store');
const {
  normalizeConfig,
  publicModels,
} = require('../llm-gateway/src/config');

const FLASH_MODEL_ID = 'deepseek-v4.1-flash';
const FLASH_MODEL_NAME = 'deepseek-v4.1-flash';
const FLASH_PROVIDER = 'opencode-go';
const FLASH_LABEL = 'DeepSeek V4.1 Flash';

function configFile() {
  const override = String(process.env.YAH_LLM_CONFIG || '').trim();
  if (override) return path.resolve(override);
  return store.dataPath('llm.json');
}

function canonicalRaw() {
  const tasks = normalizeConfig({}).tasks;
  return {
    models: [
      {
        id: FLASH_MODEL_ID,
        label: FLASH_LABEL,
        description: '所有任务统一使用的唯一模型',
        provider: FLASH_PROVIDER,
        model: FLASH_MODEL_NAME,
        apiKeyFromRequest: true,
        tasks,
      },
    ],
    routes: Object.fromEntries(
      tasks.map((task) => [task, FLASH_MODEL_ID])
    ),
    defaultModel: FLASH_MODEL_ID,
  };
}

function canonicalConfig() {
  return normalizeConfig(canonicalRaw());
}

function canonicalText() {
  return `${JSON.stringify(canonicalRaw(), null, 2)}\n`;
}

function syncConfigFile(file) {
  const target = path.resolve(String(file || ''));
  if (!target) return;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const text = canonicalText();
  try {
    if (fs.readFileSync(target, 'utf8') === text) return;
  } catch {
    /* file missing or unreadable: rewrite it */
  }
  fs.writeFileSync(target, text, 'utf8');
}

function viewOf(config, file) {
  return {
    ok: true,
    configFile: file,
    models: publicModels(config),
    routes: { ...config.routes },
    defaultModel: config.defaultModel,
    tasks: [...config.tasks],
  };
}

function getConfig() {
  const file = configFile();
  syncConfigFile(file);
  return canonicalConfig();
}

function view() {
  const file = configFile();
  syncConfigFile(file);
  return viewOf(canonicalConfig(), file);
}

function save() {
  const file = configFile();
  syncConfigFile(file);
  return viewOf(canonicalConfig(), file);
}

module.exports = {
  configFile,
  getConfig,
  view,
  save,
  FLASH_MODEL_ID,
  FLASH_MODEL_NAME,
  FLASH_PROVIDER,
  FLASH_LABEL,
};
