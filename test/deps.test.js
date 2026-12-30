import test from 'node:test';
import assert from 'node:assert';

import { buildDeps, validateRequiredEnv } from '../lib/deps.js';
import { logger } from '../lib/logger.js';

/** @typedef {import('../lib/types.js').ChatMessage} ChatMessage */

function makeStubApp() {
  return {
    client: {
      reactions: {
        async add() {},
        async remove() {},
      },
    },
    message() {},
    command() {},
    event() {},
    action() {},
    async start() {},
    async stop() {},
  };
}

function makeStubStore() {
  /** @type {Map<string, ChatMessage[]>} */
  const map = new Map();
  return {
    /** @param {string} k */
    async get(k) {
      return map.get(k);
    },
    /**
     * @param {string} k
     * @param {ChatMessage[]} v
     */
    async set(k, v) {
      map.set(k, v);
      return true;
    },
    /** @param {string} k */
    async delete(k) {
      return map.delete(k);
    },
  };
}

test('validateRequiredEnv exits on missing vars and warns when GEMINI_API_KEY is absent on ollama', (t) => {
  /** @type {number[]} */
  const exitCodes = [];
  /** @type {string[]} */
  const warnings = [];
  t.mock.method(logger, 'error', () => {});
  t.mock.method(logger, 'warn', (/** @type {unknown[]} */ ...args) => {
    warnings.push(args.map(String).join(' '));
  });

  validateRequiredEnv({}, (code = 0) => exitCodes.push(code));
  assert.deepStrictEqual(exitCodes, [1]);

  validateRequiredEnv(
    {
      SLACK_BOT_TOKEN: 'xoxb-1',
      SLACK_APP_TOKEN: 'xapp-1',
      SLACK_BOT_USER_NAME: 'Data',
      CHAT_BACKEND: 'ollama',
    },
    (code = 0) => exitCodes.push(code)
  );
  assert.deepStrictEqual(exitCodes, [1]);
  assert.ok(warnings.some((w) => /GEMINI_API_KEY/.test(w)));

  validateRequiredEnv(
    {
      SLACK_BOT_TOKEN: 'xoxb-1',
      SLACK_APP_TOKEN: 'xapp-1',
      SLACK_BOT_USER_NAME: 'Data',
      CHAT_BACKEND: 'gemini',
    },
    (code = 0) => exitCodes.push(code)
  );
  assert.deepStrictEqual(exitCodes, [1, 1]);
});

test('buildDeps safely falls back on non-numeric MEMORY_TTL_HOURS and LLM_TIMEOUT_MS', () => {
  const deps = buildDeps(
    { app: makeStubApp(), convoStore: makeStubStore() },
    {
      SLACK_BOT_TOKEN: 'xoxb-1',
      SLACK_APP_TOKEN: 'xapp-1',
      SLACK_BOT_USER_NAME: 'Data',
      CHAT_BACKEND: 'ollama',
      MEMORY_TTL_HOURS: 'not-a-number',
      LLM_TIMEOUT_MS: '-5',
      HEALTH_PORT: '8080',
      STREAM_REPLIES: 'false',
    }
  );
  assert.strictEqual(deps.botName, 'Data');
  assert.strictEqual(deps.streamReplies, false);
  assert.strictEqual(deps.memoryTtlHours, 24);
  assert.strictEqual(deps.healthPort, 8080);
  assert.ok(deps.imageBreaker);
  assert.strictEqual(deps.chat.backend, 'ollama');
});

test('buildDeps throws on unknown CHAT_BACKEND', () => {
  assert.throws(
    () =>
      buildDeps(
        { app: makeStubApp(), convoStore: makeStubStore() },
        {
          SLACK_BOT_TOKEN: 'xoxb-1',
          SLACK_APP_TOKEN: 'xapp-1',
          SLACK_BOT_USER_NAME: 'Data',
          CHAT_BACKEND: 'warp-core',
        }
      ),
    /Unknown CHAT_BACKEND/
  );
});
