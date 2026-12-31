import test from 'node:test';
import assert from 'node:assert';

import { handleMessage, clearHistory, getHistoryTurnCount } from '../lib/chat.js';

/** @typedef {import('../lib/types.js').ChatMessage} ChatMessage */
/** @typedef {import('../lib/types.js').DeltaHandler} DeltaHandler */

// Minimal in-memory convoStore that quacks like Keyv (async get/set/delete).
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
 * @param {{ reply?: string, shouldThrow?: Error | null }} [options]
 */
function makeFakeChat({ reply = 'pong', shouldThrow = null } = {}) {
  /** @type {Array<{ messages: ChatMessage[] }>} */
  const calls = [];
  return {
    calls,
    /** @param {{ messages: ChatMessage[] }} params */
    async chat({ messages }) {
      calls.push({ messages });
      if (shouldThrow) throw shouldThrow;
      return { text: reply };
    },
  };
}

test('handleMessage returns an apology for empty text without calling chat', async () => {
  const chat = makeFakeChat();
  const result = await handleMessage(
    { text: '', user: 'U1' },
    { chat, convoStore: makeFakeConvoStore() }
  );
  assert.match(result.text, /cannot process an empty message/);
  assert.strictEqual(chat.calls.length, 0);
});

test('handleMessage persists per-user history across calls', async () => {
  const chat = makeFakeChat({ reply: 'hi back' });
  const convoStore = makeFakeConvoStore();

  const first = await handleMessage({ text: 'hi', user: 'U1' }, { chat, convoStore });
  assert.strictEqual(first.text, 'hi back');
  assert.deepStrictEqual(chat.calls[0].messages, [{ role: 'user', content: 'hi' }]);

  const second = await handleMessage({ text: 'still there?', user: 'U1' }, { chat, convoStore });
  assert.strictEqual(second.text, 'hi back');
  assert.deepStrictEqual(chat.calls[1].messages, [
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: 'hi back' },
    { role: 'user', content: 'still there?' },
  ]);

  const stored = await convoStore.get('convo:U1');
  assert.ok(stored);
  assert.strictEqual(stored.length, 4);
  assert.strictEqual(stored[3].content, 'hi back');
});

test('handleMessage keeps per-user history isolated', async () => {
  const chat = makeFakeChat({ reply: 'reply' });
  const convoStore = makeFakeConvoStore();

  await handleMessage({ text: 'hi from U1', user: 'U1' }, { chat, convoStore });
  await handleMessage({ text: 'hi from U2', user: 'U2' }, { chat, convoStore });

  assert.deepStrictEqual(chat.calls[1].messages, [{ role: 'user', content: 'hi from U2' }]);
});

test('handleMessage trims history to the configured limit', async () => {
  const chat = makeFakeChat({ reply: 'r' });
  const convoStore = makeFakeConvoStore();

  for (let i = 0; i < 5; i++) {
    await handleMessage({ text: `msg ${i}`, user: 'U1' }, { chat, convoStore, historyLimit: 4 });
  }

  const stored = await convoStore.get('convo:U1');
  assert.ok(stored);
  assert.strictEqual(stored.length, 4);
  assert.strictEqual(stored[0].content, 'msg 3');
  assert.strictEqual(stored[2].content, 'msg 4');
});

test('handleMessage rehydrates history from convoStore on cold start', async () => {
  const convoStore = makeFakeConvoStore({
    'convo:U1': [
      { role: 'user', content: 'remember this' },
      { role: 'assistant', content: 'noted' },
    ],
  });
  const chat = makeFakeChat({ reply: 'ack' });

  await handleMessage({ text: 'do you remember?', user: 'U1' }, { chat, convoStore });
  assert.deepStrictEqual(chat.calls[0].messages, [
    { role: 'user', content: 'remember this' },
    { role: 'assistant', content: 'noted' },
    { role: 'user', content: 'do you remember?' },
  ]);
});

test('handleMessage returns a friendly rephrase message on content/policy errors', async () => {
  const err = new Error('blocked by safety filter');
  const chat = makeFakeChat({ shouldThrow: err });
  const result = await handleMessage(
    { text: 'hi', user: 'U1' },
    { chat, convoStore: makeFakeConvoStore() }
  );
  assert.match(result.text, /rephrase your request/);
});

test('handleMessage falls back to the generic apology on other errors', async () => {
  const chat = makeFakeChat({ shouldThrow: new Error('boom') });
  const result = await handleMessage(
    { text: 'hi', user: 'U1' },
    { chat, convoStore: makeFakeConvoStore() }
  );
  assert.match(result.text, /neural pathways/);
});

test('handleMessage does not persist history when the backend errors', async () => {
  const convoStore = makeFakeConvoStore({
    'convo:U1': [{ role: 'user', content: 'prior' }],
  });
  const chat = makeFakeChat({ shouldThrow: new Error('boom') });
  await handleMessage({ text: 'hi', user: 'U1' }, { chat, convoStore });

  const stored = await convoStore.get('convo:U1');
  assert.deepStrictEqual(stored, [{ role: 'user', content: 'prior' }]);
});

test('handleMessage serializes concurrent turns from the same user (no lost writes)', async () => {
  const convoStore = makeFakeConvoStore();
  // A chat that yields across microtasks so a naive read-modify-write would
  // interleave: both calls would read empty history and the second set() would
  // clobber the first turn, leaving only 2 entries instead of 4.
  const chat = {
    /** @type {string[][]} */
    calls: [],
    /** @param {{ messages: ChatMessage[] }} params */
    async chat({ messages }) {
      this.calls.push(messages.map((m) => m.content));
      await Promise.resolve();
      await Promise.resolve();
      return { text: 'ok' };
    },
  };

  // Fired together; Promise.all evaluates the array left-to-right, so 'first'
  // acquires the lock before 'second'.
  await Promise.all([
    handleMessage({ text: 'first', user: 'U1' }, { chat, convoStore }),
    handleMessage({ text: 'second', user: 'U1' }, { chat, convoStore }),
  ]);

  const stored = await convoStore.get('convo:U1');
  assert.ok(stored);
  assert.strictEqual(stored.length, 4);
  assert.deepStrictEqual(
    stored.map((m) => m.content),
    ['first', 'ok', 'second', 'ok']
  );
  // The second turn saw the first turn's history when it ran.
  assert.deepStrictEqual(chat.calls[1], ['first', 'ok', 'second']);
});

test('looksLikeContentError classifies policy errors but not infra errors', async () => {
  // Policy/safety failures → ask the user to rephrase.
  for (const m of ['blocked by safety filters', 'content policy violation', 'PROHIBITED content']) {
    const chat = makeFakeChat({ shouldThrow: new Error(m) });
    const result = await handleMessage(
      { text: 'hi', user: 'U1' },
      { chat, convoStore: makeFakeConvoStore() }
    );
    assert.match(result.text, /rephrase your request/, `expected rephrase for: ${m}`);
  }
  // Plain infrastructure errors → generic apology, NOT a rephrase nudge.
  for (const m of ['unexpected content-type: text/html', 'content-length mismatch', 'ECONNRESET']) {
    const chat = makeFakeChat({ shouldThrow: new Error(m) });
    const result = await handleMessage(
      { text: 'hi', user: 'U1' },
      { chat, convoStore: makeFakeConvoStore() }
    );
    assert.match(result.text, /neural pathways/, `expected generic apology for: ${m}`);
  }
});

test('handleMessage does not persist or post an empty reply', async () => {
  const convoStore = makeFakeConvoStore({
    'convo:U1': [{ role: 'user', content: 'prior' }],
  });
  // Backend returns whitespace-only text (e.g. output was only stripped tokens).
  const chat = makeFakeChat({ reply: '   ' });

  const result = await handleMessage({ text: 'hi', user: 'U1' }, { chat, convoStore });

  // User gets a real, non-empty apology (never say('')), and history is untouched.
  assert.match(result.text, /unable to formulate a response/);
  assert.notStrictEqual(result.text.trim(), '');
  const stored = await convoStore.get('convo:U1');
  assert.deepStrictEqual(stored, [{ role: 'user', content: 'prior' }]);
});

// --- Streaming --------------------------------------------------------------

// Fake adapter with both chat() and chatStream(); chatStream pushes the reply
// through onDelta in two chunks (or throws mid-stream when told to).
function makeFakeStreamingChat({ reply = 'streamed pong', failMidStream = false } = {}) {
  /** @type {Array<{ via: 'chat' | 'chatStream', messages: ChatMessage[] }>} */
  const calls = [];
  return {
    calls,
    /** @param {{ messages: ChatMessage[] }} params */
    async chat({ messages }) {
      calls.push({ via: 'chat', messages });
      return { text: reply };
    },
    /** @param {{ messages: ChatMessage[], onDelta: DeltaHandler }} params */
    async chatStream({ messages, onDelta }) {
      calls.push({ via: 'chatStream', messages });
      const mid = Math.ceil(reply.length / 2);
      await onDelta(reply.slice(0, mid));
      if (failMidStream) throw new Error('stream died');
      await onDelta(reply.slice(mid));
      return { text: reply };
    },
  };
}

test('handleMessage streams via chatStream when onDelta is provided, and persists history', async () => {
  const chat = makeFakeStreamingChat({ reply: 'streamed pong' });
  const convoStore = makeFakeConvoStore();
  /** @type {string[]} */
  const deltas = [];

  const result = await handleMessage(
    { text: 'hi', user: 'U1' },
    { chat, convoStore, onDelta: async (d) => deltas.push(d) }
  );

  assert.strictEqual(result.text, 'streamed pong');
  assert.strictEqual(result.streamed, true);
  assert.strictEqual(deltas.join(''), 'streamed pong');
  assert.strictEqual(chat.calls[0].via, 'chatStream');
  const stored = await convoStore.get('convo:U1');
  assert.deepStrictEqual(stored, [
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: 'streamed pong' },
  ]);
});

test('handleMessage uses plain chat() when no onDelta is given', async () => {
  const chat = makeFakeStreamingChat();
  const result = await handleMessage(
    { text: 'hi', user: 'U1' },
    { chat, convoStore: makeFakeConvoStore() }
  );
  assert.strictEqual(chat.calls[0].via, 'chat');
  assert.strictEqual(result.streamed, false);
});

test('handleMessage uses plain chat() when the adapter has no chatStream', async () => {
  const chat = makeFakeChat({ reply: 'pong' });
  const result = await handleMessage(
    { text: 'hi', user: 'U1' },
    { chat, convoStore: makeFakeConvoStore(), onDelta: async () => {} }
  );
  assert.strictEqual(result.text, 'pong');
  assert.strictEqual(result.streamed, false);
});

test('handleMessage reports streamed:false on a mid-stream error and does not persist', async () => {
  const convoStore = makeFakeConvoStore({ 'convo:U1': [{ role: 'user', content: 'prior' }] });
  const chat = makeFakeStreamingChat({ failMidStream: true });
  /** @type {string[]} */
  const deltas = [];

  const result = await handleMessage(
    { text: 'hi', user: 'U1' },
    { chat, convoStore, onDelta: async (d) => deltas.push(d) }
  );

  // Partial content flowed, but the returned apology was NOT streamed.
  assert.strictEqual(deltas.length, 1);
  assert.strictEqual(result.streamed, false);
  assert.match(result.text, /neural pathways/);
  assert.deepStrictEqual(await convoStore.get('convo:U1'), [{ role: 'user', content: 'prior' }]);
});

// --- clearHistory ---------------------------------------------------------

test('clearHistory removes the stored history for a user', async () => {
  const convoStore = makeFakeConvoStore({
    'convo:U1': [{ role: 'user', content: 'remember this' }],
    'convo:U2': [{ role: 'user', content: 'keep me' }],
  });

  const ok = await clearHistory('U1', { convoStore });
  assert.strictEqual(ok, true);
  assert.strictEqual(await convoStore.get('convo:U1'), undefined);
  // Other users are untouched.
  assert.deepStrictEqual(await convoStore.get('convo:U2'), [{ role: 'user', content: 'keep me' }]);
});

test('clearHistory is a no-op-safe when there is nothing stored', async () => {
  const convoStore = makeFakeConvoStore();
  const ok = await clearHistory('U1', { convoStore });
  assert.strictEqual(ok, true);
  assert.strictEqual(await convoStore.get('convo:U1'), undefined);
});

test('clearHistory returns false for a missing user id', async () => {
  const convoStore = makeFakeConvoStore();
  const ok = await clearHistory(undefined, { convoStore });
  assert.strictEqual(ok, false);
});

test('handleMessage sends promptText to chat while persisting original user text', async () => {
  const chat = makeFakeChat({ reply: '73.4182%. Based on sensor readings...' });
  const convoStore = makeFakeConvoStore();

  const result = await handleMessage(
    { text: 'what are the odds we ship today?', user: 'U1' },
    {
      chat,
      convoStore,
      promptText: 'what are the odds we ship today?\n\nOpen with a 4-decimal percentage.',
    }
  );

  assert.strictEqual(result.text, '73.4182%. Based on sensor readings...');
  assert.match(chat.calls[0].messages[0].content, /Open with a 4-decimal percentage/);
  const stored = await convoStore.get('convo:U1');
  assert.deepStrictEqual(stored, [
    { role: 'user', content: 'what are the odds we ship today?' },
    { role: 'assistant', content: '73.4182%. Based on sensor readings...' },
  ]);
});

test('handleMessage with bypassHistory skips reading and writing convoStore', async () => {
  const convoStore = makeFakeConvoStore({
    'convo:U1': [
      { role: 'user', content: 'prior context' },
      { role: 'assistant', content: 'prior reply' },
    ],
  });
  let getCalls = 0;
  let setCalls = 0;
  const origGet = convoStore.get.bind(convoStore);
  const origSet = convoStore.set.bind(convoStore);
  convoStore.get = async (k) => {
    getCalls += 1;
    return origGet(k);
  };
  convoStore.set = async (k, v) => {
    setCalls += 1;
    return origSet(k, v);
  };

  const chat = makeFakeChat({ reply: 'Ode to Spot\nFelis catus...' });
  const result = await handleMessage(
    { text: 'ode to Spot', user: 'U1' },
    { chat, convoStore, promptText: 'Compose an Ode to Spot poem.', bypassHistory: true }
  );

  assert.strictEqual(result.text, 'Ode to Spot\nFelis catus...');
  assert.strictEqual(getCalls, 0);
  assert.strictEqual(setCalls, 0);
  assert.deepStrictEqual(chat.calls[0].messages, [
    { role: 'user', content: 'Compose an Ode to Spot poem.' },
  ]);
});

test('getHistoryTurnCount returns stored DM and channel turn pairs for a user', async () => {
  const convoStore = makeFakeConvoStore({
    'convo:U1': [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
      { role: 'user', content: 'how are you?' },
      { role: 'assistant', content: 'functioning within normal parameters' },
    ],
    'convo:U1:channel:C1': [
      { role: 'user', content: 'channel hi' },
      { role: 'assistant', content: 'channel hello' },
    ],
  });
  assert.strictEqual(await getHistoryTurnCount('U1', { convoStore }), 2);
  assert.strictEqual(
    await getHistoryTurnCount('U1', { convoStore, channelId: 'C1', channelType: 'channel' }),
    1
  );
  assert.strictEqual(await getHistoryTurnCount('U2', { convoStore }), 0);
  assert.strictEqual(await getHistoryTurnCount(undefined, { convoStore }), 0);
});

test('a user can chat, forget, then start fresh', async () => {
  const chat = makeFakeChat({ reply: 'ack' });
  const convoStore = makeFakeConvoStore();

  await handleMessage({ text: 'my name is Geordi', user: 'U1' }, { chat, convoStore });
  await clearHistory('U1', { convoStore });

  // Next turn sees no prior context.
  await handleMessage({ text: 'do you remember my name?', user: 'U1' }, { chat, convoStore });
  assert.deepStrictEqual(chat.calls[chat.calls.length - 1].messages, [
    { role: 'user', content: 'do you remember my name?' },
  ]);
});

// --- Vision ---------------------------------------------------------------

test('handleMessage attaches images to the user turn and strips them on persist', async () => {
  const chat = makeFakeChat({ reply: 'I see a cat.' });
  const convoStore = makeFakeConvoStore();
  const images = [{ mimeType: 'image/png', data: 'YWJj' }];

  const reply = await handleMessage(
    { text: 'what is this?', user: 'U1', images },
    { chat, convoStore }
  );

  assert.strictEqual(reply.text, 'I see a cat.');
  assert.deepStrictEqual(chat.calls[0].messages[0].images, images);
  const stored = await convoStore.get('convo:U1');
  assert.deepStrictEqual(stored, [
    { role: 'user', content: 'what is this?' },
    { role: 'assistant', content: 'I see a cat.' },
  ]);
});

test('handleMessage accepts images with empty text', async () => {
  const chat = makeFakeChat({ reply: 'A cat.' });
  const convoStore = makeFakeConvoStore();
  const images = [{ mimeType: 'image/png', data: 'YWJj' }];
  const reply = await handleMessage({ text: '', user: 'U1', images }, { chat, convoStore });
  assert.strictEqual(reply.text, 'A cat.');
});

test('handleMessage accepts file-only promptText with empty text and persists only filename metadata', async () => {
  const chat = makeFakeChat({ reply: 'Looks valid.' });
  const convoStore = makeFakeConvoStore();
  const textFiles = [
    { name: 'config.yaml', mimeType: 'application/x-yaml', content: 'port: 3000' },
  ];

  const reply = await handleMessage(
    { text: '', user: 'U1', textFiles },
    {
      chat,
      convoStore,
      promptText: '--- Attached file: config.yaml ---\n```\nport: 3000\n```',
    }
  );

  assert.strictEqual(reply.text, 'Looks valid.');
  assert.match(chat.calls[0].messages[0].content, /port: 3000/);
  const stored = await convoStore.get('convo:U1');
  assert.deepStrictEqual(stored, [
    { role: 'user', content: '[Attached file: config.yaml]' },
    { role: 'assistant', content: 'Looks valid.' },
  ]);
});

test('handleMessage still rejects truly empty (no text, no images) input', async () => {
  const chat = makeFakeChat();
  const reply = await handleMessage(
    { text: '', user: 'U1' },
    { chat, convoStore: makeFakeConvoStore() }
  );
  assert.match(reply.text, /cannot process an empty message/);
  assert.strictEqual(chat.calls.length, 0);
});

test('handleMessage isolates public/private channel history from DM history', async () => {
  const chat = makeFakeChat({ reply: 'noted' });
  const convoStore = makeFakeConvoStore();

  await handleMessage(
    { text: 'private DM secret', user: 'U1', channel: 'D1', channel_type: 'im' },
    { chat, convoStore }
  );
  await handleMessage(
    { text: 'public channel question', user: 'U1', channel: 'C1', channel_type: 'channel' },
    { chat, convoStore }
  );

  // Channel call must not see DM history.
  assert.deepStrictEqual(chat.calls[1].messages, [
    { role: 'user', content: 'public channel question' },
  ]);
  assert.ok(await convoStore.get('convo:U1'));
  assert.ok(await convoStore.get('convo:U1:channel:C1'));

  // clearHistory with channelId clears both scopes.
  await clearHistory('U1', { convoStore, channelId: 'C1' });
  assert.strictEqual(await convoStore.get('convo:U1'), undefined);
  assert.strictEqual(await convoStore.get('convo:U1:channel:C1'), undefined);
});

test('clearHistory serializes behind an in-flight handleMessage so erased history is not resurrected', async () => {
  const convoStore = makeFakeConvoStore();
  /** @type {() => void} */
  let releaseChat = () => {};
  const chatStarted = new Promise((resolve) => {
    releaseChat = () => resolve(undefined);
  });
  /** @type {() => void} */
  let finishChat = () => {};
  const chatGate = new Promise((resolve) => {
    finishChat = () => resolve(undefined);
  });

  const chat = {
    async chat() {
      releaseChat();
      await chatGate;
      return { text: 'late reply' };
    },
  };

  const turnPromise = handleMessage({ text: 'secret', user: 'U1' }, { chat, convoStore });
  await chatStarted;
  const clearPromise = clearHistory('U1', { convoStore });
  finishChat();

  await Promise.all([turnPromise, clearPromise]);
  assert.strictEqual(await convoStore.get('convo:U1'), undefined);
});
