// Local interactive QA harness for driving the real Bolt handlers in app.js
// without live Slack credentials, Redis, or external LLM APIs.
//
// Uses a real in-memory Keyv store for conversation memory and deterministic
// mock Slack/LLM/Gemini adapters so developers and coding agents can test
// DMs, @-mentions, streaming, reactions, thread summaries, /image, and /forget
// interactively or via automated smoke checks.

import Keyv from 'keyv';

import { registerHandlers } from '../app.js';

/** @typedef {import('./types.js').AppDeps} AppDeps */
/** @typedef {import('./types.js').ChatMessage} ChatMessage */
/** @typedef {import('./types.js').CommandHandlerArgs} CommandHandlerArgs */
/** @typedef {import('./types.js').GeminiClientLike} GeminiClientLike */
/** @typedef {import('./types.js').IncomingSlackMessage} IncomingSlackMessage */
/** @typedef {import('./types.js').MessageHandlerArgs} MessageHandlerArgs */
/** @typedef {import('./types.js').SayPayload} SayPayload */
/** @typedef {import('./types.js').SlackAppLike} SlackAppLike */
/** @typedef {import('./types.js').SlackStreamer} SlackStreamer */
/** @typedef {import('./types.js').SlackSummaryClient} SlackSummaryClient */
/** @typedef {import('./types.js').SlackThreadMessage} SlackThreadMessage */
/** @typedef {import('./types.js').StreamingChatAdapter} StreamingChatAdapter */

// Valid 1x1 transparent PNG used by the mock Gemini image backend.
const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const DEFAULT_THREAD_MESSAGES = /** @type {SlackThreadMessage[]} */ ([
  { ts: '1000.001', user: 'U_ALICE', text: 'Should we move session storage to Redis?' },
  { ts: '1000.002', user: 'U_BOB', text: 'Yes, Redis with a 24h TTL keeps restarts stateless.' },
  { ts: '1000.003', user: 'U_ALICE', text: 'Agreed, let us ship it after adding coverage gates.' },
]);

/** @type {Record<string, { real_name: string, profile: { display_name: string } }>} */
const DEFAULT_USERS = {
  U_QA: { real_name: 'Commander QA', profile: { display_name: 'QA' } },
  U_ALICE: { real_name: 'Alice Picard', profile: { display_name: 'Alice' } },
  U_BOB: { real_name: 'Bob Geordi', profile: { display_name: 'Bob' } },
};

/**
 * Deterministic in-character mock chat adapter supporting both chat() and chatStream().
 * Reflects prior turn count so multi-turn memory and /forget are observable.
 * @returns {StreamingChatAdapter}
 */
export function createMockChatAdapter() {
  /**
   * @param {ChatMessage[]} messages
   * @returns {string}
   */
  function buildReply(messages) {
    const last = messages.at(-1)?.content || '';
    if (/summarize the following slack thread/i.test(last)) {
      return 'Summary: Alice and Bob agreed to use Redis with a 24-hour TTL for stateless restarts once coverage gates are in place.';
    }
    if (/--- THREAD CONTEXT ---/i.test(last)) {
      const hasParticipants = last.includes('Alice:') && last.includes('Bob:');
      return `Affirmative. Using thread context${hasParticipants ? ' (Alice and Bob on Redis)' : ''}, I concur with the proposed approach.`;
    }
    const priorTurns = Math.floor((messages.length - 1) / 2);
    const cleaned = last.replace(/<@[^>]+>/g, '').trim();
    return `Affirmative. You said "${cleaned}" (prior turns in memory: ${priorTurns}).`;
  }

  return {
    backend: 'mock',
    model: 'mock-data-qa',
    async chat({ messages }) {
      return { text: buildReply(messages) };
    },
    async chatStream({ messages, onDelta }) {
      const full = buildReply(messages);
      const chunks = full.match(/\S+\s*/g) || [full];
      for (const chunk of chunks) {
        await onDelta(chunk);
      }
      return { text: full };
    },
  };
}

/**
 * Mock Gemini client returning a valid 1x1 PNG buffer for /image QA.
 * @returns {GeminiClientLike}
 */
export function createMockGeminiClient() {
  return {
    models: {
      async generateContent() {
        return {
          candidates: [
            {
              content: {
                parts: [{ inlineData: { mimeType: 'image/png', data: SAMPLE_PNG_BASE64 } }],
              },
            },
          ],
        };
      },
    },
  };
}

/**
 * Extract readable text from a Slack say() payload.
 * @param {SayPayload} payload
 * @returns {string}
 */
function formatSayPayload(payload) {
  if (typeof payload === 'string') return payload;
  return payload.text || JSON.stringify(payload);
}

/**
 * @typedef {{
 *   kind: 'say' | 'stream' | 'ephemeral' | 'reaction_add' | 'reaction_remove' | 'file_upload',
 *   text?: string,
 *   threadTs?: string,
 *   reaction?: string,
 *   filename?: string,
 *   bytes?: number,
 * }} QaEvent
 */

/**
 * Create a mock Slack Bolt app that captures registered handlers and records
 * all outgoing messages, streams, reactions, ephemeral replies, and uploads.
 */
function createMockSlackApp() {
  /** @type {((args: MessageHandlerArgs) => Promise<void>) | null} */
  let messageHandler = null;
  /** @type {((args: MessageHandlerArgs) => Promise<void>) | null} */
  let mentionHandler = null;
  /** @type {Map<string, (args: CommandHandlerArgs) => Promise<void>>} */
  const commandHandlers = new Map();
  /** @type {QaEvent[]} */
  const events = [];

  /** @type {SlackAppLike} */
  const app = {
    client: {
      reactions: {
        /** @param {{ name: string }} args */
        async add({ name }) {
          events.push({ kind: 'reaction_add', reaction: name });
        },
        /** @param {{ name: string }} args */
        async remove({ name }) {
          events.push({ kind: 'reaction_remove', reaction: name });
        },
      },
      users: {
        /** @param {{ user: string }} args */
        async info({ user }) {
          return {
            user: DEFAULT_USERS[user] || { real_name: user, profile: { display_name: user } },
          };
        },
      },
    },
    message(...args) {
      if (args.length === 1 && typeof args[0] === 'function') {
        messageHandler = /** @type {(args: MessageHandlerArgs) => Promise<void>} */ (args[0]);
      } else if (args.length >= 2 && typeof args[1] === 'function') {
        mentionHandler = /** @type {(args: MessageHandlerArgs) => Promise<void>} */ (args[1]);
      }
    },
    command(name, handler) {
      if (typeof name === 'string' && typeof handler === 'function') {
        commandHandlers.set(
          name,
          /** @type {(args: CommandHandlerArgs) => Promise<void>} */ (handler)
        );
      }
    },
    event() {},
    action() {},
    async start() {},
    async stop() {},
  };

  /**
   * @param {string | undefined} threadTs
   * @returns {SlackStreamer}
   */
  function createStreamer(threadTs) {
    /** @type {string[]} */
    const chunks = [];
    /** @type {SlackStreamer} */
    const streamer = {
      ts: undefined,
      async append({ markdown_text: delta }) {
        if (!streamer.ts) streamer.ts = threadTs || 'stream.1';
        chunks.push(delta);
      },
      async stop(args) {
        if (args?.markdown_text) chunks.push(args.markdown_text);
        events.push({ kind: 'stream', text: chunks.join(''), threadTs: streamer.ts });
      },
    };
    return streamer;
  }

  let flatPostSeq = 1;
  /** @type {Map<string, QaEvent>} */
  const postedFlatEvents = new Map();

  /** @type {SlackSummaryClient} */
  const summaryClient = {
    conversations: {
      async replies() {
        return { messages: DEFAULT_THREAD_MESSAGES, has_more: false };
      },
    },
    users: {
      async info({ user }) {
        return {
          user: DEFAULT_USERS[user] || { real_name: user, profile: { display_name: user } },
        };
      },
    },
    chat: {
      async postMessage({ channel, text, thread_ts: threadTs }) {
        const ts = `flat.${flatPostSeq++}`;
        /** @type {QaEvent} */
        const evt = { kind: 'stream', text, ...(threadTs ? { threadTs } : {}) };
        events.push(evt);
        postedFlatEvents.set(ts, evt);
        return { ts, channel };
      },
      async update({ ts, text }) {
        const evt = postedFlatEvents.get(ts);
        if (evt) evt.text = text;
        return { ok: true, ts };
      },
    },
    chatStream(args) {
      return createStreamer(args.thread_ts);
    },
  };

  const fileClient = {
    files: {
      /**
       * @param {{ filename: string, file: Buffer, initial_comment: string }} args
       */
      async uploadV2(args) {
        events.push({
          kind: 'file_upload',
          filename: args.filename,
          bytes: args.file.length,
          text: args.initial_comment,
        });
      },
    },
  };

  return {
    app,
    events,
    summaryClient,
    fileClient,
    createStreamer,
    getMessageHandler: () => messageHandler,
    getMentionHandler: () => mentionHandler,
    getCommandHandler: (/** @type {string} */ name) => commandHandlers.get(name),
  };
}

/**
 * Flush queued microtasks (used after /image dispatches async generation).
 * @returns {Promise<void>}
 */
async function flushAsyncWork() {
  for (let i = 0; i < 10; i++) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

export const QA_HELP_TEXT = [
  'Local QA commands:',
  '  dm <text>       Send a direct message to Data (bare text also sends a DM)',
  '  mention <text>  Send an @Data mention in a channel (replies in-thread)',
  '  channel <text>  Send a plain channel message (triggers canned phrases)',
  '  thread [text]   Request a thread summary inside a sample multi-user thread',
  '  /image <prompt> Invoke the /image slash command with mock Gemini PNG upload',
  '  /forget         Invoke /forget to clear your conversation history',
  '  /diag           Invoke /diag for ephemeral runtime diagnostics',
  '  /trivia [topic] Invoke /trivia (trek, deep-cuts, scifi, tech, scores)',
  '  help            Show this command list',
  '  quit / exit     Exit the interactive QA session',
].join('\n');

/**
 * Create an interactive local QA session wired to the real registerHandlers(deps).
 * @param {{
 *   botName?: string,
 *   botUserId?: string,
 *   userId?: string,
 *   channelId?: string,
 *   streamReplies?: boolean,
 *   chat?: StreamingChatAdapter,
 * }} [options]
 */
export function createLocalQaSession(options = {}) {
  const botName = options.botName || 'Data';
  const botUserId = options.botUserId || 'U_BOT';
  const userId = options.userId || 'U_QA';
  const channelId = options.channelId || 'C_QA';
  const streamReplies = options.streamReplies ?? true;

  const mock = createMockSlackApp();
  /** @type {Keyv<ChatMessage[]>} */
  const convoStore = new Keyv({ namespace: 'data-qa-local' });
  const chat = options.chat || createMockChatAdapter();

  /** @type {AppDeps} */
  const deps = {
    app: mock.app,
    chat,
    convoStore,
    geminiClient: createMockGeminiClient(),
    geminiImageModel: 'mock-gemini-image',
    botName,
    botToken: 'xoxb-local-qa-mock-token',
    streamReplies,
  };

  registerHandlers(deps);

  let msgSeq = 1;
  const nextTs = () => `2000.${String(msgSeq++).padStart(3, '0')}`;

  /**
   * @param {SayPayload} payload
   */
  async function recordSay(payload) {
    const threadTs = typeof payload === 'object' ? payload.thread_ts : undefined;
    mock.events.push({ kind: 'say', text: formatSayPayload(payload), threadTs });
  }

  /**
   * Run a handler and return only the events emitted during that turn.
   * @param {() => Promise<void>} fn
   * @returns {Promise<QaEvent[]>}
   */
  async function captureTurn(fn) {
    const startIdx = mock.events.length;
    await fn();
    return mock.events.slice(startIdx);
  }

  /**
   * @param {string} text
   * @returns {Promise<QaEvent[]>}
   */
  async function sendDm(text) {
    const handler = mock.getMessageHandler();
    if (!handler) throw new Error('Message handler was not registered');
    /** @type {IncomingSlackMessage} */
    const message = { text, user: userId, channel: 'D_QA', channel_type: 'im', ts: nextTs() };
    return captureTurn(() =>
      handler({
        message,
        say: recordSay,
        client: mock.summaryClient,
        context: { botUserId, userId, teamId: 'T_QA' },
      })
    );
  }

  /**
   * @param {string} text
   * @returns {Promise<QaEvent[]>}
   */
  async function sendChannel(text) {
    const handler = mock.getMessageHandler();
    if (!handler) throw new Error('Message handler was not registered');
    /** @type {IncomingSlackMessage} */
    const message = {
      text,
      user: userId,
      channel: channelId,
      channel_type: 'channel',
      ts: nextTs(),
    };
    return captureTurn(() =>
      handler({
        message,
        say: recordSay,
        client: mock.summaryClient,
        context: { botUserId, userId, teamId: 'T_QA' },
      })
    );
  }

  /**
   * @param {string} text
   * @param {{ threadTs?: string }} [opts]
   * @returns {Promise<QaEvent[]>}
   */
  async function sendMention(text, opts = {}) {
    const handler = mock.getMentionHandler();
    if (!handler) throw new Error('Mention handler was not registered');
    const ts = nextTs();
    const threadTs = opts.threadTs;
    /** @type {IncomingSlackMessage} */
    const message = {
      text: `<@${botUserId}> ${text}`,
      user: userId,
      channel: channelId,
      channel_type: 'channel',
      ts,
      ...(threadTs ? { thread_ts: threadTs } : {}),
    };
    return captureTurn(() =>
      handler({
        message,
        say: recordSay,
        sayStream: () => mock.createStreamer(threadTs || ts),
        client: mock.summaryClient,
        context: { botUserId, userId, teamId: 'T_QA' },
      })
    );
  }

  /**
   * @param {string} name
   * @param {string} text
   * @returns {Promise<QaEvent[]>}
   */
  async function runCommand(name, text = '') {
    const handler = mock.getCommandHandler(name);
    if (!handler) throw new Error(`Slash command ${name} was not registered`);
    return captureTurn(async () => {
      await handler({
        command: { text, channel_id: channelId, user_id: userId },
        ack: async () => {},
        respond: async (payload) => {
          mock.events.push({ kind: 'ephemeral', text: payload.text });
        },
        client: mock.fileClient,
      });
      if (name === '/image') {
        await flushAsyncWork();
      }
    });
  }

  /**
   * Execute one interactive CLI input line.
   * @param {string} rawLine
   * @returns {Promise<{ quit?: boolean, info?: string, events: QaEvent[] }>}
   */
  async function executeLine(rawLine) {
    const line = rawLine.trim();
    if (!line) return { events: [] };
    if (line === 'quit' || line === 'exit') return { quit: true, events: [] };
    if (line === 'help') return { info: QA_HELP_TEXT, events: [] };

    if (line.startsWith('/image')) {
      return { events: await runCommand('/image', line.slice('/image'.length).trim()) };
    }
    if (line === '/forget') {
      return { events: await runCommand('/forget', '') };
    }
    if (line === '/diag') {
      return { events: await runCommand('/diag', '') };
    }
    if (line === '/trivia' || line.startsWith('/trivia ')) {
      return { events: await runCommand('/trivia', line.slice('/trivia'.length).trim()) };
    }
    if (line.startsWith('mention ')) {
      return { events: await sendMention(line.slice('mention '.length).trim()) };
    }
    if (line.startsWith('channel ')) {
      return { events: await sendChannel(line.slice('channel '.length).trim()) };
    }
    if (line === 'thread' || line.startsWith('thread ')) {
      const prompt = line.slice('thread'.length).trim() || 'summarize this thread';
      return { events: await sendMention(prompt, { threadTs: '1000.001' }) };
    }
    if (line.startsWith('dm ')) {
      return { events: await sendDm(line.slice('dm '.length).trim()) };
    }
    return { events: await sendDm(line) };
  }

  return {
    sendDm,
    sendChannel,
    sendMention,
    runCommand,
    executeLine,
    convoStore,
    events: mock.events,
  };
}

/**
 * Format QA events for interactive CLI output.
 * @param {QaEvent[]} events
 * @returns {string}
 */
export function formatQaEvents(events) {
  if (!events.length) return '  (no response)';
  return events
    .map((e) => {
      if (e.kind === 'reaction_add') return `  [reaction +:${e.reaction}:]`;
      if (e.kind === 'reaction_remove') return `  [reaction -:${e.reaction}:]`;
      if (e.kind === 'stream') {
        return e.threadTs ? `  [stream thread=${e.threadTs}] ${e.text}` : `  [stream] ${e.text}`;
      }
      if (e.kind === 'ephemeral') return `  [ephemeral] ${e.text}`;
      if (e.kind === 'file_upload') {
        return `  [upload ${e.filename} (${e.bytes}B)] ${e.text}`;
      }
      return e.threadTs ? `  [say thread=${e.threadTs}] ${e.text}` : `  [say] ${e.text}`;
    })
    .join('\n');
}

/**
 * Run an automated end-to-end smoke suite exercising every major bot capability
 * through the real handlers in app.js with zero external services or secrets.
 * @param {{ streamReplies?: boolean }} [options]
 * @returns {Promise<{ passed: number, failed: number, results: Array<{ name: string, ok: boolean, detail: string }> }>}
 */
export async function runSmokeSuite(options = {}) {
  const session = createLocalQaSession(options);
  /** @type {Array<{ name: string, ok: boolean, detail: string }>} */
  const results = [];

  /**
   * @param {string} name
   * @param {() => Promise<string>} fn
   */
  async function check(name, fn) {
    try {
      const detail = await fn();
      results.push({ name, ok: true, detail });
    } catch (err) {
      results.push({
        name,
        ok: false,
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * @param {QaEvent[]} events
   * @returns {string}
   */
  const replyText = (events) =>
    events
      .filter((e) => e.kind === 'say' || e.kind === 'stream')
      .map((e) => e.text || '')
      .join('\n');

  await check('canned channel trigger ("i love you")', async () => {
    const events = await session.sendChannel('i love you');
    const text = replyText(events);
    if (text !== 'I know.') throw new Error(`Expected "I know.", got "${text}"`);
    return text;
  });

  await check('direct mention help (@Data help)', async () => {
    const events = await session.sendMention('help');
    const text = replyText(events);
    if (!text.includes('/image') || !text.includes('/forget')) {
      throw new Error('Help text missing expected slash commands');
    }
    return 'Returned command help in-thread';
  });

  await check('DM multi-turn chat with Keyv memory + reactions', async () => {
    const turn1 = await session.sendDm('Hello Data');
    const turn2 = await session.sendDm('Remember me?');
    const text2 = replyText(turn2);
    const hasReactions =
      turn1.some((e) => e.kind === 'reaction_add' && e.reaction === 'brain') &&
      turn1.some((e) => e.kind === 'reaction_remove' && e.reaction === 'brain');
    if (!hasReactions) throw new Error('Expected :brain: reaction add and remove');
    if (!text2.includes('prior turns in memory: 1')) {
      throw new Error(`Expected prior turns = 1, got "${text2}"`);
    }
    return text2;
  });

  await check('thread summarization (@Data summarize this thread)', async () => {
    const events = await session.sendMention('summarize this thread', { threadTs: '1000.001' });
    const text = replyText(events);
    if (!text.includes('Redis')) throw new Error(`Unexpected summary: "${text}"`);
    return text;
  });

  await check('/image slash command (ephemeral ack + PNG upload)', async () => {
    const events = await session.runCommand('/image', 'Enterprise orbiting Saturn');
    const uploaded = events.find((e) => e.kind === 'file_upload');
    if (!uploaded || !uploaded.bytes) throw new Error('Expected PNG file upload event');
    return `Uploaded ${uploaded.filename} (${uploaded.bytes} bytes)`;
  });

  await check('/forget slash command clears Keyv history', async () => {
    const forgetEvents = await session.runCommand('/forget');
    const ephemeral = forgetEvents.find((e) => e.kind === 'ephemeral');
    if (!ephemeral?.text?.includes('erased')) throw new Error('Missing /forget confirmation');
    const afterForget = await session.sendDm('Fresh start');
    const text = replyText(afterForget);
    if (!text.includes('prior turns in memory: 0')) {
      throw new Error(`Expected memory reset (0 prior turns), got "${text}"`);
    }
    return 'Memory cleared and verified on next turn';
  });

  const passed = results.filter((r) => r.ok).length;
  return { passed, failed: results.length - passed, results };
}
