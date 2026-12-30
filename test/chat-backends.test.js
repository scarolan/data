import test from 'node:test';
import assert from 'node:assert';

import { makeOllamaChat, makeGeminiChat } from '../lib/chat-backends.js';

/** @typedef {import('ollama').ChatRequest} OllamaChatRequest */
/** @typedef {import('../lib/types.js').GeminiClientLike} GeminiClientLike */
/** @typedef {import('../lib/types.js').GeminiGenerateContentRequest} GeminiGenerateContentRequest */
/** @typedef {import('../lib/types.js').GeminiGenerateContentResponse} GeminiGenerateContentResponse */
/** @typedef {import('../lib/types.js').OllamaChatResponse} OllamaChatResponse */
/** @typedef {import('../lib/types.js').OllamaClientLike} OllamaClientLike */

// --- Ollama --------------------------------------------------------------

/**
 * @param {OllamaChatResponse | Error | ((req: OllamaChatRequest) => OllamaChatResponse | Error)} replyOrFn
 */
function makeFakeOllama(replyOrFn) {
  /** @type {OllamaChatRequest[]} */
  const calls = [];
  const client = {
    calls,
    /** @param {OllamaChatRequest} req */
    async chat(req) {
      calls.push(req);
      const r = typeof replyOrFn === 'function' ? replyOrFn(req) : replyOrFn;
      if (r instanceof Error) throw r;
      return r;
    },
  };
  return /** @type {OllamaClientLike & { calls: OllamaChatRequest[] }} */ (
    /** @type {unknown} */ (client)
  );
}

/**
 * @param {string} content
 * @returns {OllamaChatResponse}
 */
function ollamaReply(content) {
  return { message: { role: 'assistant', content } };
}

test('Ollama adapter prepends the system message and forwards the model', async () => {
  const ollama = makeFakeOllama(ollamaReply('hello'));
  const chat = makeOllamaChat({
    model: 'llama3.1',
    systemMessage: 'You are Data.',
    client: ollama,
  });

  const { text } = await chat.chat({ messages: [{ role: 'user', content: 'hi' }] });

  assert.strictEqual(text, 'hello');
  assert.strictEqual(ollama.calls[0].model, 'llama3.1');
  assert.strictEqual(ollama.calls[0].stream, false);
  assert.deepStrictEqual(ollama.calls[0].messages, [
    { role: 'system', content: 'You are Data.' },
    { role: 'user', content: 'hi' },
  ]);
});

test('Ollama adapter strips Llama tokenizer artifacts from replies', async () => {
  const ollama = makeFakeOllama(ollamaReply('<|begin_of_text|>clean me<|eot_id|>'));
  const chat = makeOllamaChat({ model: 'llama3.1', client: ollama });
  const { text } = await chat.chat({ messages: [{ role: 'user', content: 'hi' }] });
  assert.strictEqual(text, 'clean me');
});

test('Ollama adapter omits the system message when none is configured', async () => {
  const ollama = makeFakeOllama(ollamaReply('ok'));
  const chat = makeOllamaChat({ model: 'llama3.1', client: ollama });
  await chat.chat({ messages: [{ role: 'user', content: 'hi' }] });
  assert.deepStrictEqual(ollama.calls[0].messages, [{ role: 'user', content: 'hi' }]);
});

test('Ollama adapter returns empty string when the response has no content', async () => {
  const ollama = makeFakeOllama({ message: { role: 'assistant' } });
  const chat = makeOllamaChat({ model: 'llama3.1', client: ollama });
  const { text } = await chat.chat({ messages: [{ role: 'user', content: 'hi' }] });
  assert.strictEqual(text, '');
});

test('Ollama adapter propagates errors from the underlying client', async () => {
  const ollama = makeFakeOllama(new Error('connection refused'));
  const chat = makeOllamaChat({ model: 'llama3.1', client: ollama });
  await assert.rejects(() => chat.chat({ messages: [{ role: 'user', content: 'hi' }] }), {
    message: 'connection refused',
  });
});

test('Ollama adapter translates images on the user turn to native base64 strings', async () => {
  const ollama = makeFakeOllama(ollamaReply('I see a cat.'));
  const chat = makeOllamaChat({ model: 'llava', client: ollama });
  await chat.chat({
    messages: [
      {
        role: 'user',
        content: 'what is this?',
        images: [
          { mimeType: 'image/png', data: 'YWJj' },
          { mimeType: 'image/jpeg', data: 'eHl6' },
        ],
      },
    ],
  });
  assert.deepStrictEqual(ollama.calls[0].messages?.[0], {
    role: 'user',
    content: 'what is this?',
    images: ['YWJj', 'eHl6'],
  });
});

// --- Ollama streaming ------------------------------------------------------

// Fake for the streaming path: `chat({stream: true})` resolves to an async
// iterable of chunk objects, mirroring the ollama npm package.
/**
 * @param {string[]} chunks
 */
function makeFakeStreamingOllama(chunks) {
  /** @type {OllamaChatRequest[]} */
  const calls = [];
  const client = {
    calls,
    /** @param {OllamaChatRequest} req */
    async chat(req) {
      calls.push(req);
      return (async function* () {
        for (const c of chunks) yield { message: { role: 'assistant', content: c } };
      })();
    },
  };
  return /** @type {OllamaClientLike & { calls: OllamaChatRequest[] }} */ (
    /** @type {unknown} */ (client)
  );
}

test('Ollama chatStream emits deltas via onDelta and returns the full text', async () => {
  const ollama = makeFakeStreamingOllama(['Grea', 'tings, ', 'Captain.']);
  const chat = makeOllamaChat({ model: 'gemma4', systemMessage: 'You are Data.', client: ollama });

  /** @type {string[]} */
  const deltas = [];
  const { text } = await chat.chatStream({
    messages: [{ role: 'user', content: 'hi' }],
    onDelta: async (d) => deltas.push(d),
  });

  assert.strictEqual(text, 'Greatings, Captain.');
  assert.deepStrictEqual(deltas, ['Grea', 'tings, ', 'Captain.']);
  assert.strictEqual(ollama.calls[0].stream, true);
  assert.strictEqual(ollama.calls[0].think, false);
  assert.deepStrictEqual(ollama.calls[0].messages, [
    { role: 'system', content: 'You are Data.' },
    { role: 'user', content: 'hi' },
  ]);
});

test('Ollama chatStream strips tokenizer artifacts from deltas without trimming spaces', async () => {
  const ollama = makeFakeStreamingOllama(['<|begin_of_text|>clean', ' me<|eot_id|>', '', ' ok']);
  const chat = makeOllamaChat({ model: 'gemma4', client: ollama });

  /** @type {string[]} */
  const deltas = [];
  const { text } = await chat.chatStream({
    messages: [{ role: 'user', content: 'hi' }],
    onDelta: async (d) => deltas.push(d),
  });

  // Per-delta: tokens removed, internal whitespace preserved, empty deltas skipped.
  assert.deepStrictEqual(deltas, ['clean', ' me', ' ok']);
  // Full text gets the strict strip + trim.
  assert.strictEqual(text, 'clean me ok');
});

test('Ollama chatStream propagates mid-stream errors after partial deltas', async () => {
  const ollama = /** @type {OllamaClientLike} */ (
    /** @type {unknown} */ ({
      async chat() {
        return (async function* () {
          yield { message: { content: 'partial' } };
          throw new Error('stream died');
        })();
      },
    })
  );
  const chat = makeOllamaChat({ model: 'gemma4', client: ollama });
  /** @type {string[]} */
  const deltas = [];
  await assert.rejects(
    () =>
      chat.chatStream({
        messages: [{ role: 'user', content: 'hi' }],
        onDelta: async (d) => deltas.push(d),
      }),
    { message: 'stream died' }
  );
  assert.deepStrictEqual(deltas, ['partial']);
});

// --- Gemini --------------------------------------------------------------

/**
 * @param {GeminiGenerateContentResponse | Error | ((req: GeminiGenerateContentRequest) => GeminiGenerateContentResponse | Error)} replyOrFn
 */
function makeFakeGeminiClient(replyOrFn) {
  /** @type {GeminiGenerateContentRequest[]} */
  const calls = [];
  return {
    calls,
    models: {
      /** @param {GeminiGenerateContentRequest} req */
      async generateContent(req) {
        calls.push(req);
        const r = typeof replyOrFn === 'function' ? replyOrFn(req) : replyOrFn;
        if (r instanceof Error) throw r;
        return r;
      },
    },
  };
}

test('Gemini adapter translates roles and lifts the system message', async () => {
  const client = makeFakeGeminiClient({ text: 'hi back' });
  const chat = makeGeminiChat({
    client,
    model: 'gemini-3-flash-latest',
    systemMessage: 'You are Data.',
  });

  const { text } = await chat.chat({
    messages: [
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi' },
      { role: 'user', content: 'how are you?' },
    ],
  });

  assert.strictEqual(text, 'hi back');
  const req = client.calls[0];
  assert.strictEqual(req.model, 'gemini-3-flash-latest');
  assert.deepStrictEqual(req.contents, [
    { role: 'user', parts: [{ text: 'hello' }] },
    { role: 'model', parts: [{ text: 'hi' }] },
    { role: 'user', parts: [{ text: 'how are you?' }] },
  ]);
  assert.deepStrictEqual(req.config, { systemInstruction: 'You are Data.' });
});

test('Gemini adapter omits config when no system message is configured', async () => {
  const client = makeFakeGeminiClient({ text: 'ok' });
  const chat = makeGeminiChat({ client, model: 'gemini-3-flash-latest' });
  await chat.chat({ messages: [{ role: 'user', content: 'hi' }] });
  assert.strictEqual(client.calls[0].config, undefined);
});

test('Gemini adapter throws if constructed without a client', () => {
  assert.throws(
    () => makeGeminiChat({ client: null, model: 'gemini-3-flash-latest' }),
    /GEMINI_API_KEY/
  );
});

test('Gemini adapter translates images on the user turn to inlineData parts', async () => {
  const client = makeFakeGeminiClient({ text: 'I see a cat.' });
  const chat = makeGeminiChat({ client, model: 'gemini-3-flash-latest' });
  await chat.chat({
    messages: [
      {
        role: 'user',
        content: 'what is this?',
        images: [
          { mimeType: 'image/png', data: 'YWJj' },
          { mimeType: 'image/jpeg', data: 'eHl6' },
        ],
      },
    ],
  });
  const contents = client.calls[0].contents;
  assert.ok(Array.isArray(contents));
  assert.deepStrictEqual(contents[0], {
    role: 'user',
    parts: [
      { text: 'what is this?' },
      { inlineData: { mimeType: 'image/png', data: 'YWJj' } },
      { inlineData: { mimeType: 'image/jpeg', data: 'eHl6' } },
    ],
  });
});

test('Gemini adapter accepts an image-only user turn (no text part)', async () => {
  const client = makeFakeGeminiClient({ text: 'A cat.' });
  const chat = makeGeminiChat({ client, model: 'gemini-3-flash-latest' });
  await chat.chat({
    messages: [{ role: 'user', content: '', images: [{ mimeType: 'image/png', data: 'YWJj' }] }],
  });
  const contents = client.calls[0].contents;
  assert.ok(Array.isArray(contents));
  assert.deepStrictEqual(contents[0].parts, [
    { inlineData: { mimeType: 'image/png', data: 'YWJj' } },
  ]);
});

// --- Gemini streaming ------------------------------------------------------

test('Gemini chatStream emits deltas via onDelta and returns the full text', async () => {
  /** @type {GeminiGenerateContentRequest[]} */
  const calls = [];
  /** @type {GeminiClientLike} */
  const client = {
    models: {
      async generateContent() {
        return { text: '' };
      },
      async generateContentStream(req) {
        calls.push(req);
        return (async function* () {
          yield { text: 'Grea' };
          yield { text: '' }; // empty chunks are skipped
          yield { text: 'tings.' };
        })();
      },
    },
  };
  const chat = makeGeminiChat({
    client,
    model: 'gemini-3-flash-latest',
    systemMessage: 'You are Data.',
  });

  /** @type {string[]} */
  const deltas = [];
  const { text } = await chat.chatStream({
    messages: [{ role: 'user', content: 'hi' }],
    onDelta: async (d) => deltas.push(d),
  });

  assert.strictEqual(text, 'Greatings.');
  assert.deepStrictEqual(deltas, ['Grea', 'tings.']);
  assert.strictEqual(calls[0].model, 'gemini-3-flash-latest');
  assert.deepStrictEqual(calls[0].config, { systemInstruction: 'You are Data.' });
  assert.deepStrictEqual(calls[0].contents, [{ role: 'user', parts: [{ text: 'hi' }] }]);
});

test('Ollama and Gemini chatStream trip the circuit breaker on mid-stream errors and enforce timeoutMs', async () => {
  const { CircuitBreaker, CircuitOpenError } = await import('../lib/resilience.js');

  const ollamaBreaker = new CircuitBreaker({
    name: 'ollama-stream-test',
    failureThreshold: 1,
    resetTimeoutMs: 60_000,
  });
  const failingOllama = makeOllamaChat({
    model: 'gemma4',
    breaker: ollamaBreaker,
    client: /** @type {OllamaClientLike} */ (
      /** @type {unknown} */ ({
        async chat() {
          return (async function* () {
            yield { message: { content: 'hi ' } };
            throw new Error('mid-stream crash');
          })();
        },
      })
    ),
  });
  await assert.rejects(
    () =>
      failingOllama.chatStream({ messages: [{ role: 'user', content: 'hi' }], onDelta: () => {} }),
    /mid-stream crash/
  );
  await assert.rejects(
    () =>
      failingOllama.chatStream({ messages: [{ role: 'user', content: 'hi' }], onDelta: () => {} }),
    CircuitOpenError
  );

  const geminiBreaker = new CircuitBreaker({
    name: 'gemini-stream-test',
    failureThreshold: 1,
    resetTimeoutMs: 60_000,
  });
  const failingGemini = makeGeminiChat({
    model: 'gemini-3-flash-latest',
    breaker: geminiBreaker,
    client: {
      models: {
        async generateContent() {
          return { text: '' };
        },
        async generateContentStream() {
          return (async function* () {
            yield { text: 'part ' };
            throw new Error('gemini stream drop');
          })();
        },
      },
    },
  });
  await assert.rejects(
    () =>
      failingGemini.chatStream({ messages: [{ role: 'user', content: 'hi' }], onDelta: () => {} }),
    /gemini stream drop/
  );
  await assert.rejects(
    () =>
      failingGemini.chatStream({ messages: [{ role: 'user', content: 'hi' }], onDelta: () => {} }),
    CircuitOpenError
  );

  const slowOllama = makeOllamaChat({
    model: 'gemma4',
    timeoutMs: 20,
    client: /** @type {OllamaClientLike} */ (
      /** @type {unknown} */ ({
        chat: () => new Promise(() => {}),
      })
    ),
  });
  await assert.rejects(
    () => slowOllama.chat({ messages: [{ role: 'user', content: 'hi' }] }),
    /timed out after 20ms/
  );
});
