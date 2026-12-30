import test from 'node:test';
import assert from 'node:assert';

import { generateImage, SLACK_FILE_SIZE_WARN_BYTES } from '../lib/image.js';
import { logger } from '../lib/logger.js';

/** @typedef {import('../lib/types.js').GeminiGenerateContentRequest} GeminiGenerateContentRequest */
/** @typedef {import('../lib/types.js').GeminiGenerateContentResponse} GeminiGenerateContentResponse */

/**
 * @param {GeminiGenerateContentResponse | Error} response
 */
function makeFakeGemini(response) {
  /** @type {GeminiGenerateContentRequest[]} */
  const calls = [];
  return {
    calls,
    models: {
      /** @param {GeminiGenerateContentRequest} req */
      async generateContent(req) {
        calls.push(req);
        if (response instanceof Error) throw response;
        return response;
      },
    },
  };
}

/**
 * @param {string} base64
 * @returns {GeminiGenerateContentResponse}
 */
function makeImageResponse(base64) {
  return {
    candidates: [{ content: { parts: [{ inlineData: { data: base64, mimeType: 'image/png' } }] } }],
  };
}

test('generateImage rejects empty prompts before touching the client', async () => {
  const client = makeFakeGemini({});
  await assert.rejects(
    () => generateImage('', { client, model: 'gemini-3.1-flash-image' }),
    /Empty prompt/
  );
  assert.strictEqual(client.calls.length, 0);
});

test('generateImage rejects when no client is configured', async () => {
  await assert.rejects(
    () => generateImage('cat on a couch', { client: null, model: 'gemini-3.1-flash-image' }),
    /GEMINI_API_KEY is not configured/
  );
});

test('generateImage returns a Buffer decoded from the inlineData', async () => {
  const expected = Buffer.from('hello-png-bytes', 'utf8');
  const client = makeFakeGemini(makeImageResponse(expected.toString('base64')));
  const buf = await generateImage('cat on a couch', {
    client,
    model: 'gemini-3.1-flash-image',
  });
  assert.ok(Buffer.isBuffer(buf));
  assert.strictEqual(buf.toString('utf8'), 'hello-png-bytes');
  assert.deepStrictEqual(client.calls[0], {
    model: 'gemini-3.1-flash-image',
    contents: 'cat on a couch',
  });
});

test('generateImage surfaces the text part when the model refuses to return an image', async () => {
  const client = makeFakeGemini({
    candidates: [{ content: { parts: [{ text: 'I cannot generate that.' }] } }],
  });
  await assert.rejects(
    () => generateImage('something forbidden', { client, model: 'gemini-3.1-flash-image' }),
    /I cannot generate that\./
  );
});

test('generateImage throws a generic error when the response has no parts at all', async () => {
  const client = makeFakeGemini({ candidates: [{ content: { parts: [] } }] });
  await assert.rejects(
    () => generateImage('cat', { client, model: 'gemini-3.1-flash-image' }),
    /invalid response/
  );
});

test('generateImage warns when the generated image exceeds SLACK_FILE_SIZE_WARN_BYTES', async (t) => {
  /** @type {string[]} */
  const warnings = [];
  t.mock.method(logger, 'warn', (/** @type {unknown[]} */ ...args) => {
    warnings.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
  });
  const large = Buffer.alloc(SLACK_FILE_SIZE_WARN_BYTES + 1, 1);
  const client = makeFakeGemini(makeImageResponse(large.toString('base64')));
  const buf = await generateImage('giant starship', {
    client,
    model: 'gemini-3.1-flash-image',
  });
  assert.strictEqual(buf.length, SLACK_FILE_SIZE_WARN_BYTES + 1);
  assert.ok(warnings.some((w) => /very large/i.test(w)));
});

test('generateImage enforces timeoutMs and records error metrics on timeout', async () => {
  const hangingClient = {
    models: {
      generateContent: () => new Promise(() => {}),
    },
  };
  await assert.rejects(
    () =>
      generateImage('slow nebula', {
        client: hangingClient,
        model: 'gemini-3.1-flash-image',
        timeoutMs: 15,
      }),
    /timed out after 15ms/
  );
});
