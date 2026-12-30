import test from 'node:test';
import assert from 'node:assert';

import {
  buildHomeView,
  handleHomeClearMemory,
  handleHomeDadJoke,
  handleHomeOpened,
  handleHomeRefresh,
  HOME_ACTION_CLEAR_MEMORY,
  HOME_ACTION_DAD_JOKE,
  HOME_ACTION_REFRESH,
  publishHomeView,
} from '../lib/home.js';
import { logger } from '../lib/logger.js';

/** @typedef {import('../lib/types.js').ChatMessage} ChatMessage */
/** @typedef {import('../lib/types.js').SlackHomeView} SlackHomeView */
/** @typedef {import('../lib/types.js').SlackViewsClient} SlackViewsClient */

/**
 * @param {Record<string, ChatMessage[]>} [initial]
 */
function makeFakeConvoStore(initial = {}) {
  /** @type {Map<string, ChatMessage[]>} */
  const data = new Map(Object.entries(initial));
  return {
    data,
    /** @param {string} key */
    async get(key) {
      return data.get(key);
    },
    /**
     * @param {string} key
     * @param {ChatMessage[]} value
     */
    async set(key, value) {
      data.set(key, value);
      return true;
    },
    /** @param {string} key */
    async delete(key) {
      return data.delete(key);
    },
  };
}

/**
 * @param {{ shouldThrow?: Error | null }} [options]
 */
function makeFakeViewsClient({ shouldThrow = null } = {}) {
  /** @type {Array<{ user_id: string, view: SlackHomeView }>} */
  const published = [];
  /** @type {SlackViewsClient & { published: Array<{ user_id: string, view: SlackHomeView }> }} */
  const client = {
    published,
    views: {
      async publish(args) {
        if (shouldThrow) throw shouldThrow;
        published.push(args);
        return { ok: true };
      },
    },
  };
  return client;
}

/**
 * Serialize all text inside a Block Kit view for clean substring assertions.
 * @param {SlackHomeView} view
 * @returns {string}
 */
function viewText(view) {
  return JSON.stringify(view.blocks);
}

test('buildHomeView renders backend, model, memory stats, action buttons, and command reference', () => {
  const view = buildHomeView({
    botName: 'Data',
    backend: 'ollama',
    model: 'gemma4:26b-a4b-it-qat',
    turnCount: 3,
    memoryTtlHours: 24,
  });

  assert.strictEqual(view.type, 'home');
  assert.ok(Array.isArray(view.blocks));
  assert.strictEqual(view.blocks[0].type, 'header');

  const serialized = viewText(view);
  assert.match(serialized, /ollama/);
  assert.match(serialized, /gemma4:26b-a4b-it-qat/);
  assert.match(serialized, /3 turns saved/);
  assert.match(serialized, /24 hours/);
  assert.match(serialized, /\/image <prompt>/);
  assert.match(serialized, /\/forget/);
  assert.match(serialized, /@Data help/);
  assert.match(serialized, /@Data summarize this thread/);
  assert.match(serialized, /red alert/);

  const actionsBlock = view.blocks.find((b) => b.type === 'actions');
  assert.ok(actionsBlock && Array.isArray(actionsBlock.elements));
  const actionIds = actionsBlock.elements.map((e) => e.action_id);
  assert.deepStrictEqual(actionIds, [
    HOME_ACTION_DAD_JOKE,
    HOME_ACTION_CLEAR_MEMORY,
    HOME_ACTION_REFRESH,
  ]);
});

test('buildHomeView formats singular turn/TTL, unavailable memory, defaults, and status banner', () => {
  const defaults = buildHomeView();
  assert.match(viewText(defaults), /unknown/);
  assert.match(viewText(defaults), /default/);
  assert.match(viewText(defaults), /0 turns saved/);
  assert.match(viewText(defaults), /24 hours/);

  const singular = buildHomeView({
    botName: 'Lore',
    backend: 'gemini',
    model: 'gemini-3-flash-latest',
    turnCount: 1,
    memoryTtlHours: 1,
    statusBanner: ':broom: *Memory cleared.*',
  });
  const text = viewText(singular);
  assert.match(text, /Lore/);
  assert.match(text, /gemini-3-flash-latest/);
  assert.match(text, /1 turn saved/);
  assert.match(text, /1 hour/);
  assert.match(text, /Memory cleared/);

  const unavailable = buildHomeView({ turnCount: null, backend: '', model: '' });
  assert.match(viewText(unavailable), /Unavailable/);
  assert.match(viewText(unavailable), /unknown/);
  assert.match(viewText(unavailable), /default/);
});

test('publishHomeView reads user history turn count and calls views.publish', async () => {
  const convoStore = makeFakeConvoStore({
    'convo:U1': [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'greetings' },
      { role: 'user', content: 'status?' },
      { role: 'assistant', content: 'all systems nominal' },
    ],
  });
  const client = makeFakeViewsClient();
  const deps = {
    botName: 'Data',
    chat: {
      backend: 'gemini',
      model: 'gemini-3-flash-latest',
      async chat() {
        return { text: 'ok' };
      },
    },
    convoStore,
    memoryTtlHours: 12,
  };

  const view = await publishHomeView({ client, userId: 'U1', deps });
  assert.strictEqual(client.published.length, 1);
  assert.strictEqual(client.published[0].user_id, 'U1');
  assert.strictEqual(client.published[0].view, view);
  assert.match(viewText(view), /2 turns saved/);
  assert.match(viewText(view), /12 hours/);
  assert.match(viewText(view), /gemini/);
});

test('publishHomeView still publishes with Unavailable memory when convoStore fails', async (t) => {
  t.mock.method(logger, 'warn', () => {});
  const convoStore = makeFakeConvoStore();
  convoStore.get = async () => {
    throw new Error('redis down');
  };
  const client = makeFakeViewsClient();
  const deps = {
    botName: undefined,
    chat: {
      async chat() {
        return { text: 'ok' };
      },
    },
    convoStore,
    memoryTtlHours: undefined,
  };

  const view = await publishHomeView({ client, userId: 'U1', deps });
  assert.strictEqual(client.published.length, 1);
  assert.match(viewText(view), /Unavailable/);
  assert.match(viewText(view), /24 hours/);
});

test('handleHomeOpened publishes for home tab, ignores messages tab and missing user, and logs errors', async (t) => {
  const errMock = t.mock.method(logger, 'error', () => {});
  const client = makeFakeViewsClient();
  const deps = {
    botName: 'Data',
    chat: {
      backend: 'ollama',
      model: 'gemma4:26b-a4b-it-qat',
      async chat() {
        return { text: 'ok' };
      },
    },
    convoStore: makeFakeConvoStore(),
    memoryTtlHours: 24,
  };

  await handleHomeOpened({ event: { user: 'U1', tab: 'messages' }, client, deps });
  await handleHomeOpened({ event: { tab: 'home' }, client, deps });
  assert.strictEqual(client.published.length, 0);

  await handleHomeOpened({ event: { user: 'U1', tab: 'home' }, client, deps });
  assert.strictEqual(client.published.length, 1);
  assert.strictEqual(client.published[0].user_id, 'U1');

  // Publishing errors are logged and never reject out of the listener.
  const failingClient = makeFakeViewsClient({ shouldThrow: new Error('slack_api_error') });
  await assert.doesNotReject(() =>
    handleHomeOpened({ event: { user: 'U1' }, client: failingClient, deps })
  );
  assert.strictEqual(errMock.mock.callCount(), 1);
});

test('handleHomeClearMemory acks, wipes history, refreshes Home view, and handles errors', async (t) => {
  t.mock.method(logger, 'info', () => {});
  const errMock = t.mock.method(logger, 'error', () => {});
  const convoStore = makeFakeConvoStore({
    'convo:U1': [
      { role: 'user', content: 'remember me' },
      { role: 'assistant', content: 'acknowledged' },
    ],
  });
  const client = makeFakeViewsClient();
  const deps = {
    botName: 'Data',
    chat: {
      backend: 'ollama',
      model: 'gemma4:26b-a4b-it-qat',
      async chat() {
        return { text: 'ok' };
      },
    },
    convoStore,
    memoryTtlHours: 24,
  };

  let acks = 0;
  const ack = async () => {
    acks += 1;
  };

  // Missing user id acks and returns without publishing.
  await handleHomeClearMemory({ ack, body: {}, client, deps });
  assert.strictEqual(acks, 1);
  assert.strictEqual(client.published.length, 0);

  // Normal click clears history and publishes refreshed view with 0 turns + banner.
  await handleHomeClearMemory({ ack, body: { user: { id: 'U1' } }, client, deps });
  assert.strictEqual(acks, 2);
  assert.strictEqual(await convoStore.get('convo:U1'), undefined);
  assert.strictEqual(client.published.length, 1);
  const text = viewText(client.published[0].view);
  assert.match(text, /0 turns saved/);
  assert.match(text, /Memory cleared/);

  // Store deletion error publishes a warning banner instead of crashing.
  const brokenStore = makeFakeConvoStore();
  brokenStore.delete = async () => {
    throw new Error('redis timeout');
  };
  await handleHomeClearMemory({
    ack,
    body: { user: { id: 'U1' } },
    client,
    deps: { ...deps, convoStore: brokenStore },
  });
  assert.strictEqual(client.published.length, 2);
  assert.match(viewText(client.published[1].view), /Unable to clear/);
  assert.ok(errMock.mock.callCount() >= 1);
});

test('handleHomeDadJoke acks, fetches a joke, renders it on the Home view, and handles failures', async (t) => {
  const errMock = t.mock.method(logger, 'error', () => {});
  const client = makeFakeViewsClient();
  const deps = {
    botName: 'Data',
    chat: {
      backend: 'ollama',
      model: 'gemma4:26b-a4b-it-qat',
      async chat() {
        return { text: 'ok' };
      },
    },
    convoStore: makeFakeConvoStore(),
    memoryTtlHours: 24,
  };

  let acks = 0;
  const ack = async () => {
    acks += 1;
  };

  await handleHomeDadJoke({ ack, body: {}, client, deps });
  assert.strictEqual(acks, 1);
  assert.strictEqual(client.published.length, 0);

  await handleHomeDadJoke({
    ack,
    body: { user: { id: 'U1' } },
    client,
    deps,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () => 'Why do androids love puns?',
    }),
    rng: () => 0.01,
  });
  assert.strictEqual(acks, 2);
  assert.strictEqual(client.published.length, 1);
  const jokeView = viewText(client.published[0].view);
  assert.match(jokeView, /Why do androids love puns\?/);
  assert.match(jokeView, /here all week/);

  // Fetch failure shows in-character apology banner on the refreshed view.
  await handleHomeDadJoke({
    ack,
    body: { user: { id: 'U1' } },
    client,
    deps,
    fetchImpl: async () => {
      throw new Error('network down');
    },
    retryOptions: { maxRetries: 0 },
  });
  assert.strictEqual(client.published.length, 2);
  assert.match(viewText(client.published[1].view), /neural pathways/);
  assert.ok(errMock.mock.callCount() >= 1);
});

test('handleHomeRefresh acks and republishes the Home view with current memory count', async () => {
  const convoStore = makeFakeConvoStore({
    'convo:U1': [
      { role: 'user', content: 'q1' },
      { role: 'assistant', content: 'a1' },
    ],
  });
  const client = makeFakeViewsClient();
  const deps = {
    botName: 'Data',
    chat: {
      backend: 'ollama',
      model: 'gemma4:26b-a4b-it-qat',
      async chat() {
        return { text: 'ok' };
      },
    },
    convoStore,
    memoryTtlHours: 24,
  };

  let acks = 0;
  const ack = async () => {
    acks += 1;
  };

  await handleHomeRefresh({ ack, body: {}, client, deps });
  assert.strictEqual(acks, 1);
  assert.strictEqual(client.published.length, 0);

  await handleHomeRefresh({ ack, body: { user: { id: 'U1' } }, client, deps });
  assert.strictEqual(acks, 2);
  assert.strictEqual(client.published.length, 1);
  const text = viewText(client.published[0].view);
  assert.match(text, /1 turn saved/);
  assert.match(text, /Dashboard refreshed/);
});
