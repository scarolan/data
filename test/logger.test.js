import test from 'node:test';
import assert from 'node:assert';
import { Writable } from 'node:stream';
import { createLogger, logger, REDACT_PATHS, scrubString, scrubUrl } from '../lib/logger.js';

/**
 * Capture newline-delimited JSON log records into an array.
 */
function makeCaptureStream() {
  /** @type {Array<Record<string, unknown>>} */
  const records = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      const lines = chunk.toString('utf8').split('\n').filter(Boolean);
      for (const line of lines) {
        records.push(JSON.parse(line));
      }
      callback();
    },
  });
  return { records, stream };
}

test('default logger is configured with standard pino methods', () => {
  assert.strictEqual(typeof logger.info, 'function');
  assert.strictEqual(typeof logger.warn, 'function');
  assert.strictEqual(typeof logger.error, 'function');
  assert.strictEqual(typeof logger.fatal, 'function');
  assert.ok(Array.isArray(REDACT_PATHS) && REDACT_PATHS.length > 0);
});

test('createLogger emits structured JSON with service, ISO timestamp, and string level', () => {
  const { records, stream } = makeCaptureStream();
  const log = createLogger({ level: 'debug', name: 'test-bot' }, stream);

  log.info({ userId: 'U123', channel: 'C456' }, 'Handled message');

  assert.strictEqual(records.length, 1);
  const rec = records[0];
  assert.strictEqual(rec.level, 'info');
  assert.strictEqual(rec.service, 'test-bot');
  assert.strictEqual(rec.userId, 'U123');
  assert.strictEqual(rec.channel, 'C456');
  assert.strictEqual(rec.msg, 'Handled message');
  assert.strictEqual(typeof rec.time, 'string');
  assert.ok(!Number.isNaN(Date.parse(String(rec.time))), 'time should be a valid ISO string');
});

test('createLogger falls back to info when level is invalid or omitted', () => {
  const prev = process.env.LOG_LEVEL;
  try {
    delete process.env.LOG_LEVEL;
    const { records, stream } = makeCaptureStream();
    const log = createLogger({ level: 'not-a-real-level' }, stream);
    assert.strictEqual(log.level, 'info');

    log.debug('should be suppressed');
    log.info('should appear');
    assert.strictEqual(records.length, 1);
    assert.strictEqual(records[0].msg, 'should appear');
  } finally {
    if (prev === undefined) delete process.env.LOG_LEVEL;
    else process.env.LOG_LEVEL = prev;
  }
});

test('createLogger respects process.env.LOG_LEVEL when option is omitted', () => {
  const prev = process.env.LOG_LEVEL;
  try {
    process.env.LOG_LEVEL = 'WARN';
    const { records, stream } = makeCaptureStream();
    const log = createLogger({}, stream);
    assert.strictEqual(log.level, 'warn');

    log.info('suppressed');
    log.warn('emitted');
    assert.strictEqual(records.length, 1);
    assert.strictEqual(records[0].level, 'warn');
  } finally {
    if (prev === undefined) delete process.env.LOG_LEVEL;
    else process.env.LOG_LEVEL = prev;
  }
});

test('createLogger redacts sensitive top-level and nested fields', () => {
  const { records, stream } = makeCaptureStream();
  const log = createLogger({ level: 'info' }, stream);

  log.info(
    {
      token: 'xoxb-secret-token',
      apiKey: 'AIzaSyFakeKey1234567890123456',
      password: 'hunter2',
      headers: { authorization: 'Bearer super-secret', cookie: 'sid=abc' },
      nested: { botToken: 'xoxb-nested', safe: 'visible' },
    },
    'Auth context'
  );

  assert.strictEqual(records.length, 1);
  const rec = /** @type {Record<string, any>} */ (records[0]);
  assert.strictEqual(rec.token, '[REDACTED]');
  assert.strictEqual(rec.apiKey, '[REDACTED]');
  assert.strictEqual(rec.password, '[REDACTED]');
  assert.strictEqual(rec.headers.authorization, '[REDACTED]');
  assert.strictEqual(rec.headers.cookie, '[REDACTED]');
  assert.strictEqual(rec.nested.botToken, '[REDACTED]');
  assert.strictEqual(rec.nested.safe, 'visible');
});

test('scrubString and scrubUrl redact Slack tokens, Gemini keys, Bearer tokens, and URL passwords', () => {
  assert.strictEqual(
    scrubString('Slack bot xoxb-12345-abcde and app xapp-1-A123-456-xyz'),
    'Slack bot [REDACTED] and app [REDACTED]'
  );
  assert.strictEqual(
    scrubString('Gemini key AIzaSyD-1234567890abcdefghijk failed'),
    'Gemini key [REDACTED] failed'
  );
  assert.strictEqual(
    scrubString('Authorization: Bearer eyJhbGciOi.payload.sig'),
    'Authorization: Bearer [REDACTED]'
  );
  assert.strictEqual(
    scrubUrl('redis://:my-redis-pass@cache.internal:6379'),
    'redis://:[REDACTED]@cache.internal:6379'
  );
  assert.strictEqual(
    scrubUrl('https://alice:s3cr3t@api.example.com/v1'),
    'https://alice:[REDACTED]@api.example.com/v1'
  );
  assert.strictEqual(scrubUrl('redis://localhost:6379'), 'redis://localhost:6379');
});

test('logMethod and error serializer scrub embedded secrets from messages and errors', () => {
  const { records, stream } = makeCaptureStream();
  const log = createLogger({ level: 'info' }, stream);

  const err = new Error('Request failed with Bearer tok_secret_123 for redis://:pw123@db:6379');
  log.error({ err }, 'Failed calling xoxb-999-secret');
  log.error({ err: 'non-error xapp-1-A999-secret' }, 'Non-Error rejection');

  assert.strictEqual(records.length, 2);
  const first = /** @type {Record<string, any>} */ (records[0]);
  assert.strictEqual(first.msg, 'Failed calling [REDACTED]');
  assert.ok(!String(first.err.message).includes('tok_secret_123'));
  assert.ok(!String(first.err.message).includes('pw123'));
  assert.ok(String(first.err.message).includes('Bearer [REDACTED]'));
  assert.ok(String(first.err.message).includes('redis://:[REDACTED]@db:6379'));
  assert.ok(!String(first.err.stack).includes('tok_secret_123'));

  const second = /** @type {Record<string, any>} */ (records[1]);
  assert.ok(!String(second.err.message).includes('xapp-1-A999-secret'));
  assert.ok(String(second.err.message).includes('[REDACTED]'));
});
