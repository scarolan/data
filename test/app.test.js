import test from 'node:test';
import assert from 'node:assert';

import {
  matchBotMention,
  runChatTurn,
  runThreadSummary,
  makeStreamSink,
  registerHandlers,
  start,
} from '../app.js';
import {
  HOME_ACTION_CLEAR_MEMORY,
  HOME_ACTION_DAD_JOKE,
  HOME_ACTION_REFRESH,
} from '../lib/home.js';
import { logger } from '../lib/logger.js';

/** @typedef {import('../lib/types.js').AppDeps} AppDeps */
/** @typedef {import('../lib/types.js').AppHomeOpenedArgs} AppHomeOpenedArgs */
/** @typedef {import('../lib/types.js').BlockActionArgs} BlockActionArgs */
/** @typedef {import('../lib/types.js').ChatMessage} ChatMessage */
/** @typedef {import('../lib/types.js').CommandHandlerArgs} CommandHandlerArgs */
/** @typedef {import('../lib/types.js').SlackHomeView} SlackHomeView */
/** @typedef {import('../lib/types.js').DeltaHandler} DeltaHandler */
/** @typedef {import('../lib/types.js').DepsOverrides} DepsOverrides */
/** @typedef {import('../lib/types.js').IncomingSlackMessage} IncomingSlackMessage */
/** @typedef {import('../lib/types.js').MessageHandlerArgs} MessageHandlerArgs */
/** @typedef {import('../lib/types.js').SayFn} SayFn */
/** @typedef {import('../lib/types.js').SayPayload} SayPayload */
/** @typedef {import('../lib/types.js').SlackCommandPayload} SlackCommandPayload */
/** @typedef {import('../lib/types.js').SlackContext} SlackContext */
/** @typedef {import('../lib/types.js').SlackRespondPayload} SlackRespondPayload */
/** @typedef {import('../lib/types.js').SlackStreamer} SlackStreamer */
/** @typedef {import('../lib/types.js').SlackSummaryClient} SlackSummaryClient */
/** @typedef {import('../lib/types.js').SlackThreadMessage} SlackThreadMessage */
/** @typedef {import('../lib/types.js').SlackUserInfo} SlackUserInfo */

/**
 * @typedef {{ channel: string, timestamp: string, name: string }} ReactionCall
 * @typedef {{
 *   channel: string,
 *   thread_ts?: string,
 *   recipient_team_id?: string,
 *   recipient_user_id?: string,
 *   buffer_size?: number,
 * }} ChatStreamArgs
 */

// Importing app.js MUST be safe with no env set and no Slack/Redis available.
// If validateRequiredEnv or the IIFE ever sneaks back in unguarded, this fails.
test('importing app.js does not boot the bot or require env vars', async () => {
  const app = await import('../app.js');
  // Smoke-check that the public surface is exported.
  assert.strictEqual(typeof app.handleMessage, 'function');
  assert.strictEqual(typeof app.generateImage, 'function');
});

// --- runChatTurn ----------------------------------------------------------
//
// The shared pipeline behind both the DM and @-mention handlers. It drives the
// real handleMessage against injected chat/convoStore fakes (same pattern as
// chat.test.js) plus a fake Bolt app for the :brain: reaction and a recording
// `say`. No message.files, so extractMessageImages short-circuits with no fetch.

function makeFakeApp({ addThrows = false } = {}) {
  /** @type {ReactionCall[]} */
  const added = [];
  /** @type {ReactionCall[]} */
  const removed = [];
  return {
    added,
    removed,
    client: {
      reactions: {
        /** @param {ReactionCall} args */
        async add(args) {
          if (addThrows) throw new Error('missing_scope');
          added.push(args);
        },
        /** @param {ReactionCall} args */
        async remove(args) {
          removed.push(args);
        },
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

function makeFakeConvoStore() {
  /** @type {Map<string, ChatMessage[]>} */
  const data = new Map();
  return {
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

function makeFakeChat({ reply = 'Affirmative.' } = {}) {
  /** @type {Array<{ messages: ChatMessage[] }>} */
  const calls = [];
  return {
    calls,
    /** @param {{ messages: ChatMessage[] }} params */
    async chat({ messages }) {
      calls.push({ messages });
      return { text: reply };
    },
  };
}

function makeSay({ throwOnce = false } = {}) {
  /** @type {SayPayload[]} */
  const calls = [];
  let thrown = false;
  /** @type {SayFn & { calls: SayPayload[] }} */
  const fn = Object.assign(
    /** @param {SayPayload} payload */
    async (payload) => {
      calls.push(payload);
      if (throwOnce && !thrown) {
        thrown = true;
        throw new Error('slack unavailable');
      }
    },
    { calls }
  );
  return fn;
}

/**
 * @param {SayPayload | undefined} payload
 * @returns {{ text?: string, thread_ts?: string }}
 */
function asPayloadObj(payload) {
  assert.ok(payload && typeof payload === 'object');
  return payload;
}

/**
 * @param {DepsOverrides} [overrides]
 */
function makeDeps(overrides = {}) {
  const app = makeFakeApp();
  const chat = makeFakeChat();
  const convoStore = makeFakeConvoStore();
  return {
    app,
    chat,
    convoStore,
    geminiClient: null,
    geminiImageModel: 'gemini-3.1-flash-image',
    botName: 'Data',
    botToken: 'xoxb-test',
    streamReplies: false,
    ...overrides,
  };
}

const baseMessage = { text: 'hello there', user: 'U1', channel: 'C1', ts: '111.222' };

test('runChatTurn adds a reaction, routes to chat, removes the reaction, and replies', async () => {
  const app = makeFakeApp();
  const chat = makeFakeChat();
  const deps = makeDeps({ app, chat });
  const say = makeSay();

  await runChatTurn({ message: { ...baseMessage }, say, deps, errorLabel: 'test:' });

  assert.deepStrictEqual(say.calls, ['Affirmative.']);
  assert.strictEqual(chat.calls.length, 1);
  assert.deepStrictEqual(app.added, [{ channel: 'C1', timestamp: '111.222', name: 'brain' }]);
  assert.deepStrictEqual(app.removed, [{ channel: 'C1', timestamp: '111.222', name: 'brain' }]);
});

test('runChatTurn still replies when the reaction fails to land, and skips removal', async () => {
  const app = makeFakeApp({ addThrows: true });
  const deps = makeDeps({ app });
  const say = makeSay();

  await runChatTurn({ message: { ...baseMessage }, say, deps, errorLabel: 'test:' });

  assert.deepStrictEqual(say.calls, ['Affirmative.']);
  assert.strictEqual(app.added.length, 0);
  assert.strictEqual(app.removed.length, 0);
});

test('runChatTurn ignores messages with no text and no files', async () => {
  const app = makeFakeApp();
  const chat = makeFakeChat();
  const deps = makeDeps({ app, chat });
  const say = makeSay();

  await runChatTurn({
    message: { ...baseMessage, text: '   ' },
    say,
    deps,
    errorLabel: 'test:',
  });

  assert.strictEqual(say.calls.length, 0);
  assert.strictEqual(chat.calls.length, 0);
  assert.strictEqual(app.added.length, 0);
});

test('runChatTurn ignores edited messages', async () => {
  const chat = makeFakeChat();
  const deps = makeDeps({ chat });
  const say = makeSay();

  await runChatTurn({
    message: { ...baseMessage, edited: { ts: '111.999' } },
    say,
    deps,
    errorLabel: 'test:',
  });

  assert.strictEqual(say.calls.length, 0);
  assert.strictEqual(chat.calls.length, 0);
});

test('runChatTurn nudges image requests to /image without hitting the chat backend', async () => {
  const app = makeFakeApp();
  const chat = makeFakeChat();
  const deps = makeDeps({ app, chat });
  const say = makeSay();

  await runChatTurn({
    message: { ...baseMessage, text: 'draw me a picture of the Enterprise' },
    say,
    deps,
    errorLabel: 'test:',
  });

  assert.strictEqual(say.calls.length, 1);
  assert.match(String(say.calls[0]), /\/image/);
  assert.strictEqual(chat.calls.length, 0);
  assert.strictEqual(app.added.length, 0);
});

test('runChatTurn falls back to the generic error text and clears the reaction when a reply throws', async () => {
  const app = makeFakeApp();
  const deps = makeDeps({ app });
  const say = makeSay({ throwOnce: true });

  await runChatTurn({ message: { ...baseMessage }, say, deps, errorLabel: 'test:' });

  assert.strictEqual(say.calls.length, 2);
  assert.match(String(say.calls[1]), /neural pathways/);
  // Reaction removed once in the try (before the throwing say) and again in the catch.
  assert.strictEqual(app.removed.length, 2);
});

// --- Streaming --------------------------------------------------------------

// Quacks like @slack/web-api's ChatStreamer: append/stop plus a `ts` that is
// undefined until the first successful flush.
function makeFakeStreamer({ appendThrows = false, stopThrows = false } = {}) {
  /** @type {Array<{ markdown_text: string }>} */
  const appends = [];
  /** @type {Array<{ markdown_text?: string } | null>} */
  const stops = [];
  /** @type {SlackStreamer & { appends: typeof appends, stops: typeof stops, args?: ChatStreamArgs }} */
  const streamer = {
    appends,
    stops,
    ts: undefined,
    async append(args) {
      if (appendThrows) throw new Error('append failed');
      streamer.appends.push(args);
      streamer.ts = streamer.ts || '999.111';
    },
    async stop(args) {
      if (stopThrows) throw new Error('stop failed');
      streamer.stops.push(args ?? null);
      streamer.ts = streamer.ts || '999.111';
    },
  };
  return streamer;
}

// Adapter fake with a chatStream that pushes the reply in two chunks, and
// optionally dies mid-stream.
function makeFakeStreamingChat({ reply = 'Affirmative.', failMidStream = false } = {}) {
  return {
    async chat() {
      return { text: reply };
    },
    /** @param {{ onDelta: DeltaHandler }} params */
    async chatStream({ onDelta }) {
      const mid = Math.ceil(reply.length / 2);
      await onDelta(reply.slice(0, mid));
      if (failMidStream) throw new Error('stream died');
      await onDelta(reply.slice(mid));
      return { text: reply };
    },
  };
}

test('runChatTurn streams the reply and does not double-post via say', async () => {
  const app = makeFakeApp();
  const streamer = makeFakeStreamer();
  const deps = makeDeps({ app, chat: makeFakeStreamingChat({ reply: 'Affirmative.' }) });
  const say = makeSay();

  await runChatTurn({
    message: { ...baseMessage },
    say,
    deps,
    errorLabel: 'test:',
    streamFactory: () => streamer,
  });

  assert.strictEqual(say.calls.length, 0);
  assert.deepStrictEqual(streamer.appends.map((a) => a.markdown_text).join(''), 'Affirmative.');
  assert.strictEqual(streamer.stops.length, 1);
  // Reaction UX still applies around the streamed turn.
  assert.strictEqual(app.added.length, 1);
  assert.strictEqual(app.removed.length, 1);
});

test('runChatTurn falls back to say() when streaming fails before anything is visible', async () => {
  const streamer = makeFakeStreamer({ appendThrows: true });
  const deps = makeDeps({ chat: makeFakeStreamingChat({ reply: 'Affirmative.' }) });
  const say = makeSay();

  await runChatTurn({
    message: { ...baseMessage },
    say,
    deps,
    errorLabel: 'test:',
    streamFactory: () => streamer,
  });

  assert.deepStrictEqual(say.calls, ['Affirmative.']);
  assert.strictEqual(streamer.stops.length, 0);
});

test('runChatTurn appends the apology as a trailer when the backend dies mid-stream', async () => {
  const streamer = makeFakeStreamer();
  const deps = makeDeps({ chat: makeFakeStreamingChat({ failMidStream: true }) });
  const say = makeSay();

  await runChatTurn({
    message: { ...baseMessage },
    say,
    deps,
    errorLabel: 'test:',
    streamFactory: () => streamer,
  });

  // Partial content is finalized with the apology appended — no separate say().
  assert.strictEqual(say.calls.length, 0);
  assert.strictEqual(streamer.stops.length, 1);
  assert.match(streamer.stops[0]?.markdown_text || '', /neural pathways/);
});

test('runChatTurn with a non-streaming adapter never opens a stream', async () => {
  const streamer = makeFakeStreamer();
  const deps = makeDeps(); // makeFakeChat: chat() only
  const say = makeSay();

  await runChatTurn({
    message: { ...baseMessage },
    say,
    deps,
    errorLabel: 'test:',
    streamFactory: () => streamer,
  });

  assert.deepStrictEqual(say.calls, ['Affirmative.']);
  assert.strictEqual(streamer.appends.length, 0);
  assert.strictEqual(streamer.stops.length, 0);
});

// --- makeStreamSink ---------------------------------------------------------

test('makeStreamSink creates the streamer lazily and reports inactive with no deltas', async () => {
  let created = 0;
  const sink = makeStreamSink(() => {
    created += 1;
    return makeFakeStreamer();
  });
  assert.strictEqual(sink.active, false);
  assert.strictEqual(await sink.finish(), false);
  assert.strictEqual(created, 0);
});

test('makeStreamSink reports posted when stop fails after content is visible', async () => {
  const streamer = makeFakeStreamer({ stopThrows: true });
  const sink = makeStreamSink(() => streamer);
  await sink.push('some content');
  // ts is set (message visible), so a failed stop still counts as posted —
  // returning false here would make the caller double-post via say().
  assert.strictEqual(await sink.finish(), true);
});

test('makeStreamSink reports not posted when stop fails before anything is visible', async () => {
  const streamer = makeFakeStreamer({ stopThrows: true });
  const sink = makeStreamSink(() => streamer);
  await sink.push('x');
  streamer.ts = undefined;
  assert.strictEqual(await sink.finish(), false);
});

// --- Vision: image extraction (fetch is the external boundary) --------------

function fakeFetchResponse({ ok = true, status = 200, body = 'png-bytes' } = {}) {
  return /** @type {Response} */ (
    /** @type {unknown} */ ({
      ok,
      status,
      async arrayBuffer() {
        return new TextEncoder().encode(body).buffer;
      },
      async text() {
        return body;
      },
    })
  );
}

test('runChatTurn fetches supported image attachments with the bot token and passes them to chat', async (t) => {
  /** @type {Array<{ url: string, opts?: RequestInit }>} */
  const fetchCalls = [];
  t.mock.method(
    globalThis,
    'fetch',
    /**
     * @param {string | URL | Request} url
     * @param {RequestInit} [opts]
     */
    async (url, opts) => {
      const urlStr = String(url);
      fetchCalls.push({ url: urlStr, opts });
      if (urlStr.endsWith('/bad')) return fakeFetchResponse({ ok: false, status: 403 });
      if (urlStr.endsWith('/boom')) throw new Error('network down');
      return fakeFetchResponse({ body: 'img' });
    }
  );
  const chat = makeFakeChat();
  const deps = makeDeps({ chat });
  const say = makeSay();

  await runChatTurn({
    message: {
      ...baseMessage,
      text: 'what is this?',
      files: [
        { id: 'F1', mimetype: 'image/png', url_private: 'https://files/ok' },
        { id: 'F2', mimetype: 'image/jpeg', url_private: 'https://files/bad' },
        { id: 'F3', mimetype: 'image/gif', url_private: 'https://files/boom' },
        { id: 'F4', mimetype: 'application/pdf', url_private: 'https://files/pdf' },
      ],
    },
    say,
    deps,
    errorLabel: 'test:',
  });

  assert.strictEqual(fetchCalls.length, 3);
  assert.deepStrictEqual(fetchCalls[0].opts?.headers, { Authorization: 'Bearer xoxb-test' });
  assert.ok(fetchCalls[0].opts?.signal instanceof AbortSignal);
  const userTurn = chat.calls[0].messages.at(-1);
  assert.ok(userTurn);
  assert.deepStrictEqual(userTurn.images, [
    { mimeType: 'image/png', data: Buffer.from('img').toString('base64') },
  ]);
  assert.deepStrictEqual(say.calls, ['Affirmative.']);
});

test('runChatTurn skips unsupported binary attachments without fetching', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => fakeFetchResponse());
  const chat = makeFakeChat();
  const deps = makeDeps({ chat });
  const say = makeSay();

  await runChatTurn({
    message: {
      ...baseMessage,
      files: [
        {
          id: 'F1',
          name: 'doc.pdf',
          mimetype: 'application/pdf',
          url_private: 'https://files/pdf',
        },
      ],
    },
    say,
    deps,
    errorLabel: 'test:',
  });

  assert.strictEqual(fetchMock.mock.callCount(), 0);
  assert.strictEqual(chat.calls[0].messages.at(-1)?.images, undefined);
});

test('runChatTurn appends supported text file attachments to the prompt without persisting bodies', async (t) => {
  t.mock.method(
    globalThis,
    'fetch',
    /** @param {string | URL | Request} url */
    async (url) => {
      const urlStr = String(url);
      if (urlStr.endsWith('/img')) return fakeFetchResponse({ body: 'png-bytes' });
      return fakeFetchResponse({ body: 'ERROR: warp core breach\n' });
    }
  );
  const chat = makeFakeChat({ reply: 'Check line 1.' });
  const convoStore = makeFakeConvoStore();
  const deps = makeDeps({ chat, convoStore });
  const say = makeSay();

  await runChatTurn({
    message: {
      ...baseMessage,
      text: 'Why is this failing?',
      files: [
        { id: 'F1', name: 'shot.png', mimetype: 'image/png', url_private: 'https://files/img' },
        { id: 'F2', name: 'app.log', mimetype: 'text/plain', url_private: 'https://files/log' },
      ],
    },
    say,
    deps,
    errorLabel: 'test:',
  });

  const sentTurn = chat.calls[0].messages.at(-1);
  assert.ok(sentTurn);
  assert.match(sentTurn.content, /^Why is this failing\?/);
  assert.match(sentTurn.content, /--- Attached file: app\.log ---/);
  assert.match(sentTurn.content, /ERROR: warp core breach/);
  assert.strictEqual(sentTurn.images?.length, 1);

  const stored = await convoStore.get('convo:U1');
  assert.deepStrictEqual(stored, [
    { role: 'user', content: 'Why is this failing?' },
    { role: 'assistant', content: 'Check line 1.' },
  ]);

  // File-only upload (empty message text) also reaches the LLM without storing file body.
  await runChatTurn({
    message: {
      ...baseMessage,
      text: '',
      files: [
        {
          id: 'F3',
          name: 'only.log',
          mimetype: 'application/octet-stream',
          url_private: 'https://files/only',
        },
      ],
    },
    say,
    deps,
    errorLabel: 'test:',
  });

  const secondTurn = chat.calls[1].messages.at(-1);
  assert.match(secondTurn?.content || '', /--- Attached file: only\.log ---/);
  const updated = await convoStore.get('convo:U1');
  assert.deepStrictEqual(updated?.slice(-2), [
    { role: 'user', content: '[Attached file: only.log]' },
    { role: 'assistant', content: 'Check line 1.' },
  ]);
});

test('runChatTurn tolerates a failing reaction removal', async () => {
  const app = makeFakeApp();
  app.client.reactions.remove = async () => {
    throw new Error('no_reaction');
  };
  const deps = makeDeps({ app });
  const say = makeSay();

  await runChatTurn({ message: { ...baseMessage }, say, deps, errorLabel: 'test:' });

  assert.deepStrictEqual(say.calls, ['Affirmative.']);
});

// --- runThreadSummary -------------------------------------------------------

/**
 * @param {{ messages?: SlackThreadMessage[], repliesThrows?: boolean }} [options]
 */
function makeFakeSlackClient({ messages = [], repliesThrows = false } = {}) {
  /** @type {Array<ReturnType<typeof makeFakeStreamer>>} */
  const streams = [];
  /** @type {Array<{ channel: string, text: string, thread_ts?: string }>} */
  const posts = [];
  /** @type {Array<{ channel: string, ts: string, text: string }>} */
  const updates = [];
  return {
    streams,
    posts,
    updates,
    conversations: {
      async replies() {
        if (repliesThrows) throw new Error('channel_not_found');
        return { messages };
      },
    },
    users: {
      /** @param {{ user: string }} args */
      async info({ user }) {
        return { user: { profile: { display_name: `name-${user}` } } };
      },
    },
    chat: {
      /** @param {{ channel: string, text: string, thread_ts?: string }} args */
      async postMessage(args) {
        posts.push(args);
        return { ts: `post.${posts.length}`, channel: args.channel };
      },
      /** @param {{ channel: string, ts: string, text: string }} args */
      async update(args) {
        updates.push(args);
        return { ok: true, ts: args.ts };
      },
    },
    /** @param {ChatStreamArgs} args */
    chatStream(args) {
      const s = makeFakeStreamer();
      s.args = args;
      streams.push(s);
      return s;
    },
  };
}

/** @type {SlackThreadMessage[]} */
const threadMessages = [
  { ts: '100.0', user: 'U1', text: 'We should ship Friday' },
  { ts: '100.1', user: 'U2', text: 'Agreed' },
];

test('runThreadSummary summarizes via say() when not streaming', async () => {
  const app = makeFakeApp();
  const chat = makeFakeChat({ reply: 'Briefing.' });
  const deps = makeDeps({ app, chat, botName: 'Data' });
  const client = makeFakeSlackClient({ messages: threadMessages });
  const say = makeSay();

  await runThreadSummary({
    message: { channel: 'C1', ts: '100.9', thread_ts: '100.0' },
    deps,
    client,
    context: { botUserId: 'B1' },
    say,
  });

  assert.deepStrictEqual(say.calls, ['Briefing.']);
  assert.match(chat.calls[0].messages[0].content, /name-U1: We should ship Friday/);
  assert.strictEqual(app.added.length, 1);
  assert.strictEqual(app.removed.length, 1);
});

test('runThreadSummary streams the summary when a stream factory is provided', async () => {
  const streamer = makeFakeStreamer();
  const deps = makeDeps({ chat: makeFakeStreamingChat({ reply: 'Briefing.' }) });
  const client = makeFakeSlackClient({ messages: threadMessages });
  const say = makeSay();

  await runThreadSummary({
    message: { channel: 'C1', ts: '100.0' },
    deps,
    client,
    context: { botUserId: 'B1' },
    say,
    streamFactory: () => streamer,
  });

  assert.strictEqual(say.calls.length, 0);
  assert.strictEqual(streamer.appends.map((a) => a.markdown_text).join(''), 'Briefing.');
  assert.strictEqual(streamer.stops.length, 1);
});

test('runThreadSummary replies with the generic error when the Slack fetch fails', async () => {
  const app = makeFakeApp();
  const deps = makeDeps({ app });
  const client = makeFakeSlackClient({ repliesThrows: true });
  const say = makeSay();

  await runThreadSummary({
    message: { channel: 'C1', ts: '100.9', thread_ts: '100.0' },
    deps,
    client,
    context: {},
    say,
  });

  assert.strictEqual(say.calls.length, 1);
  assert.match(String(say.calls[0]), /neural pathways/);
  assert.strictEqual(app.removed.length, 1);
});

// --- registerHandlers -------------------------------------------------------
//
// A fake Bolt app that captures the registered listeners so each handler can
// be invoked directly with fake Bolt args.

function makeFakeBoltApp() {
  const base = makeFakeApp();
  /** @type {{ message?: (args: MessageHandlerArgs) => Promise<void>, mention?: (args: MessageHandlerArgs) => Promise<void>, commands: Record<string, (args: CommandHandlerArgs) => Promise<void>>, events: Record<string, (args: AppHomeOpenedArgs) => Promise<void>>, actions: Record<string, (args: BlockActionArgs) => Promise<void>> }} */
  const handlers = { commands: {}, events: {}, actions: {} };
  /** @type {Array<{ token?: string, user: string }>} */
  const userInfoCalls = [];
  /** @type {(args: { token?: string, user: string }) => Promise<{ user?: SlackUserInfo }>} */
  let userInfo = async () => ({ user: { profile: { display_name: 'Geordi' } } });

  const boltApp = {
    added: base.added,
    removed: base.removed,
    handlers,
    userInfoCalls,
    get userInfo() {
      return userInfo;
    },
    set userInfo(fn) {
      userInfo = fn;
    },
    client: {
      reactions: base.client.reactions,
      users: {
        /** @param {{ token?: string, user: string }} args */
        info: async (args) => {
          userInfoCalls.push(args);
          return userInfo(args);
        },
      },
    },
    /** @param {unknown[]} args */
    message(...args) {
      if (args.length === 1) {
        handlers.message = /** @type {(args: MessageHandlerArgs) => Promise<void>} */ (args[0]);
      } else {
        handlers.mention = /** @type {(args: MessageHandlerArgs) => Promise<void>} */ (args[1]);
      }
    },
    /**
     * @param {string | RegExp} name
     * @param {unknown} fn
     */
    command(name, fn) {
      handlers.commands[String(name)] = /** @type {(args: CommandHandlerArgs) => Promise<void>} */ (
        fn
      );
    },
    /**
     * @param {string | RegExp} name
     * @param {unknown} fn
     */
    event(name, fn) {
      handlers.events[String(name)] = /** @type {(args: AppHomeOpenedArgs) => Promise<void>} */ (
        fn
      );
    },
    /**
     * @param {string | RegExp} actionId
     * @param {unknown} fn
     */
    action(actionId, fn) {
      handlers.actions[String(actionId)] = /** @type {(args: BlockActionArgs) => Promise<void>} */ (
        fn
      );
    },
    /** @param {number | string} [_port] */
    async start(_port) {},
    async stop() {},
  };
  return boltApp;
}

/**
 * @param {DepsOverrides} [overrides]
 */
function setupHandlers(overrides = {}) {
  const app = makeFakeBoltApp();
  const chat = makeFakeChat();
  const deps = makeDeps({ app, chat, botName: 'Data', streamReplies: false, ...overrides });
  registerHandlers(deps);
  return { app, chat, deps };
}

/**
 * @param {IncomingSlackMessage | undefined} message
 * @param {{ context?: SlackContext, client?: SlackSummaryClient }} [options]
 */
function messageArgs(message, { context = {}, client } = {}) {
  const say = makeSay();
  /** @type {MessageHandlerArgs} */
  const args = {
    message,
    say,
    client: client || makeFakeSlackClient({ messages: threadMessages }),
    context: { botUserId: 'B1', teamId: 'T1', userId: 'U1', ...context },
  };
  return { say, args };
}

test('registerHandlers registers message, mention, slash command, event and action listeners', () => {
  const { app } = setupHandlers();
  assert.strictEqual(typeof app.handlers.message, 'function');
  assert.strictEqual(typeof app.handlers.mention, 'function');
  assert.deepStrictEqual(Object.keys(app.handlers.commands).sort(), [
    '/diag',
    '/forget',
    '/image',
    '/trivia',
  ]);
  assert.deepStrictEqual(Object.keys(app.handlers.events).sort(), ['app_home_opened']);
  for (const id of [HOME_ACTION_CLEAR_MEMORY, HOME_ACTION_DAD_JOKE, HOME_ACTION_REFRESH]) {
    assert.strictEqual(typeof app.handlers.actions[id], 'function');
  }
});

test('mention handler starts in-thread trivia round and shows scores for @Data trivia', async () => {
  const { app } = setupHandlers();
  assert.ok(app.handlers.mention);

  const { say: sayRound, args: roundArgs } = messageArgs({
    ...baseMessage,
    channel_type: 'channel',
    text: '<@B1> trivia deep-cuts',
  });
  await app.handlers.mention(roundArgs);
  assert.strictEqual(sayRound.calls.length, 1);
  const roundPayload = asPayloadObj(sayRound.calls[0]);
  assert.match(roundPayload.text || '', /LCARS Trivia/);
  assert.strictEqual(roundPayload.thread_ts, '111.222');

  const { say: sayScores, args: scoreArgs } = messageArgs({
    ...baseMessage,
    channel_type: 'channel',
    text: '<@B1> trivia scores',
  });
  await app.handlers.mention(scoreArgs);
  assert.strictEqual(sayScores.calls.length, 1);
  assert.match(asPayloadObj(sayScores.calls[0]).text || '', /trivia scores/i);
});

test('message handler ignores undefined, bot-mentioning, subtype and bot messages', async () => {
  const { app, chat } = setupHandlers();
  assert.ok(app.handlers.message);
  /** @type {Array<IncomingSlackMessage | undefined>} */
  const cases = [
    undefined,
    { ...baseMessage, channel_type: 'im', text: 'hi <@B1>' },
    { ...baseMessage, channel_type: 'im', subtype: 'message_changed' },
    { ...baseMessage, channel_type: 'im', bot_id: 'BX' },
    { ...baseMessage, channel_type: 'im', bot_profile: {} },
  ];
  for (const message of cases) {
    const { say, args } = messageArgs(message);
    await app.handlers.message(args);
    assert.strictEqual(say.calls.length, 0);
  }
  assert.strictEqual(chat.calls.length, 0);
});

test('message handler answers canned trigger words', async () => {
  const { app } = setupHandlers();
  assert.ok(app.handlers.message);
  const handler = app.handlers.message;
  /** @param {string} text */
  const run = async (text) => {
    const { say, args } = messageArgs({ ...baseMessage, channel_type: 'channel', text });
    await handler(args);
    return say.calls;
  };

  assert.deepStrictEqual(await run('I love you, Data'), ['I know.']);
  assert.deepStrictEqual(await run('open the pod bay door'), [
    "I'm sorry Geordi, I'm afraid I can't do that.",
  ]);
  assert.strictEqual(app.userInfoCalls[0].token, 'xoxb-test');
  assert.strictEqual((await run('danceparty')).length, 1);
  assert.match(asPayloadObj((await run('tiktok')).at(0)).text || '', /Party mode/);
  assert.match(asPayloadObj((await run('rickroll')).at(0)).text || '', /Rickroll/);
});

test('message handler answers Star Trek LCARS triggers and rare Lore easter egg', async (t) => {
  const { app } = setupHandlers();
  assert.ok(app.handlers.message);
  const handler = app.handlers.message;

  /** @param {string} text */
  const run = async (text) => {
    const { say, args } = messageArgs({ ...baseMessage, channel_type: 'channel', text });
    await handler(args);
    return say.calls;
  };

  // Suppress Lore RNG to test primary LCARS cards deterministically.
  const randMock = t.mock.method(Math, 'random', () => 0.9);
  const red = await run('Sound red alert!');
  assert.strictEqual(red.length, 1);
  assert.match(asPayloadObj(red[0]).text || '', /RED ALERT/);

  const tea = await run('Computer, tea, Earl Grey, hot.');
  assert.strictEqual(tea.length, 1);
  assert.match(asPayloadObj(tea[0]).text || '', /Earl Grey/);

  const makeItSo = await run('Make it so!');
  assert.strictEqual(makeItSo.length, 1);
  assert.match(asPayloadObj(makeItSo[0]).text || '', /Executing bridge order/);

  const engage = await run('Warp 9, engage!');
  assert.strictEqual(engage.length, 1);
  assert.match(asPayloadObj(engage[0]).text || '', /Warp 9/);

  // Normal work chat containing "engage" must not trigger.
  const normal = await run("Let's engage the security team tomorrow");
  assert.strictEqual(normal.length, 0);

  // Trigger Lore easter egg by returning 0 from Math.random.
  randMock.mock.mockImplementation(() => 0);
  const withLore = await run('make it so');
  assert.strictEqual(withLore.length, 2);
  assert.match(asPayloadObj(withLore[0]).text || '', /Executing bridge order/);
  assert.match(asPayloadObj(withLore[1]).text || '', /Lore:/);
});

test('message handler pod bay falls back to real_name, then "Dave" on users.info failure', async () => {
  const { app } = setupHandlers();
  assert.ok(app.handlers.message);
  app.userInfo = async () => ({ user: { profile: {}, real_name: 'Jean-Luc' } });
  let { say, args } = messageArgs({ ...baseMessage, text: 'open the pod bay door' });
  await app.handlers.message(args);
  assert.match(String(say.calls[0]), /Jean-Luc/);

  app.userInfo = async () => {
    throw new Error('ratelimited');
  };
  ({ say, args } = messageArgs({ ...baseMessage, text: 'open the pod bay door' }));
  await app.handlers.message(args);
  assert.match(String(say.calls[0]), /Dave/);
});

test('message handler ignores non-trigger channel messages', async () => {
  const { app, chat } = setupHandlers();
  assert.ok(app.handlers.message);
  const { say, args } = messageArgs({ ...baseMessage, channel_type: 'channel' });
  await app.handlers.message(args);
  assert.strictEqual(say.calls.length, 0);
  assert.strictEqual(chat.calls.length, 0);
});

test('message handler routes DMs (including file_share) to the chat turn', async () => {
  const { app, chat } = setupHandlers();
  assert.ok(app.handlers.message);
  const { say, args } = messageArgs({ ...baseMessage, channel_type: 'im', subtype: 'file_share' });
  await app.handlers.message(args);
  assert.deepStrictEqual(say.calls, ['Affirmative.']);
  assert.strictEqual(chat.calls.length, 1);
});

test('message handler streams MPIM replies in-thread rooted at the user message when enabled', async () => {
  const { app } = setupHandlers({
    streamReplies: true,
    chat: makeFakeStreamingChat({ reply: 'Streamed.' }),
  });
  assert.ok(app.handlers.message);
  const client = makeFakeSlackClient();
  const { say, args } = messageArgs({ ...baseMessage, channel_type: 'mpim' }, { client });
  await app.handlers.message(args);

  assert.strictEqual(say.calls.length, 0);
  assert.strictEqual(client.streams.length, 1);
  assert.strictEqual(client.posts.length, 0);
  assert.deepStrictEqual(client.streams[0].args, {
    channel: 'C1',
    thread_ts: '111.222',
    recipient_team_id: 'T1',
    recipient_user_id: 'U1',
    buffer_size: 64,
  });
});

test('message handler replies in-thread for MPIMs even without streaming', async () => {
  const { app } = setupHandlers({ streamReplies: false });
  assert.ok(app.handlers.message);
  const { say, args } = messageArgs({ ...baseMessage, channel_type: 'mpim' });
  await app.handlers.message(args);
  assert.deepStrictEqual(say.calls, [{ text: 'Affirmative.', thread_ts: '111.222' }]);

  const guidance = messageArgs({
    ...baseMessage,
    channel_type: 'mpim',
    text: 'summarize this thread',
  });
  await app.handlers.message(guidance.args);
  assert.strictEqual(asPayloadObj(guidance.say.calls[0]).thread_ts, '111.222');
});

test('message handler streams top-level 1:1 DM replies flat via postMessage/update', async () => {
  const { app } = setupHandlers({
    streamReplies: true,
    chat: makeFakeStreamingChat({ reply: 'Flat DM reply.' }),
  });
  assert.ok(app.handlers.message);
  const client = makeFakeSlackClient();
  const { say, args } = messageArgs(
    { ...baseMessage, channel: 'D1', channel_type: 'im' },
    { client }
  );
  await app.handlers.message(args);

  assert.strictEqual(say.calls.length, 0);
  assert.strictEqual(client.streams.length, 0);
  assert.deepStrictEqual(client.posts, [{ channel: 'D1', text: 'Flat DM reply.' }]);
});

test('message handler keeps replies inside an existing 1:1 DM thread', async () => {
  const { app: streamingApp } = setupHandlers({
    streamReplies: true,
    chat: makeFakeStreamingChat({ reply: 'In-thread DM.' }),
  });
  assert.ok(streamingApp.handlers.message);
  const client = makeFakeSlackClient();
  const streamed = messageArgs(
    { ...baseMessage, channel: 'D1', channel_type: 'im', thread_ts: '100.0' },
    { client }
  );
  await streamingApp.handlers.message(streamed.args);

  assert.strictEqual(streamed.say.calls.length, 0);
  assert.strictEqual(client.posts.length, 0);
  assert.strictEqual(client.streams.length, 1);
  assert.strictEqual(client.streams[0].args?.thread_ts, '100.0');

  const { app: plainApp } = setupHandlers({ streamReplies: false });
  assert.ok(plainApp.handlers.message);
  const plain = messageArgs({
    ...baseMessage,
    channel: 'D1',
    channel_type: 'im',
    thread_ts: '100.0',
  });
  await plainApp.handlers.message(plain.args);
  assert.deepStrictEqual(plain.say.calls, [{ text: 'Affirmative.', thread_ts: '100.0' }]);
});

test('message handler gives summary guidance for a DM summary request outside a thread', async () => {
  const { app, chat } = setupHandlers();
  assert.ok(app.handlers.message);
  const { say, args } = messageArgs({
    ...baseMessage,
    channel_type: 'im',
    text: 'summarize this thread',
  });
  await app.handlers.message(args);
  assert.strictEqual(say.calls.length, 1);
  assert.match(String(say.calls[0]), /from within the thread/);
  assert.strictEqual(chat.calls.length, 0);
});

test('message handler summarizes a DM thread in-thread without streaming', async () => {
  const { app } = setupHandlers({ chat: makeFakeChat({ reply: 'Briefing.' }) });
  assert.ok(app.handlers.message);
  const { say, args } = messageArgs({
    ...baseMessage,
    channel_type: 'im',
    thread_ts: '100.0',
    text: 'summarize',
  });
  await app.handlers.message(args);
  assert.deepStrictEqual(say.calls, [{ text: 'Briefing.', thread_ts: '100.0' }]);
});

test('message handler streams a DM thread summary into the thread when enabled', async () => {
  const { app } = setupHandlers({
    streamReplies: true,
    chat: makeFakeStreamingChat({ reply: 'Briefing.' }),
  });
  assert.ok(app.handlers.message);
  const client = makeFakeSlackClient({ messages: threadMessages });
  const { say, args } = messageArgs(
    { ...baseMessage, channel_type: 'im', thread_ts: '100.0', text: 'tl;dr' },
    { client, context: { teamId: undefined, enterpriseId: 'E1' } }
  );
  await app.handlers.message(args);

  assert.strictEqual(say.calls.length, 0);
  assert.strictEqual(client.streams[0].args?.thread_ts, '100.0');
  assert.strictEqual(client.streams[0].args?.recipient_team_id, 'E1');
});

// --- direct mention handler -------------------------------------------------

/**
 * @param {IncomingSlackMessage | undefined} message
 * @param {{ sayStream?: (args?: { buffer_size?: number }) => SlackStreamer }} [options]
 */
function mentionArgs(message, { sayStream } = {}) {
  const { say, args } = messageArgs(message);
  return { say, args: { ...args, sayStream } };
}

test('mention handler ignores undefined, subtype and bot messages', async () => {
  const { app, chat } = setupHandlers();
  assert.ok(app.handlers.mention);
  for (const message of [
    undefined,
    { ...baseMessage, subtype: 'channel_join' },
    { ...baseMessage, bot_id: 'BX' },
  ]) {
    const { say, args } = mentionArgs(message);
    await app.handlers.mention(args);
    assert.strictEqual(say.calls.length, 0);
  }
  assert.strictEqual(chat.calls.length, 0);
});

test('mention handler replies in-thread with help and the rules', async () => {
  const { app } = setupHandlers();
  assert.ok(app.handlers.mention);
  let { say, args } = mentionArgs({ ...baseMessage, text: '<@B1> help' });
  await app.handlers.mention(args);
  assert.strictEqual(asPayloadObj(say.calls[0]).thread_ts, '111.222');
  assert.match(asPayloadObj(say.calls[0]).text || '', /@Data help/);

  ({ say, args } = mentionArgs({ ...baseMessage, thread_ts: '100.0', text: '<@B1> the rules' }));
  await app.handlers.mention(args);
  assert.deepStrictEqual(asPayloadObj(say.calls[0]).thread_ts, '100.0');
  assert.match(asPayloadObj(say.calls[0]).text || '', /A robot may not/);
});

test('mention handler tells a dad joke and posts the zinger after a delay', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => fakeFetchResponse({ body: 'I am a joke.' }));
  t.mock.method(Math, 'random', () => 0);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { app } = setupHandlers();
  assert.ok(app.handlers.mention);
  const { say, args } = mentionArgs({ ...baseMessage, text: '<@B1> tell me a dad joke' });

  await app.handlers.mention(args);
  assert.strictEqual(say.calls.length, 1);
  assert.match(asPayloadObj(say.calls[0]).text || '', /^I am a joke\./);

  t.mock.timers.tick(10000);
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(say.calls.length, 2);
  assert.match(asPayloadObj(say.calls[1]).text || '', /tip your waiter/);
});

test('mention handler logs a failed zinger post without throwing', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => fakeFetchResponse({ body: 'joke' }));
  t.mock.method(Math, 'random', () => 0);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  /** @type {unknown[][]} */
  const errors = [];
  t.mock.method(logger, 'error', /** @param {unknown[]} a */ (...a) => errors.push(a));
  const { app } = setupHandlers();
  assert.ok(app.handlers.mention);
  const { args } = mentionArgs({ ...baseMessage, text: '<@B1> dad joke' });
  let n = 0;
  args.say = async () => {
    n += 1;
    if (n === 2) throw new Error('slack down');
  };

  await app.handlers.mention(args);
  t.mock.timers.tick(10000);
  await new Promise((r) => setImmediate(r));
  assert.match(String(errors.at(-1)?.[1]), /zinger/);
});

test('mention handler reports dad joke fetch failures in-thread in character', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('offline');
  });
  const { app } = setupHandlers();
  assert.ok(app.handlers.mention);
  const { say, args } = mentionArgs({ ...baseMessage, text: '<@B1> dad joke' });
  await app.handlers.mention(args);
  assert.match(asPayloadObj(say.calls[0]).text || '', /neural pathways/);
});

test('matchBotMention matches both leading and mid-sentence bot mentions', async () => {
  let called = 0;
  const next = async () => {
    called += 1;
  };
  await matchBotMention({
    message: { text: '<@B1> hello' },
    context: { botUserId: 'B1' },
    next,
  });
  await matchBotMention({
    message: { text: 'Hey <@B1>, what do you think?' },
    context: { botUserId: 'B1' },
    next,
  });
  await matchBotMention({
    message: { text: 'Hey <@OTHER>, what do you think?' },
    context: { botUserId: 'B1' },
    next,
  });
  assert.strictEqual(called, 2);
});

test('mention handler gives summary guidance when invoked outside a thread', async () => {
  const { app, chat } = setupHandlers();
  assert.ok(app.handlers.mention);
  const { say, args } = mentionArgs({ ...baseMessage, text: '<@B1> summarize this thread' });
  await app.handlers.mention(args);
  assert.strictEqual(say.calls.length, 1);
  assert.match(asPayloadObj(say.calls[0]).text || '', /from within the thread/);
  assert.strictEqual(chat.calls.length, 0);
});

test('mention handler summarizes the thread, streaming via sayStream when enabled', async () => {
  const streamer = makeFakeStreamer();
  /** @type {Array<{ buffer_size?: number } | undefined>} */
  const sayStreamArgs = [];
  const { app } = setupHandlers({
    streamReplies: true,
    chat: makeFakeStreamingChat({ reply: 'Briefing.' }),
  });
  assert.ok(app.handlers.mention);
  const { say, args } = mentionArgs(
    { ...baseMessage, thread_ts: '100.0', text: '<@B1> summarize this thread' },
    {
      sayStream: (a) => {
        sayStreamArgs.push(a);
        return streamer;
      },
    }
  );
  await app.handlers.mention(args);
  assert.strictEqual(say.calls.length, 0);
  assert.deepStrictEqual(sayStreamArgs, [{ buffer_size: 64 }]);
  assert.strictEqual(streamer.stops.length, 1);
});

test('mention handler summarizes via say when streaming is off', async () => {
  const { app } = setupHandlers({ chat: makeFakeChat({ reply: 'Briefing.' }) });
  assert.ok(app.handlers.mention);
  const { say, args } = mentionArgs({ ...baseMessage, thread_ts: '100.0', text: '<@B1> summary' });
  await app.handlers.mention(args);
  assert.deepStrictEqual(say.calls, [{ text: 'Briefing.', thread_ts: '100.0' }]);
});

test('mention handler routes everything else to an in-thread chat turn', async () => {
  const { app, chat } = setupHandlers();
  assert.ok(app.handlers.mention);
  const { say, args } = mentionArgs({ ...baseMessage, text: '<@B1> what is warp 9?' });
  await app.handlers.mention(args);
  assert.deepStrictEqual(say.calls, [{ text: 'Affirmative.', thread_ts: '111.222' }]);
  assert.strictEqual(chat.calls.length, 1);
});

test('mention handler streams chat replies via sayStream when enabled', async () => {
  const streamer = makeFakeStreamer();
  const { app } = setupHandlers({
    streamReplies: true,
    chat: makeFakeStreamingChat({ reply: 'Streamed.' }),
  });
  assert.ok(app.handlers.mention);
  const { say, args } = mentionArgs(
    { ...baseMessage, text: '<@B1> hi' },
    { sayStream: () => streamer }
  );
  await app.handlers.mention(args);
  assert.strictEqual(say.calls.length, 0);
  assert.strictEqual(streamer.appends.map((a) => a.markdown_text).join(''), 'Streamed.');
});

test('mention handler stays flat for top-level 1:1 DM mentions', async () => {
  const streamer = makeFakeStreamer();
  const { app } = setupHandlers({
    streamReplies: true,
    chat: makeFakeStreamingChat({ reply: 'Flat mention.' }),
  });
  assert.ok(app.handlers.mention);

  const client = makeFakeSlackClient();
  const chatTurn = messageArgs(
    { ...baseMessage, channel: 'D1', channel_type: 'im', text: '<@B1> hi' },
    { client }
  );
  await app.handlers.mention({ ...chatTurn.args, sayStream: () => streamer });
  assert.strictEqual(chatTurn.say.calls.length, 0);
  assert.strictEqual(streamer.appends.length, 0);
  assert.deepStrictEqual(client.posts, [{ channel: 'D1', text: 'Flat mention.' }]);

  const helpTurn = messageArgs({
    ...baseMessage,
    channel: 'D1',
    channel_type: 'im',
    text: '<@B1> help',
  });
  await app.handlers.mention(helpTurn.args);
  assert.strictEqual(typeof helpTurn.say.calls[0], 'string');
  assert.match(String(helpTurn.say.calls[0]), /@Data help/);
});

test('odds queries stream through both DMs and @-mentions with four-decimal prompt framing', async () => {
  /** @type {ChatMessage[][]} */
  const seen = [];
  const streamingChat = {
    /** @param {{ messages: ChatMessage[] }} params */
    async chat({ messages }) {
      seen.push(messages);
      return { text: '12.3456%.' };
    },
    /** @param {{ messages: ChatMessage[], onDelta: DeltaHandler }} params */
    async chatStream({ messages, onDelta }) {
      seen.push(messages);
      await onDelta('12.3456%. ');
      await onDelta('Factoring in warp turbulence.');
      return { text: '12.3456%. Factoring in warp turbulence.' };
    },
  };

  const { app, deps } = setupHandlers({ streamReplies: true, chat: streamingChat });
  assert.ok(app.handlers.message);
  assert.ok(app.handlers.mention);

  // 1. Streaming top-level 1:1 DM odds query (flat postMessage, no thread stream)
  const dmClient = makeFakeSlackClient({ messages: threadMessages });
  const dm = messageArgs(
    { ...baseMessage, channel: 'D1', channel_type: 'im', text: 'what are the odds of rain?' },
    { client: dmClient }
  );
  await app.handlers.message(dm.args);
  assert.strictEqual(dm.say.calls.length, 0);
  assert.strictEqual(dmClient.streams.length, 0);
  assert.strictEqual(dmClient.posts.length, 1);
  assert.strictEqual(dmClient.posts[0].thread_ts, undefined);
  assert.match(dmClient.posts[0].text, /12\.3456%/);
  assert.match(seen[0][0].content, /four decimal places/i);
  const dmHistory = await deps.convoStore.get('convo:U1');
  assert.strictEqual(dmHistory?.[0].content, 'what are the odds of rain?');

  // 2. Streaming @-mention odds query
  const mentionStreamer = makeFakeStreamer();
  const mention = mentionArgs(
    { ...baseMessage, text: '<@B1> calculate the probability of a clean deploy' },
    { sayStream: () => mentionStreamer }
  );
  await app.handlers.mention(mention.args);
  assert.strictEqual(mention.say.calls.length, 0);
  assert.match(mentionStreamer.appends.map((a) => a.markdown_text).join(''), /12\.3456%/);
  const mentionTurn = seen[1].at(-1)?.content || '';
  assert.match(mentionTurn, /four decimal places/i);
  assert.ok(!mentionTurn.includes('<@B1>'));

  // 3. Normal technical probability question is NOT wrapped with odds framing
  const techStreamer = makeFakeStreamer();
  const tech = mentionArgs(
    { ...baseMessage, text: '<@B1> what is a probability distribution in statistics?' },
    { sayStream: () => techStreamer }
  );
  await app.handlers.mention(tech.args);
  assert.doesNotMatch(seen[2].at(-1)?.content || '', /four decimal places/i);
});

test('poetry requests stream in-thread with :brain: reaction and bypass convoStore', async () => {
  /** @type {ChatMessage[][]} */
  const seen = [];
  const streamingChat = {
    /** @param {{ messages: ChatMessage[] }} params */
    async chat({ messages }) {
      seen.push(messages);
      return { text: 'Ode to Redis' };
    },
    /** @param {{ messages: ChatMessage[], onDelta: DeltaHandler }} params */
    async chatStream({ messages, onDelta }) {
      seen.push(messages);
      await onDelta('Ode to Redis\n');
      await onDelta('In-memory store of volatile keys...');
      return { text: 'Ode to Redis\nIn-memory store of volatile keys...' };
    },
  };

  const { app, deps } = setupHandlers({ streamReplies: true, chat: streamingChat });
  await deps.convoStore.set('convo:U1', [
    { role: 'user', content: 'keep this untouched' },
    { role: 'assistant', content: 'acknowledged' },
  ]);
  assert.ok(app.handlers.mention);

  const streamer = makeFakeStreamer();
  const mention = mentionArgs(
    { ...baseMessage, text: '<@B1> poem about Redis' },
    { sayStream: () => streamer }
  );
  await app.handlers.mention(mention.args);

  assert.strictEqual(mention.say.calls.length, 0);
  assert.strictEqual(app.added.length, 1);
  assert.strictEqual(app.added[0].name, 'brain');
  assert.strictEqual(app.removed.length, 1);
  assert.match(streamer.appends.map((a) => a.markdown_text).join(''), /Ode to Redis/);
  // One-shot prompt only — prior history was bypassed and left untouched.
  assert.strictEqual(seen[0].length, 1);
  assert.match(seen[0][0].content, /Ode to Spot/);
  assert.match(seen[0][0].content, /"Redis"/);
  const stored = await deps.convoStore.get('convo:U1');
  assert.strictEqual(stored?.length, 2);
});

// --- /image -----------------------------------------------------------------

/**
 * @param {Partial<SlackCommandPayload>} command
 * @param {{ ackThrows?: boolean, respondThrows?: boolean }} [options]
 */
function makeCommandArgs(command, { ackThrows = false, respondThrows = false } = {}) {
  /** @type {SlackRespondPayload[]} */
  const responses = [];
  /** @type {Array<{ token?: string, channel_id: string, file: Buffer, filename: string, title: string, initial_comment: string, alt_text: string }>} */
  const uploads = [];
  let acked = 0;
  /** @type {CommandHandlerArgs} */
  const args = {
    command: { channel_id: 'C1', user_id: 'U1', ...command },
    async ack() {
      acked += 1;
      if (ackThrows) throw new Error('ack failed');
    },
    async respond(payload) {
      if (respondThrows) throw new Error('respond failed');
      responses.push(payload);
    },
    client: {
      files: {
        async uploadV2(uploadArgs) {
          uploads.push(uploadArgs);
        },
      },
    },
  };
  return {
    responses,
    uploads,
    get acked() {
      return acked;
    },
    args,
  };
}

const flushMicrotasks = () => new Promise((r) => setImmediate(r));

function makeFakeGemini({ fail = false } = {}) {
  return {
    models: {
      async generateContent() {
        if (fail) throw new Error('quota exceeded');
        return {
          candidates: [
            {
              content: { parts: [{ inlineData: { data: Buffer.from('PNG').toString('base64') } }] },
            },
          ],
        };
      },
    },
  };
}

test('/image asks for a prompt when none is given', async () => {
  const { app } = setupHandlers();
  const cmd = makeCommandArgs({ text: '   ' });
  await app.handlers.commands['/image'](cmd.args);
  assert.strictEqual(cmd.acked, 1);
  assert.match(cmd.responses[0].text, /I need a description/);
  assert.strictEqual(cmd.responses[0].response_type, 'ephemeral');
});

test('/image generates and uploads the image to the channel', async () => {
  const { app } = setupHandlers({ geminiClient: makeFakeGemini(), geminiImageModel: 'img-model' });
  const cmd = makeCommandArgs({ text: 'a starship' });
  await app.handlers.commands['/image'](cmd.args);
  await flushMicrotasks();

  assert.match(cmd.responses[0].text, /Generating image for prompt: "a starship"/);
  assert.strictEqual(cmd.uploads.length, 1);
  assert.strictEqual(cmd.uploads[0].channel_id, 'C1');
  assert.strictEqual(cmd.uploads[0].token, 'xoxb-test');
  assert.strictEqual(cmd.uploads[0].file.toString(), 'PNG');
  assert.strictEqual(cmd.uploads[0].title, 'a starship');
});

test('/image reports async generation failures ephemerally and survives respond errors', async () => {
  const { app } = setupHandlers({ geminiClient: makeFakeGemini({ fail: true }) });
  const cmd = makeCommandArgs({ text: 'a starship' });
  await app.handlers.commands['/image'](cmd.args);
  await flushMicrotasks();

  assert.strictEqual(cmd.uploads.length, 0);
  assert.match(cmd.responses.at(-1)?.text || '', /Image generation failed: quota exceeded/);
  assert.strictEqual(cmd.responses.at(-1)?.replace_original, false);

  // If the follow-up respond() fails during async error handling, it must not throw unhandled.
  const failingRespond = makeCommandArgs({ text: 'a starship' });
  let respondCalls = 0;
  failingRespond.args.respond = async () => {
    respondCalls += 1;
    if (respondCalls >= 2) throw new Error('response_url expired');
  };
  await app.handlers.commands['/image'](failingRespond.args);
  await flushMicrotasks();
  assert.strictEqual(respondCalls, 2);
});

test('/image scrubs secrets and truncates verbose errors before replying', async () => {
  const secretFail = {
    models: {
      async generateContent() {
        throw new Error('Auth failed with Bearer secret_token_xyz');
      },
    },
  };
  const { app } = setupHandlers({ geminiClient: secretFail });
  const cmd = makeCommandArgs({ text: 'a nebula' });
  await app.handlers.commands['/image'](cmd.args);
  await flushMicrotasks();

  const text = cmd.responses.at(-1)?.text || '';
  assert.ok(!text.includes('secret_token_xyz'));
  assert.match(text, /Bearer \[REDACTED\]/);
});

test('runChatTurn skips oversized image attachments based on content-length or body size', async (t) => {
  t.mock.method(
    globalThis,
    'fetch',
    /** @param {string | URL | Request} url */
    async (url) => {
      const u = String(url);
      if (u.endsWith('/big-header')) {
        return /** @type {Response} */ (
          /** @type {unknown} */ ({
            ok: true,
            status: 200,
            headers: new Headers({ 'content-length': String(12 * 1024 * 1024) }),
            async arrayBuffer() {
              throw new Error('should not download body');
            },
          })
        );
      }
      return /** @type {Response} */ (
        /** @type {unknown} */ ({
          ok: true,
          status: 200,
          headers: new Headers(),
          async arrayBuffer() {
            return new Uint8Array(10 * 1024 * 1024 + 1).buffer;
          },
        })
      );
    }
  );
  const chat = makeFakeChat();
  const deps = makeDeps({ chat });
  const say = makeSay();

  await runChatTurn({
    message: {
      ...baseMessage,
      text: 'check these',
      files: [
        { id: 'F1', mimetype: 'image/png', url_private: 'https://files/big-header' },
        { id: 'F2', mimetype: 'image/png', url_private: 'https://files/big-body' },
      ],
    },
    say,
    deps,
    errorLabel: 'test:',
  });

  assert.strictEqual(chat.calls[0].messages.at(-1)?.images, undefined);
});

test('/image reports an error when ack fails, and survives respond failing too', async () => {
  const { app } = setupHandlers();
  const cmd = makeCommandArgs({ text: 'x' }, { ackThrows: true });
  await app.handlers.commands['/image'](cmd.args);
  assert.match(cmd.responses[0].text, /Error processing command: ack failed/);

  const both = makeCommandArgs({ text: 'x' }, { ackThrows: true, respondThrows: true });
  await assert.doesNotReject(app.handlers.commands['/image'](both.args));
});

// --- /forget ----------------------------------------------------------------

test('/forget clears the invoking user history and confirms ephemerally', async () => {
  const { app, deps } = setupHandlers();
  await deps.convoStore.set('convo:U1', [{ role: 'user', content: 'hi' }]);
  const cmd = makeCommandArgs({});
  await app.handlers.commands['/forget'](cmd.args);

  assert.strictEqual(await deps.convoStore.get('convo:U1'), undefined);
  assert.match(cmd.responses[0].text, /blank slate/);
  assert.strictEqual(cmd.responses[0].response_type, 'ephemeral');
});

test('/forget reports store failures, and survives respond failing too', async () => {
  const convoStore = makeFakeConvoStore();
  convoStore.delete = async () => {
    throw new Error('redis down');
  };
  const { app } = setupHandlers({ convoStore });
  const cmd = makeCommandArgs({});
  await app.handlers.commands['/forget'](cmd.args);
  assert.match(cmd.responses[0].text, /unable to clear.*redis down/);

  const both = makeCommandArgs({}, { respondThrows: true });
  await assert.doesNotReject(app.handlers.commands['/forget'](both.args));
});

// --- /diag and @Data status -------------------------------------------------

test('@Data status replies in-thread with diagnostics and bypasses the LLM', async () => {
  const convoStore = makeFakeConvoStore();
  await convoStore.set('convo:U1', [
    { role: 'user', content: 'hello' },
    { role: 'assistant', content: 'greetings' },
  ]);
  let chatCalled = false;
  const { app } = setupHandlers({
    convoStore,
    streamReplies: true,
    memoryTtlHours: 12,
    chat: {
      backend: 'ollama',
      model: 'gemma4:26b-a4b-it-qat',
      async chat() {
        chatCalled = true;
        return { text: 'should not be called' };
      },
    },
  });
  assert.ok(app.handlers.mention);

  const { say, args } = mentionArgs({ ...baseMessage, text: '<@B1> status' });
  await app.handlers.mention(args);

  assert.strictEqual(chatCalled, false);
  assert.strictEqual(say.calls.length, 1);
  const reply = asPayloadObj(say.calls[0]);
  assert.strictEqual(reply.thread_ts, '111.222');
  assert.match(reply.text || '', /Positronic diagnostics nominal/);
  assert.match(reply.text || '', /ollama \(gemma4:26b-a4b-it-qat\)/);
  assert.match(reply.text || '', /TTL: 12 hours/);
});

test('/diag replies ephemerally and reports degraded Redis without throwing', async () => {
  const failingStore = makeFakeConvoStore();
  failingStore.get = async () => {
    throw new Error('ECONNREFUSED redis://user:topsecret@redis:6379');
  };
  const { app } = setupHandlers({
    convoStore: failingStore,
    streamReplies: false,
    botToken: 'xoxb-never-expose-me',
  });
  const cmd = makeCommandArgs({});
  await app.handlers.commands['/diag'](cmd.args);

  assert.strictEqual(cmd.acked, 1);
  assert.strictEqual(cmd.responses.length, 1);
  assert.strictEqual(cmd.responses[0].response_type, 'ephemeral');
  assert.match(cmd.responses[0].text, /Positronic diagnostics degraded/);
  assert.ok(!JSON.stringify(cmd.responses[0]).includes('topsecret'));
  assert.ok(!JSON.stringify(cmd.responses[0]).includes('xoxb-never-expose-me'));
});

// --- App Home ---------------------------------------------------------------

test('App Home event and action handlers publish and refresh views through registerHandlers', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    status: 200,
    text: async () => 'I only know 25 letters of the alphabet. I do not know y.',
  }));
  const convoStore = makeFakeConvoStore();
  await convoStore.set('convo:U1', [
    { role: 'user', content: 'hello' },
    { role: 'assistant', content: 'greetings' },
  ]);
  const { app } = setupHandlers({
    convoStore,
    memoryTtlHours: 48,
    chat: {
      backend: 'ollama',
      model: 'gemma4:26b-a4b-it-qat',
      async chat() {
        return { text: 'ok' };
      },
    },
  });

  /** @type {Array<{ user_id: string, view: SlackHomeView }>} */
  const published = [];
  const viewsClient = {
    views: {
      /** @param {{ user_id: string, view: SlackHomeView }} args */
      async publish(args) {
        published.push(args);
        return { ok: true };
      },
    },
  };

  await app.handlers.events.app_home_opened({
    event: { user: 'U1', tab: 'home' },
    client: viewsClient,
  });
  assert.strictEqual(published.length, 1);
  assert.match(JSON.stringify(published[0].view), /1 turn saved/);
  assert.match(JSON.stringify(published[0].view), /48 hours/);

  let ackCount = 0;
  const ack = async () => {
    ackCount += 1;
  };

  await app.handlers.actions[HOME_ACTION_DAD_JOKE]({
    ack,
    body: { user: { id: 'U1' } },
    client: viewsClient,
  });
  assert.strictEqual(published.length, 2);
  assert.match(JSON.stringify(published[1].view), /25 letters of the alphabet/);

  await app.handlers.actions[HOME_ACTION_CLEAR_MEMORY]({
    ack,
    body: { user: { id: 'U1' } },
    client: viewsClient,
  });
  assert.strictEqual(published.length, 3);
  assert.match(JSON.stringify(published[2].view), /0 turns saved/);
  assert.match(JSON.stringify(published[2].view), /Memory cleared/);

  await app.handlers.actions[HOME_ACTION_REFRESH]({
    ack,
    body: { user: { id: 'U1' } },
    client: viewsClient,
  });
  assert.strictEqual(published.length, 4);
  assert.match(JSON.stringify(published[3].view), /Dashboard refreshed/);
  assert.strictEqual(ackCount, 3);
});

// --- start ------------------------------------------------------------------

test('start registers handlers, starts the app, and wires graceful shutdown', async (t) => {
  /** @type {Record<string, (...args: unknown[]) => unknown>} */
  const listeners = {};
  t.mock.method(
    process,
    'on',
    /**
     * @param {string} event
     * @param {(...args: unknown[]) => unknown} fn
     */
    (event, fn) => {
      listeners[event] = fn;
      return process;
    }
  );
  const exit = t.mock.method(process, 'exit', () => /** @type {never} */ (undefined));
  t.mock.method(logger, 'error', () => {});
  t.mock.method(logger, 'fatal', () => {});

  const app = makeFakeBoltApp();
  /** @type {number | string | null} */
  let started = null;
  let stops = 0;
  let disconnects = 0;
  app.start = async (port) => {
    started = port ?? null;
  };
  app.stop = async () => {
    stops += 1;
  };

  const convoStore = Object.assign(makeFakeConvoStore(), {
    async disconnect() {
      disconnects += 1;
    },
  });

  await start(makeDeps({ app, convoStore }));

  assert.ok(started !== null);
  assert.strictEqual(typeof app.handlers.message, 'function');
  assert.deepStrictEqual(Object.keys(listeners).sort(), [
    'SIGINT',
    'SIGTERM',
    'uncaughtException',
    'unhandledRejection',
  ]);

  // Repeated signals are idempotent: only the first triggers stop/disconnect/exit.
  await listeners.SIGINT();
  await listeners.SIGTERM();
  assert.strictEqual(stops, 1);
  assert.strictEqual(disconnects, 1);
  assert.strictEqual(exit.mock.callCount(), 1);
  assert.deepStrictEqual(exit.mock.calls[0].arguments, [0]);

  // Fatal errors exit with code 1 in a fresh start() instance.
  const app2 = makeFakeBoltApp();
  app2.stop = async () => {
    throw new Error('stop error');
  };
  await start(makeDeps({ app: app2 }));
  listeners.uncaughtException(new Error('kaboom'));
  await flushMicrotasks();
  assert.strictEqual(exit.mock.callCount(), 2);
  assert.deepStrictEqual(exit.mock.calls[1].arguments, [1]);

  // Unhandled promise rejection also exits with code 1.
  const app3 = makeFakeBoltApp();
  await start(makeDeps({ app: app3 }));
  listeners.unhandledRejection(new Error('unhandled'));
  await flushMicrotasks();
  assert.strictEqual(exit.mock.callCount(), 3);
  assert.deepStrictEqual(exit.mock.calls[2].arguments, [1]);
});
