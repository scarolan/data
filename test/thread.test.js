import test from 'node:test';
import assert from 'node:assert';

import { registerHandlers } from '../app.js';
import {
  buildThreadContextPrompt,
  buildTranscriptLines,
  fetchThreadContext,
  fetchThreadMessages,
  makeNameResolver,
  resolveThreadTurn,
  shouldUseThreadContext,
  trimTranscript,
} from '../lib/thread.js';

/** @typedef {import('../lib/types.js').ChatMessage} ChatMessage */
/** @typedef {import('../lib/types.js').MessageHandlerArgs} MessageHandlerArgs */
/** @typedef {import('../lib/types.js').SayPayload} SayPayload */
/** @typedef {import('../lib/types.js').SlackSummaryClient} SlackSummaryClient */
/** @typedef {import('../lib/types.js').SlackThreadMessage} SlackThreadMessage */
/** @typedef {import('../lib/types.js').SlackUserInfo} SlackUserInfo */

/**
 * @param {{
 *   messages?: SlackThreadMessage[],
 *   pages?: Array<{ messages: SlackThreadMessage[], has_more?: boolean, next_cursor?: string }>,
 *   users?: Record<string, SlackUserInfo>,
 *   usersInfoThrows?: boolean,
 *   repliesThrows?: boolean,
 *   omitUsersClient?: boolean,
 * }} [options]
 */
function makeFakeSlackClient({
  messages = [],
  pages,
  users = {},
  usersInfoThrows = false,
  repliesThrows = false,
  omitUsersClient = false,
} = {}) {
  /** @type {{ replies: Array<{ channel: string, ts: string, limit?: number, cursor?: string }>, usersInfo: Array<{ user: string }> }} */
  const calls = { replies: [], usersInfo: [] };
  let pageIndex = 0;

  const client = {
    calls,
    conversations: {
      /** @param {{ channel: string, ts: string, limit?: number, cursor?: string }} args */
      async replies(args) {
        calls.replies.push(args);
        if (repliesThrows) throw new Error('channel_not_found');
        if (pages) {
          const page = pages[pageIndex] || { messages: [], has_more: false };
          pageIndex += 1;
          return {
            messages: page.messages,
            has_more: Boolean(page.has_more),
            ...(page.next_cursor ? { response_metadata: { next_cursor: page.next_cursor } } : {}),
          };
        }
        return { messages, has_more: false };
      },
    },
    ...(omitUsersClient
      ? {}
      : {
          users: {
            /** @param {{ user: string }} args */
            async info(args) {
              calls.usersInfo.push(args);
              if (usersInfoThrows) throw new Error('user_not_found');
              const u = users[args.user];
              if (!u) throw new Error('user_not_found');
              return { user: u };
            },
          },
        }),
  };

  return /** @type {SlackSummaryClient & { calls: typeof calls }} */ (
    /** @type {unknown} */ (client)
  );
}

/** @type {Record<string, SlackUserInfo>} */
const USERS = {
  U1: { profile: { display_name: 'Alice' }, real_name: 'Alice Picard' },
  U2: { profile: { display_name: '' }, real_name: 'Bob Riker' },
  U3: { profile: { display_name: 'Charlie' }, real_name: 'Charlie La Forge' },
};

// --- shouldUseThreadContext -------------------------------------------------

test('shouldUseThreadContext enables shared context only for multi-user threads', () => {
  // Multi-user threads (public channel, private group, MPIM, or omitted channel_type) -> true
  assert.strictEqual(
    shouldUseThreadContext({ channel: 'C1', channel_type: 'channel', ts: '2.0', thread_ts: '1.0' }),
    true
  );
  assert.strictEqual(
    shouldUseThreadContext({ channel: 'G1', channel_type: 'group', ts: '2.0', thread_ts: '1.0' }),
    true
  );
  assert.strictEqual(
    shouldUseThreadContext({ channel: 'G2', channel_type: 'mpim', ts: '2.0', thread_ts: '1.0' }),
    true
  );
  assert.strictEqual(shouldUseThreadContext({ channel: 'C1', ts: '2.0', thread_ts: '1.0' }), true);

  // 1:1 DMs (top-level and threaded), top-level channel mentions, missing channel, self-root -> false
  assert.strictEqual(
    shouldUseThreadContext({ channel: 'D1', channel_type: 'im', ts: '2.0' }),
    false
  );
  assert.strictEqual(
    shouldUseThreadContext({ channel: 'D1', channel_type: 'im', ts: '2.0', thread_ts: '1.0' }),
    false
  );
  assert.strictEqual(
    shouldUseThreadContext({ channel: 'C1', channel_type: 'channel', ts: '1.0' }),
    false
  );
  assert.strictEqual(
    shouldUseThreadContext({ channel_type: 'channel', ts: '2.0', thread_ts: '1.0' }),
    false
  );
  assert.strictEqual(
    shouldUseThreadContext({ channel: 'C1', channel_type: 'channel', ts: '1.0', thread_ts: '1.0' }),
    false
  );
});

// --- fetchThreadContext & helpers -------------------------------------------

test('fetchThreadContext builds name-resolved multi-user transcript and excludes trigger + later messages', async () => {
  /** @type {SlackThreadMessage[]} */
  const messages = [
    { ts: '100.0', user: 'U1', text: 'Let us brainstorm caching service names.' },
    { ts: '100.1', user: 'U2', text: 'I agree with <@U1|Alice>, maybe Star Trek themed?' },
    { ts: '100.2', user: 'UBOT', text: 'How about Positronic Cache or Holodeck Buffer?' },
    { ts: '100.3', subtype: 'channel_join', user: 'U3', text: 'joined' },
    { ts: '100.4', subtype: 'file_share', user: 'U3', text: 'Uploaded architecture sketch' },
    { ts: '100.5', subtype: 'bot_message', bot_profile: { name: 'BuildBot' }, text: 'CI green' },
    { ts: '100.6', subtype: 'bot_message', username: 'AlertBot', text: 'Latency nominal' },
    { ts: '100.7', user: 'U1', text: '<@UBOT> refine Holodeck Buffer with <@U2>' }, // trigger
    { ts: '100.8', user: 'U2', text: '<@UBOT> simultaneous later question' }, // after trigger
  ];
  const client = makeFakeSlackClient({ messages, users: USERS });

  const ctx = await fetchThreadContext({
    client,
    channel: 'C1',
    threadTs: '100.0',
    triggerTs: '100.7',
    triggerUserId: 'U1',
    botUserId: 'UBOT',
    botName: 'Data',
  });

  assert.strictEqual(ctx.truncated, false);
  assert.strictEqual(ctx.messageCount, 6);
  assert.strictEqual(ctx.speakerName, 'Alice');
  assert.match(ctx.transcript, /Alice: Let us brainstorm caching service names\./);
  assert.match(ctx.transcript, /Bob Riker: I agree with @Alice, maybe Star Trek themed\?/);
  assert.match(ctx.transcript, /Data: How about Positronic Cache or Holodeck Buffer\?/);
  assert.match(ctx.transcript, /Charlie: Uploaded architecture sketch/);
  assert.match(ctx.transcript, /BuildBot: CI green/);
  assert.match(ctx.transcript, /AlertBot: Latency nominal/);
  assert.ok(!ctx.transcript.includes('joined'), 'channel_join noise is filtered out');
  assert.ok(!ctx.transcript.includes('refine Holodeck Buffer'), 'triggering message excluded');
  assert.ok(
    !ctx.transcript.includes('simultaneous later question'),
    'messages after trigger excluded'
  );

  // Name lookups cached: U1, U2, U3 resolved once each (bot + bot_profile + username need no API calls).
  assert.strictEqual(client.calls.usersInfo.length, 3);
  const resolved = await ctx.resolveText('<@UBOT> refine Holodeck Buffer with <@U2>');
  assert.strictEqual(resolved, '@Data refine Holodeck Buffer with @Bob Riker');
  assert.strictEqual(client.calls.usersInfo.length, 3);
});

test('fetchThreadContext falls back to raw user IDs when users.info fails or is unavailable', async () => {
  /** @type {SlackThreadMessage[]} */
  const messages = [
    { ts: '1.0', user: 'U1', text: 'Ping <@U2> about Redis' },
    { ts: '2.0', bot_id: 'B_OTHER', text: 'Automated note' },
    { ts: '3.0', user: 'U2', text: '<@UBOT> thoughts?' },
  ];
  const failingClient = makeFakeSlackClient({ messages, usersInfoThrows: true });

  const ctx = await fetchThreadContext({
    client: failingClient,
    channel: 'C1',
    threadTs: '1.0',
    triggerTs: '3.0',
    triggerUserId: 'U2',
    botUserId: 'UBOT',
    botName: 'Data',
  });

  assert.match(ctx.transcript, /U1: Ping @U2 about Redis/);
  assert.match(ctx.transcript, /B_OTHER: Automated note/);
  assert.strictEqual(ctx.speakerName, 'U2');

  // Also verify graceful fallback when client.users is omitted altogether.
  const noUsersClient = makeFakeSlackClient({ messages, omitUsersClient: true });
  const nameFor = makeNameResolver(noUsersClient, { botUserId: 'UBOT' });
  assert.strictEqual(await nameFor(undefined), 'unknown');
  assert.strictEqual(await nameFor('UBOT'), 'Data');
  assert.strictEqual(await nameFor('U1'), 'U1');
});

test('fetchThreadContext enforces message count, character cap, and pagination bounds', async () => {
  // 1. Message count bound keeps most recent eligible messages prior to triggerTs
  const manyMessages = [
    { ts: '1.0', user: 'U1', text: 'oldest-1' },
    { ts: '2.0', user: 'U2', text: 'oldest-2' },
    { ts: '3.0', user: 'U3', text: 'recent-3' },
    { ts: '4.0', user: 'U1', text: 'recent-4' },
    { ts: '5.0', user: 'U2', text: '<@UBOT> trigger' },
  ];
  const msgClient = makeFakeSlackClient({ messages: manyMessages, users: USERS });
  const boundedByCount = await fetchThreadContext({
    client: msgClient,
    channel: 'C1',
    threadTs: '1.0',
    triggerTs: '5.0',
    triggerUserId: 'U2',
    botUserId: 'UBOT',
    botName: 'Data',
    maxMessages: 2,
  });

  assert.strictEqual(boundedByCount.truncated, true);
  assert.strictEqual(boundedByCount.messageCount, 2);
  assert.ok(!boundedByCount.transcript.includes('oldest-1'));
  assert.ok(!boundedByCount.transcript.includes('oldest-2'));
  assert.match(boundedByCount.transcript, /Charlie: recent-3/);
  assert.match(boundedByCount.transcript, /Alice: recent-4/);

  // 2. Character cap bound trims from the end on newline boundaries and never exceeds maxChars
  const longMessages = [
    { ts: '1.0', user: 'U1', text: `dropped-early ${'a'.repeat(120)}` },
    { ts: '2.0', user: 'U2', text: 'kept-recent-line' },
    { ts: '3.0', user: 'U1', text: '<@UBOT> now what?' },
  ];
  const charClient = makeFakeSlackClient({ messages: longMessages, users: USERS });
  const boundedByChars = await fetchThreadContext({
    client: charClient,
    channel: 'C1',
    threadTs: '1.0',
    triggerTs: '3.0',
    triggerUserId: 'U1',
    botUserId: 'UBOT',
    botName: 'Data',
    maxChars: 60,
  });

  assert.strictEqual(boundedByChars.truncated, true);
  assert.ok(boundedByChars.transcript.length <= 60);
  assert.ok(!boundedByChars.transcript.includes('dropped-early'));
  assert.strictEqual(boundedByChars.transcript, 'Bob Riker: kept-recent-line');

  // 3. Pagination bound stops at maxPages and marks truncated
  const pagedClient = makeFakeSlackClient({
    pages: [
      { messages: [{ ts: '1.0', user: 'U1', text: 'page 1' }], has_more: true, next_cursor: 'c2' },
      { messages: [{ ts: '2.0', user: 'U2', text: 'page 2' }], has_more: true, next_cursor: 'c3' },
      { messages: [{ ts: '3.0', user: 'U3', text: 'page 3' }], has_more: false },
    ],
    users: USERS,
  });
  const paged = await fetchThreadMessages(pagedClient, 'C1', '1.0', { maxPages: 2 });
  assert.strictEqual(pagedClient.calls.replies.length, 2);
  assert.strictEqual(paged.truncated, true);
  assert.strictEqual(paged.messages.length, 2);
});

test('trimTranscript handles exact-length, newline-aligned, and single-long-line inputs', () => {
  assert.deepStrictEqual(trimTranscript('abc', 10), { text: 'abc', truncated: false });
  assert.deepStrictEqual(trimTranscript('line1\nline2', 5), { text: 'line2', truncated: true });
  assert.deepStrictEqual(trimTranscript('x'.repeat(20), 8), {
    text: 'x'.repeat(8),
    truncated: true,
  });
});

test('fetchThreadContext returns empty transcript when thread has no prior messages and propagates errors', async () => {
  const emptyClient = makeFakeSlackClient({
    messages: [{ ts: '1.0', user: 'U1', text: '<@UBOT> hello' }],
    users: USERS,
  });
  const empty = await fetchThreadContext({
    client: emptyClient,
    channel: 'C1',
    threadTs: '1.0',
    triggerTs: '1.0',
    triggerUserId: 'U1',
    botUserId: 'UBOT',
    botName: 'Data',
  });
  assert.strictEqual(empty.transcript, '');
  assert.strictEqual(empty.messageCount, 0);
  assert.strictEqual(empty.truncated, false);

  const errClient = makeFakeSlackClient({ repliesThrows: true });
  await assert.rejects(
    fetchThreadContext({ client: errClient, channel: 'C1', threadTs: '1.0' }),
    /channel_not_found/
  );
});

test('buildThreadContextPrompt formats context, truncation note, and image-only turns', () => {
  const plain = buildThreadContextPrompt({
    transcript: 'Alice: hi\nBob: hello',
    speakerName: 'Charlie',
    currentMessage: '@Data thoughts?',
  });
  assert.match(plain, /--- THREAD CONTEXT ---/);
  assert.match(plain, /Alice: hi/);
  assert.match(plain, /Charlie: @Data thoughts\?/);
  assert.ok(!plain.includes('older messages were omitted'));

  const truncatedWithImage = buildThreadContextPrompt({
    transcript: 'Alice: see diagram',
    truncated: true,
    currentMessage: '   ',
    hasImages: true,
  });
  assert.match(truncatedWithImage, /older messages were omitted/);
  assert.match(truncatedWithImage, /a crew member: \(attached an image\)/);
});

test('buildTranscriptLines supports non-numeric triggerTs matching cleanly', async () => {
  const client = makeFakeSlackClient({ users: USERS });
  const nameFor = makeNameResolver(client, { botUserId: 'UBOT', botName: 'Data' });
  const lines = await buildTranscriptLines(
    [
      { ts: 'msg-a', user: 'U1', text: 'first' },
      { ts: 'msg-b', user: 'U2', text: 'trigger' },
    ],
    { triggerTs: 'msg-b', excludeAfterTrigger: true, nameFor }
  );
  assert.deepStrictEqual(lines, ['Alice: first']);
});

test('resolveThreadTurn composes special prompts with thread context and degrades gracefully on Slack failure', async () => {
  const client = makeFakeSlackClient({
    messages: [
      { ts: '10.0', user: 'U1', text: 'We plan to deploy Friday.' },
      { ts: '10.1', user: 'U2', text: '<@UBOT> odds <@U1> ships on time?' },
    ],
    users: USERS,
  });

  const turn = await resolveThreadTurn({
    message: {
      channel: 'C1',
      channel_type: 'channel',
      ts: '10.1',
      thread_ts: '10.0',
      user: 'U2',
      text: '<@UBOT> odds <@U1> ships on time?',
    },
    images: [],
    client,
    context: { botUserId: 'UBOT' },
    botName: 'Data',
    buildSpecialPrompt: (text) => ({ promptText: `ODDS:${text.trim()}`, bypassHistory: false }),
  });

  assert.strictEqual(turn.bypassHistory, true);
  assert.match(turn.promptText || '', /Alice: We plan to deploy Friday\./);
  assert.match(turn.promptText || '', /Bob Riker: ODDS:odds @Alice ships on time\?/);

  // When conversations.replies fails, gracefully falls back without throwing.
  const brokenClient = makeFakeSlackClient({ repliesThrows: true });
  const fallback = await resolveThreadTurn({
    message: {
      channel: 'C1',
      channel_type: 'channel',
      ts: '10.1',
      thread_ts: '10.0',
      user: 'U2',
      text: '<@UBOT> hi',
    },
    images: [],
    client: brokenClient,
    context: { botUserId: 'UBOT' },
    botName: 'Data',
  });
  assert.deepStrictEqual(fallback, { bypassHistory: false });

  // Attached text files are included both inside a multi-user thread and in non-thread turns.
  const textFiles = [
    { name: 'crash.log', mimeType: 'text/plain', content: 'NullPointerException' },
  ];
  const threadedWithFile = await resolveThreadTurn({
    message: {
      channel: 'C1',
      channel_type: 'channel',
      ts: '10.1',
      thread_ts: '10.0',
      user: 'U2',
      text: '<@UBOT> check this',
    },
    images: [],
    textFiles,
    client,
    context: { botUserId: 'UBOT' },
    botName: 'Data',
  });
  assert.strictEqual(threadedWithFile.bypassHistory, true);
  assert.match(threadedWithFile.promptText || '', /--- Attached file: crash\.log ---/);
  assert.match(threadedWithFile.promptText || '', /NullPointerException/);

  const flatWithFile = await resolveThreadTurn({
    message: { channel: 'D1', channel_type: 'im', ts: '10.1', user: 'U2', text: 'check this' },
    images: [],
    textFiles,
  });
  assert.strictEqual(flatWithFile.bypassHistory, false);
  assert.match(flatWithFile.promptText || '', /^check this\n\n--- Attached file: crash\.log ---/);
});

// --- End-to-end handler integration (multi-user brainstorming) --------------

test('channel thread @Data mentions share multi-user thread context without polluting convoStore', async () => {
  /** @type {{ message?: (args: MessageHandlerArgs) => Promise<void>, mention?: (args: MessageHandlerArgs) => Promise<void> }} */
  const handlers = {};
  const fakeApp = {
    client: {
      reactions: {
        async add() {},
        async remove() {},
      },
    },
    /** @param {unknown[]} args */
    message(...args) {
      if (args.length === 1 && typeof args[0] === 'function') {
        handlers.message = /** @type {(args: MessageHandlerArgs) => Promise<void>} */ (args[0]);
      } else if (args.length >= 2 && typeof args[1] === 'function') {
        handlers.mention = /** @type {(args: MessageHandlerArgs) => Promise<void>} */ (args[1]);
      }
    },
    command() {},
    event() {},
    action() {},
    async start() {},
    async stop() {},
  };

  /** @type {ChatMessage[][]} */
  const seenMessages = [];
  const fakeChat = {
    /** @param {{ messages: ChatMessage[] }} params */
    async chat({ messages }) {
      seenMessages.push(messages);
      return { text: `Reply #${seenMessages.length}` };
    },
  };

  /** @type {Map<string, ChatMessage[]>} */
  const storeData = new Map([
    ['convo:U1', [{ role: 'user', content: 'private DM secret' }]],
    ['convo:U1:channel:C1', [{ role: 'user', content: 'unrelated top-level channel chat' }]],
  ]);
  const convoStore = {
    /** @param {string} k */
    async get(k) {
      return storeData.get(k);
    },
    /**
     * @param {string} k
     * @param {ChatMessage[]} v
     */
    async set(k, v) {
      storeData.set(k, v);
      return true;
    },
    /** @param {string} k */
    async delete(k) {
      return storeData.delete(k);
    },
  };

  registerHandlers({
    app: fakeApp,
    chat: fakeChat,
    convoStore,
    geminiClient: null,
    geminiImageModel: 'gemini-3.1-flash-image',
    botName: 'Data',
    botToken: 'xoxb-test',
    streamReplies: false,
  });

  assert.ok(handlers.mention);
  assert.ok(handlers.message);

  // Simulated Slack thread growing as Alice, Bob, and Data brainstorm together.
  /** @type {SlackThreadMessage[]} */
  const liveThread = [
    { ts: '100.0', user: 'U1', text: 'Let us brainstorm a new caching layer.' },
    { ts: '100.1', user: 'U2', text: 'What about Redis with 24h TTL?' },
  ];
  const slackClient = makeFakeSlackClient({ messages: liveThread, users: USERS });

  /** @type {SayPayload[]} */
  const aliceReplies = [];
  liveThread.push({ ts: '100.2', user: 'U1', text: '<@UBOT> compare Redis vs Memcached' });
  await handlers.mention({
    message: {
      channel: 'C1',
      channel_type: 'channel',
      ts: '100.2',
      thread_ts: '100.0',
      user: 'U1',
      text: '<@UBOT> compare Redis vs Memcached',
    },
    say: async (p) => aliceReplies.push(p),
    client: slackClient,
    context: { botUserId: 'UBOT', userId: 'U1', teamId: 'T1' },
  });

  assert.deepStrictEqual(aliceReplies, [{ text: 'Reply #1', thread_ts: '100.0' }]);
  assert.strictEqual(seenMessages[0].length, 1);
  assert.match(seenMessages[0][0].content, /Alice: Let us brainstorm a new caching layer\./);
  assert.match(seenMessages[0][0].content, /Bob Riker: What about Redis with 24h TTL\?/);
  assert.ok(!seenMessages[0][0].content.includes('private DM secret'));
  assert.ok(!seenMessages[0][0].content.includes('unrelated top-level channel chat'));

  // Data's reply lands in the Slack thread; now Bob follows up in the same thread!
  liveThread.push({ ts: '100.3', user: 'UBOT', text: 'Reply #1' });
  liveThread.push({
    ts: '100.4',
    user: 'U2',
    text: '<@UBOT> building on that, what about cluster mode?',
  });

  /** @type {SayPayload[]} */
  const bobReplies = [];
  await handlers.mention({
    message: {
      channel: 'C1',
      channel_type: 'channel',
      ts: '100.4',
      thread_ts: '100.0',
      user: 'U2',
      text: '<@UBOT> building on that, what about cluster mode?',
    },
    say: async (p) => bobReplies.push(p),
    client: slackClient,
    context: { botUserId: 'UBOT', userId: 'U2', teamId: 'T1' },
  });

  assert.deepStrictEqual(bobReplies, [{ text: 'Reply #2', thread_ts: '100.0' }]);
  assert.match(seenMessages[1][0].content, /Alice: @Data compare Redis vs Memcached/);
  assert.match(seenMessages[1][0].content, /Data: Reply #1/);
  assert.match(
    seenMessages[1][0].content,
    /Bob Riker: @Data building on that, what about cluster mode\?/
  );

  // Neither Alice's nor Bob's personal convoStore was polluted.
  assert.deepStrictEqual(storeData.get('convo:U1'), [
    { role: 'user', content: 'private DM secret' },
  ]);
  assert.deepStrictEqual(storeData.get('convo:U1:channel:C1'), [
    { role: 'user', content: 'unrelated top-level channel chat' },
  ]);
  assert.strictEqual(storeData.get('convo:U2'), undefined);
  assert.strictEqual(storeData.get('convo:U2:channel:C1'), undefined);

  // Top-level mention (no thread_ts) and 1:1 DM (even inside a DM thread) preserve existing behavior
  // and do NOT invoke conversations.replies.
  const repliesBefore = slackClient.calls.replies.length;
  await handlers.mention({
    message: {
      channel: 'C1',
      channel_type: 'channel',
      ts: '200.0',
      user: 'U2',
      text: '<@UBOT> top-level question',
    },
    say: async () => {},
    client: slackClient,
    context: { botUserId: 'UBOT', userId: 'U2', teamId: 'T1' },
  });
  await handlers.message({
    message: {
      channel: 'D1',
      channel_type: 'im',
      ts: '300.1',
      thread_ts: '300.0',
      user: 'U1',
      text: 'hello in DM thread',
    },
    say: async () => {},
    client: slackClient,
    context: { botUserId: 'UBOT', userId: 'U1', teamId: 'T1' },
  });
  assert.strictEqual(slackClient.calls.replies.length, repliesBefore);
  assert.strictEqual(storeData.get('convo:U2:channel:C1')?.length, 2);
  assert.strictEqual(storeData.get('convo:U1')?.length, 3);

  // MPIM thread reply also loads multi-user thread context without polluting convoStore.
  /** @type {SayPayload[]} */
  const mpimReplies = [];
  await handlers.message({
    message: {
      channel: 'G9',
      channel_type: 'mpim',
      ts: '100.5',
      thread_ts: '100.0',
      user: 'U3',
      text: 'what do you think?',
    },
    say: async (p) => mpimReplies.push(p),
    client: slackClient,
    context: { botUserId: 'UBOT', userId: 'U3', teamId: 'T1' },
  });
  assert.strictEqual(slackClient.calls.replies.length, repliesBefore + 1);
  assert.deepStrictEqual(mpimReplies, [{ text: 'Reply #5', thread_ts: '100.0' }]);
  assert.match(seenMessages[4][0].content, /Alice: Let us brainstorm a new caching layer\./);
  assert.strictEqual(storeData.get('convo:U3'), undefined);
});
