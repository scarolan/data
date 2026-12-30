import test from 'node:test';
import assert from 'node:assert';

import {
  CircuitBreaker,
  CircuitOpenError,
  isContentPolicyError,
  isTransientError,
  withRetry,
  withTimeout,
} from '../lib/resilience.js';
import { makeOllamaChat } from '../lib/chat-backends.js';
import { generateImage } from '../lib/image.js';
import { fetchDadJoke } from '../lib/responses.js';
import { logger } from '../lib/logger.js';

test('isTransientError classifies transient network/5xx errors vs non-transient policy errors', () => {
  assert.strictEqual(isTransientError(new Error('ECONNRESET while reading')), true);
  assert.strictEqual(isTransientError(new Error('HTTP 503 Service Unavailable')), true);
  assert.strictEqual(isTransientError(new Error('fetch failed')), true);
  assert.strictEqual(isTransientError(new Error('429 Too Many Requests')), true);
  assert.strictEqual(isTransientError(new Error('content policy violation')), false);
  assert.strictEqual(isTransientError(new Error('safety blocked')), false);
  assert.strictEqual(isTransientError(new Error('Invalid argument')), false);
  assert.strictEqual(isTransientError(new CircuitOpenError('test', 5000)), false);
});

test('withRetry retries transient errors with exponential backoff and stops on non-transient errors', async (t) => {
  t.mock.method(logger, 'warn', () => {});
  /** @type {number[]} */
  const delays = [];
  let calls = 0;

  const result = await withRetry(
    async () => {
      calls += 1;
      if (calls < 3) throw new Error('ECONNRESET');
      return 'ok';
    },
    {
      maxRetries: 3,
      baseDelayMs: 100,
      maxDelayMs: 150,
      sleep: async (ms) => {
        delays.push(ms);
      },
    }
  );

  assert.strictEqual(result, 'ok');
  assert.strictEqual(calls, 3);
  assert.deepStrictEqual(delays, [100, 150]);

  let nonTransientCalls = 0;
  await assert.rejects(
    () =>
      withRetry(
        async () => {
          nonTransientCalls += 1;
          throw new Error('safety policy rejected');
        },
        { maxRetries: 3, sleep: async () => {} }
      ),
    /safety policy/
  );
  assert.strictEqual(nonTransientCalls, 1);
});

test('CircuitBreaker opens after failureThreshold, rejects while open, and recovers via half_open', async (t) => {
  t.mock.method(logger, 'info', () => {});
  t.mock.method(logger, 'warn', () => {});

  let clock = 1000;
  const breaker = new CircuitBreaker({
    name: 'ollama-test',
    failureThreshold: 2,
    resetTimeoutMs: 5000,
    now: () => clock,
  });

  await assert.rejects(() => breaker.execute(async () => Promise.reject(new Error('down 1'))));
  assert.strictEqual(breaker.state, 'closed');

  await assert.rejects(() => breaker.execute(async () => Promise.reject(new Error('down 2'))));
  assert.strictEqual(breaker.state, 'open');

  // While open before resetTimeoutMs, fails fast with CircuitOpenError.
  let invoked = false;
  await assert.rejects(
    () =>
      breaker.execute(async () => {
        invoked = true;
        return 'nope';
      }),
    CircuitOpenError
  );
  assert.strictEqual(invoked, false);

  // Advance past resetTimeoutMs: probe fails -> immediately re-opens.
  clock += 5000;
  await assert.rejects(() => breaker.execute(async () => Promise.reject(new Error('still down'))));
  assert.strictEqual(breaker.state, 'open');

  // Advance again: probe succeeds -> closes cleanly.
  clock += 5000;
  const recovered = await breaker.execute(async () => 'back online');
  assert.strictEqual(recovered, 'back online');
  assert.strictEqual(breaker.state, 'closed');
  assert.strictEqual(breaker.consecutiveFailures, 0);
});

test('external adapters integrate with CircuitBreaker and withRetry', async (t) => {
  t.mock.method(logger, 'info', () => {});
  t.mock.method(logger, 'warn', () => {});

  // Ollama adapter trips injected breaker
  const breaker = new CircuitBreaker({
    name: 'ollama',
    failureThreshold: 1,
    resetTimeoutMs: 60_000,
  });
  const failingOllama = makeOllamaChat({
    model: 'gemma4',
    breaker,
    client: {
      chat: /** @type {any} */ (
        async () => {
          throw new Error('ECONNREFUSED');
        }
      ),
    },
  });
  await assert.rejects(() => failingOllama.chat({ messages: [{ role: 'user', content: 'hi' }] }));
  await assert.rejects(
    () => failingOllama.chat({ messages: [{ role: 'user', content: 'hi again' }] }),
    CircuitOpenError
  );

  // generateImage respects injected breaker
  const imgBreaker = new CircuitBreaker({
    name: 'gemini-image',
    failureThreshold: 1,
    resetTimeoutMs: 60_000,
  });
  const fakeGemini = {
    models: {
      async generateContent() {
        throw new Error('503 upstream');
      },
    },
  };
  await assert.rejects(() =>
    generateImage('cat', { client: fakeGemini, model: 'm', breaker: imgBreaker })
  );
  await assert.rejects(
    () => generateImage('cat', { client: fakeGemini, model: 'm', breaker: imgBreaker }),
    CircuitOpenError
  );

  // fetchDadJoke retries transient errors when retryOptions is provided
  let jokeAttempts = 0;
  const joke = await fetchDadJoke(
    async () => {
      jokeAttempts += 1;
      if (jokeAttempts === 1) throw new Error('ETIMEDOUT');
      return { text: async () => 'A funny joke' };
    },
    { maxRetries: 1, sleep: async () => {} }
  );
  assert.strictEqual(joke, 'A funny joke');
  assert.strictEqual(jokeAttempts, 2);
});

test('CircuitBreaker allows only one concurrent probe while half_open', async (t) => {
  t.mock.method(logger, 'info', () => {});
  t.mock.method(logger, 'warn', () => {});

  let clock = 1000;
  const breaker = new CircuitBreaker({
    name: 'probe-test',
    failureThreshold: 1,
    resetTimeoutMs: 1000,
    now: () => clock,
  });

  await assert.rejects(() => breaker.execute(async () => Promise.reject(new Error('down'))));
  assert.strictEqual(breaker.state, 'open');

  clock += 1000;
  /** @type {() => void} */
  let finishProbe = () => {};
  const probeGate = new Promise((resolve) => {
    finishProbe = () => resolve(undefined);
  });

  const probe = breaker.execute(async () => {
    await probeGate;
    return 'recovered';
  });

  // While the first probe is in flight, a concurrent caller must fail fast.
  await assert.rejects(() => breaker.execute(async () => 'should not run'), CircuitOpenError);

  finishProbe();
  assert.strictEqual(await probe, 'recovered');
  assert.strictEqual(breaker.state, 'closed');
});

test('withTimeout and isContentPolicyError handle timeouts and policy signals', async () => {
  assert.strictEqual(await withTimeout(Promise.resolve('fast'), 50, 'fast-op'), 'fast');
  assert.strictEqual(await withTimeout(Promise.resolve('none'), 0, 'no-timeout'), 'none');
  await assert.rejects(
    () => withTimeout(new Promise(() => {}), 15, 'slow-op'),
    /slow-op timed out/
  );

  assert.strictEqual(isContentPolicyError(new Error('blocked by safety')), true);
  assert.strictEqual(isContentPolicyError({ message: 'content filter triggered' }), true);
  assert.strictEqual(isContentPolicyError('ECONNRESET'), false);
  assert.strictEqual(isContentPolicyError(null), false);
});
