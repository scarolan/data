import test from 'node:test';
import assert from 'node:assert';

import {
  buildStatusResponse,
  collectStatusDiagnostics,
  formatUptime,
  handleStatusCommand,
  handleStatusMention,
  isStatusRequest,
  sanitizeDiagnosticText,
} from '../lib/status.js';

/** @typedef {import('../lib/types.js').ChatMessage} ChatMessage */
/** @typedef {import('../lib/types.js').ConvoStore} ConvoStore */
/** @typedef {import('../lib/types.js').SayPayload} SayPayload */
/** @typedef {import('../lib/types.js').SlackRespondPayload} SlackRespondPayload */

/**
 * @param {Record<string, ChatMessage[]>} [initial]
 * @returns {ConvoStore & { data: Map<string, ChatMessage[]> }}
 */
function makeFakeConvoStore(initial = {}) {
  /** @type {Map<string, ChatMessage[]>} */
  const data = new Map(Object.entries(initial));
  return {
    data,
    async get(key) {
      return data.get(key);
    },
    async set(key, value) {
      data.set(key, value);
      return true;
    },
    async delete(key) {
      return data.delete(key);
    },
  };
}

/**
 * @param {Partial<import('../lib/types.js').AppDeps>} [overrides]
 */
function makeStatusDeps(overrides = {}) {
  return {
    botName: 'Data',
    chat: {
      backend: 'ollama',
      model: 'gemma4:26b-a4b-it-qat',
      async chat() {
        return { text: 'ok' };
      },
    },
    convoStore: makeFakeConvoStore(),
    streamReplies: true,
    memoryTtlHours: 24,
    ...overrides,
  };
}

test('isStatusRequest matches standalone status/diagnostics mentions without hijacking chat', () => {
  assert.ok(isStatusRequest('<@B1> status'));
  assert.ok(isStatusRequest('<@B1> STATUS!'));
  assert.ok(isStatusRequest('<@B1> status?'));
  assert.ok(isStatusRequest('<@B1> status report'));
  assert.ok(isStatusRequest('<@B1> system status.'));
  assert.ok(isStatusRequest('<@B1> diag'));
  assert.ok(isStatusRequest('<@B1> diagnostics'));
  assert.ok(isStatusRequest('  status  '));

  assert.ok(!isStatusRequest('<@B1> what is the status of the deployment?'));
  assert.ok(!isStatusRequest('<@B1> explain HTTP 503 status codes'));
  assert.ok(!isStatusRequest('<@B1> run diagnostics on the warp core'));
  assert.ok(!isStatusRequest('<@B1> status of Redis'));
  assert.ok(!isStatusRequest(''));
  assert.ok(!isStatusRequest(undefined));
});

test('formatUptime formats seconds, minutes, hours, days, and invalid values cleanly', () => {
  assert.strictEqual(formatUptime(0), '0s');
  assert.strictEqual(formatUptime(42.9), '42s');
  assert.strictEqual(formatUptime(60), '1m 0s');
  assert.strictEqual(formatUptime(125), '2m 5s');
  assert.strictEqual(formatUptime(3_661), '1h 1m 1s');
  assert.strictEqual(formatUptime(90_061), '1d 1h 1m');
  assert.strictEqual(formatUptime(-5), '0s');
  assert.strictEqual(formatUptime(Number.NaN), '0s');
  assert.strictEqual(formatUptime(Number.POSITIVE_INFINITY), '0s');
});

test('sanitizeDiagnosticText redacts Slack tokens, API keys, Bearer headers, and credentialed URLs', () => {
  const dirty = [
    'bot=xoxb-123456-abcdef',
    'app=xapp-1-A123-456-secret',
    'gemini=AIzaSyDummyKeyValue1234567890abcd',
    'openai=sk-proj1234567890abcdef1234',
    'Authorization: Bearer super_secret_token',
    'redis://admin:s3cr3tPass@redis.internal:6379',
    'redis://:onlypass@redis.internal:6379',
    'https://user:topsecret@ollama.local:11434/api',
    'amqp://svcuser@broker.local/vhost',
    'api_key=my_hidden_key',
    'password=hunter2',
  ].join(' | ');

  const cleaned = sanitizeDiagnosticText(dirty);

  for (const secret of [
    'xoxb-123456-abcdef',
    'xapp-1-A123-456-secret',
    'AIzaSyDummyKeyValue1234567890abcd',
    'sk-proj1234567890abcdef1234',
    'super_secret_token',
    's3cr3tPass',
    'onlypass',
    'topsecret',
    'svcuser@',
    'my_hidden_key',
    'hunter2',
  ]) {
    assert.ok(
      !cleaned.includes(secret),
      `expected secret "${secret}" to be redacted in: ${cleaned}`
    );
  }
  assert.match(cleaned, /\[REDACTED\]/);
});

test('collectStatusDiagnostics gathers accurate Ollama runtime metadata and DM turns', async () => {
  const convoStore = makeFakeConvoStore({
    'convo:U1': [
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'greetings' },
      { role: 'user', content: 'warp factor?' },
      { role: 'assistant', content: 'warp 9' },
    ],
  });
  let ticks = 1000;
  const diag = await collectStatusDiagnostics({
    deps: makeStatusDeps({ convoStore, streamReplies: true, memoryTtlHours: 48 }),
    userId: 'U1',
    channelId: 'D1',
    channelType: 'im',
    uptimeSeconds: 3_725,
    now: () => {
      ticks += 5;
      return ticks;
    },
  });

  assert.strictEqual(diag.botName, 'Data');
  assert.strictEqual(diag.backend, 'ollama');
  assert.strictEqual(diag.model, 'gemma4:26b-a4b-it-qat');
  assert.strictEqual(diag.streamReplies, true);
  assert.strictEqual(diag.turnCount, 2);
  assert.strictEqual(diag.dmTurnCount, 2);
  assert.strictEqual(diag.channelTurnCount, 0);
  assert.strictEqual(diag.memoryTtlHours, 48);
  assert.strictEqual(diag.uptimeSeconds, 3_725);
  assert.strictEqual(diag.redisStatus, 'ok');
  assert.strictEqual(diag.redisLatencyMs, 5);
  assert.strictEqual(diag.redisError, undefined);
});

test('collectStatusDiagnostics counts both channel and DM memory turns for Gemini backend', async () => {
  const convoStore = makeFakeConvoStore({
    'convo:U1': [
      { role: 'user', content: 'dm1' },
      { role: 'assistant', content: 'reply1' },
    ],
    'convo:U1:channel:C1': [
      { role: 'user', content: 'ch1' },
      { role: 'assistant', content: 'chreply1' },
      { role: 'user', content: 'ch2' },
      { role: 'assistant', content: 'chreply2' },
    ],
  });

  const diag = await collectStatusDiagnostics({
    deps: makeStatusDeps({
      convoStore,
      streamReplies: false,
      memoryTtlHours: 1,
      chat: {
        backend: 'gemini',
        model: 'gemini-3-flash-latest',
        async chat() {
          return { text: 'ok' };
        },
      },
    }),
    userId: 'U1',
    channelId: 'C1',
    channelType: 'channel',
    uptimeSeconds: 95,
  });

  assert.strictEqual(diag.backend, 'gemini');
  assert.strictEqual(diag.model, 'gemini-3-flash-latest');
  assert.strictEqual(diag.streamReplies, false);
  assert.strictEqual(diag.dmTurnCount, 1);
  assert.strictEqual(diag.channelTurnCount, 2);
  assert.strictEqual(diag.turnCount, 3);
  assert.strictEqual(diag.memoryTtlHours, 1);
  assert.strictEqual(diag.redisStatus, 'ok');
});

test('collectStatusDiagnostics applies safe defaults when optional metadata is missing', async () => {
  const diag = await collectStatusDiagnostics({
    deps: makeStatusDeps({
      botName: undefined,
      memoryTtlHours: undefined,
      chat: {
        async chat() {
          return { text: 'ok' };
        },
      },
    }),
    uptimeSeconds: 10,
  });

  assert.strictEqual(diag.botName, 'Data');
  assert.strictEqual(diag.backend, 'unknown');
  assert.strictEqual(diag.model, 'default');
  assert.strictEqual(diag.memoryTtlHours, 24);
  assert.strictEqual(diag.turnCount, 0);
});

test('collectStatusDiagnostics reports degraded Redis without throwing and scrubs secrets from errors', async () => {
  const failingStore = makeFakeConvoStore();
  failingStore.get = async () => {
    throw new Error(
      'ECONNREFUSED redis://default:superSecretRedisPass@redis.prod:6379 xoxb-999-leak AIzaSySecretGeminiKey1234567890'
    );
  };

  const diag = await collectStatusDiagnostics({
    deps: makeStatusDeps({ convoStore: failingStore }),
    userId: 'U1',
    uptimeSeconds: 600,
  });

  assert.strictEqual(diag.redisStatus, 'degraded');
  assert.strictEqual(diag.redisLatencyMs, null);
  assert.strictEqual(diag.turnCount, null);
  assert.ok(diag.redisError);
  assert.ok(!diag.redisError.includes('superSecretRedisPass'));
  assert.ok(!diag.redisError.includes('xoxb-999-leak'));
  assert.ok(!diag.redisError.includes('AIzaSySecretGeminiKey1234567890'));
  assert.match(diag.redisError, /ECONNREFUSED/);
});

test('collectStatusDiagnostics handles non-Error rejections, blank errors, and timeouts safely', async () => {
  const blankFailStore = makeFakeConvoStore();
  blankFailStore.get = async () => {
    throw '';
  };
  const blankDiag = await collectStatusDiagnostics({
    deps: makeStatusDeps({ convoStore: blankFailStore }),
    userId: 'U1',
    uptimeSeconds: 5,
  });
  assert.strictEqual(blankDiag.redisStatus, 'degraded');
  assert.strictEqual(blankDiag.redisError, 'store unreachable');

  const longFailStore = makeFakeConvoStore();
  longFailStore.get = async () => {
    throw new Error('Redis failure '.repeat(20));
  };
  const longDiag = await collectStatusDiagnostics({
    deps: makeStatusDeps({ convoStore: longFailStore }),
    userId: 'U1',
    uptimeSeconds: 5,
  });
  assert.strictEqual(longDiag.redisStatus, 'degraded');
  assert.ok(longDiag.redisError && longDiag.redisError.endsWith('…'));
  assert.ok(longDiag.redisError.length <= 80);

  const slowStore = makeFakeConvoStore();
  slowStore.get = () =>
    new Promise((resolve) => {
      setTimeout(() => resolve(undefined), 200);
    });
  const timeoutDiag = await collectStatusDiagnostics({
    deps: makeStatusDeps({ convoStore: slowStore }),
    userId: 'U1',
    redisTimeoutMs: 15,
    uptimeSeconds: 5,
  });
  assert.strictEqual(timeoutDiag.redisStatus, 'degraded');
  assert.match(timeoutDiag.redisError || '', /timed out/i);
});

test('collectStatusDiagnostics degrades gracefully if turn-count lookup fails after health probe', async () => {
  let calls = 0;
  const flakyStore = makeFakeConvoStore();
  flakyStore.get = async () => {
    calls += 1;
    if (calls === 1) return undefined;
    throw new Error('READONLY You cannot write against a read only replica');
  };

  const diag = await collectStatusDiagnostics({
    deps: makeStatusDeps({ convoStore: flakyStore }),
    userId: 'U1',
    uptimeSeconds: 120,
  });

  assert.strictEqual(diag.redisStatus, 'degraded');
  assert.strictEqual(diag.turnCount, null);
  assert.match(diag.redisError || '', /READONLY/);
});

test('buildStatusResponse renders nominal LCARS card with Data voice and all runtime fields', () => {
  const card = buildStatusResponse({
    botName: 'Data',
    backend: 'ollama',
    model: 'gemma4:26b-a4b-it-qat',
    streamReplies: true,
    turnCount: 3,
    dmTurnCount: 1,
    channelTurnCount: 2,
    memoryTtlHours: 24,
    uptimeSeconds: 7_325,
    redisStatus: 'ok',
    redisLatencyMs: 4,
  });

  assert.strictEqual(card.attachments[0].color, '#3399CC');
  const serialized = JSON.stringify(card);
  assert.match(card.text, /Positronic diagnostics nominal/);
  assert.match(card.text, /ollama \(gemma4:26b-a4b-it-qat\)/);
  assert.match(card.text, /Streaming: enabled/);
  assert.match(card.text, /3 turns \(2 channel, 1 DM\)/);
  assert.match(card.text, /TTL: 24 hours/);
  assert.match(card.text, /Uptime: 2h 2m 5s/);
  assert.match(card.text, /Redis: connected \(4 ms\)/);
  assert.match(
    serialized,
    /All positronic subsystems are operating within normal Starfleet parameters/
  );
  assert.match(serialized, /Connected \(4 ms\)/);
  assert.match(serialized, /Nominal/);
});

test('buildStatusResponse formats singular turns/TTL, channel-only turns, and degraded states', () => {
  const channelOnly = buildStatusResponse({
    botName: 'Data',
    backend: 'gemini',
    model: 'gemini-3-flash-latest',
    streamReplies: false,
    turnCount: 1,
    dmTurnCount: 0,
    channelTurnCount: 1,
    memoryTtlHours: 1,
    uptimeSeconds: 30,
    redisStatus: 'ok',
    redisLatencyMs: null,
  });
  assert.match(channelOnly.text, /1 turn \(channel\)/);
  assert.match(channelOnly.text, /TTL: 1 hour\)/);
  assert.match(channelOnly.text, /Streaming: disabled/);
  assert.match(channelOnly.text, /Redis: connected$/);

  const dmSingular = buildStatusResponse({
    botName: 'Data',
    backend: 'ollama',
    model: 'gemma4:26b-a4b-it-qat',
    streamReplies: true,
    turnCount: 1,
    dmTurnCount: 1,
    channelTurnCount: 0,
    memoryTtlHours: 24,
    uptimeSeconds: 30,
    redisStatus: 'ok',
    redisLatencyMs: 1,
  });
  assert.match(dmSingular.text, /Memory: 1 turn \(TTL: 24 hours\)/);

  const degraded = buildStatusResponse({
    botName: 'Data',
    backend: 'ollama',
    model: 'gemma4:26b-a4b-it-qat',
    streamReplies: true,
    turnCount: null,
    dmTurnCount: null,
    channelTurnCount: null,
    memoryTtlHours: 24,
    uptimeSeconds: 300,
    redisStatus: 'degraded',
    redisLatencyMs: null,
    redisError: 'Connection refused',
  });
  assert.strictEqual(degraded.attachments[0].color, '#CC6600');
  assert.match(degraded.text, /Positronic diagnostics degraded/);
  assert.match(degraded.text, /Memory: unavailable/i);
  assert.match(degraded.text, /Redis: degraded \(Connection refused\)/);

  const degradedNoReason = buildStatusResponse({
    botName: 'Data',
    backend: 'ollama',
    model: 'gemma4:26b-a4b-it-qat',
    streamReplies: true,
    turnCount: null,
    dmTurnCount: null,
    channelTurnCount: null,
    memoryTtlHours: 24,
    uptimeSeconds: 300,
    redisStatus: 'degraded',
    redisLatencyMs: null,
  });
  assert.match(degradedNoReason.text, /Redis: degraded$/);
});

test('buildStatusResponse redacts any secret accidentally supplied in diagnostic fields', () => {
  const card = buildStatusResponse({
    botName: 'Data xoxb-111-secret',
    backend: 'ollama token=abc123',
    model: 'https://admin:myPass@ollama.internal:11434/gemma',
    streamReplies: true,
    turnCount: null,
    dmTurnCount: null,
    channelTurnCount: null,
    memoryTtlHours: 24,
    uptimeSeconds: 10,
    redisStatus: 'degraded',
    redisLatencyMs: null,
    redisError: 'Failed at redis://user:redisSecret@cache.prod:6379 AIzaSyFakeSecretKey0123456789',
  });

  const serialized = JSON.stringify(card);
  for (const secret of [
    'xoxb-111-secret',
    'abc123',
    'myPass',
    'redisSecret',
    'AIzaSyFakeSecretKey0123456789',
  ]) {
    assert.ok(!serialized.includes(secret), `expected "${secret}" to be redacted`);
  }
});

test('handleStatusMention sends LCARS status card via say()', async () => {
  /** @type {SayPayload[]} */
  const calls = [];
  await handleStatusMention({
    message: { text: '<@B1> status', user: 'U1', channel: 'C1', channel_type: 'channel' },
    say: async (payload) => {
      calls.push(payload);
    },
    deps: makeStatusDeps(),
  });

  assert.strictEqual(calls.length, 1);
  const payload = /** @type {{ text: string, attachments: unknown[] }} */ (calls[0]);
  assert.match(payload.text, /Positronic diagnostics nominal/);
  assert.strictEqual(payload.attachments.length, 1);
});

test('handleStatusCommand acks, replies ephemerally, and survives ack/respond failures', async () => {
  /** @type {SlackRespondPayload[]} */
  const responses = [];
  let acked = 0;

  await handleStatusCommand({
    command: { channel_id: 'C1', user_id: 'U1', text: '' },
    ack: async () => {
      acked += 1;
    },
    respond: async (payload) => {
      responses.push(payload);
    },
    deps: makeStatusDeps(),
  });

  assert.strictEqual(acked, 1);
  assert.strictEqual(responses.length, 1);
  assert.strictEqual(responses[0].response_type, 'ephemeral');
  assert.match(responses[0].text, /Positronic diagnostics nominal/);

  // Ack failure triggers scrubbed ephemeral error fallback without throwing.
  /** @type {SlackRespondPayload[]} */
  const errResponses = [];
  await handleStatusCommand({
    command: { channel_id: 'C1', user_id: 'U1', text: '' },
    ack: async () => {
      throw new Error('ack failed Bearer secret_ack_token');
    },
    respond: async (payload) => {
      errResponses.push(payload);
    },
    deps: makeStatusDeps(),
  });
  assert.strictEqual(errResponses.length, 1);
  assert.strictEqual(errResponses[0].response_type, 'ephemeral');
  assert.match(errResponses[0].text, /unable to complete my diagnostic scan/i);
  assert.ok(!errResponses[0].text.includes('secret_ack_token'));

  // Survives both ack and respond failing.
  await assert.doesNotReject(
    handleStatusCommand({
      command: { channel_id: 'C1', user_id: 'U1', text: '' },
      ack: async () => {
        throw new Error('ack down');
      },
      respond: async () => {
        throw new Error('respond down');
      },
      deps: makeStatusDeps(),
    })
  );
});
