import test from 'node:test';
import assert from 'node:assert';
import { Writable } from 'node:stream';

import { createLogger } from '../lib/logger.js';
import {
  generateSpanId,
  generateTraceId,
  getTraceContext,
  withTraceContext,
} from '../lib/trace.js';

test('generateTraceId and generateSpanId return W3C-compatible hex strings', () => {
  const traceId = generateTraceId();
  const spanId = generateSpanId();
  assert.match(traceId, /^[0-9a-f]{32}$/);
  assert.match(spanId, /^[0-9a-f]{16}$/);
  assert.notStrictEqual(traceId, generateTraceId());
  assert.notStrictEqual(spanId, generateSpanId());
});

test('withTraceContext propagates traceId across async boundaries and isolates concurrent runs', async () => {
  assert.strictEqual(getTraceContext(), undefined);

  const [first, second] = await Promise.all([
    withTraceContext({ handler: 'message' }, async () => {
      const root = getTraceContext();
      await new Promise((r) => setTimeout(r, 15));
      const afterAwait = getTraceContext();
      const nested = withTraceContext({}, () => getTraceContext());
      return { root, afterAwait, nested };
    }),
    withTraceContext({ handler: 'command:/forget' }, async () => {
      const root = getTraceContext();
      await new Promise((r) => setTimeout(r, 5));
      return { root, afterAwait: getTraceContext() };
    }),
  ]);

  assert.ok(first.root && first.afterAwait && first.nested);
  assert.ok(second.root && second.afterAwait);
  assert.strictEqual(first.root.traceId, first.afterAwait.traceId);
  assert.strictEqual(first.root.traceId, first.nested.traceId);
  assert.notStrictEqual(first.root.spanId, first.nested.spanId);
  assert.strictEqual(first.nested.handler, 'message');
  assert.notStrictEqual(first.root.traceId, second.root.traceId);
  assert.strictEqual(second.afterAwait.handler, 'command:/forget');
  assert.strictEqual(getTraceContext(), undefined);
});

test('pino logger automatically injects active traceId, spanId, and handler into JSON logs', () => {
  /** @type {Record<string, unknown>[]} */
  const entries = [];
  const sink = new Writable({
    write(chunk, _enc, cb) {
      for (const line of chunk.toString('utf8').split('\n').filter(Boolean)) {
        entries.push(JSON.parse(line));
      }
      cb();
    },
  });
  const log = createLogger({ level: 'info' }, sink);

  log.info('outside trace');
  withTraceContext(
    { traceId: '0123456789abcdef0123456789abcdef', handler: 'direct_mention' },
    () => {
      log.info('inside trace');
    }
  );
  withTraceContext({}, () => {
    log.info('trace without handler');
  });

  assert.strictEqual(entries.length, 3);
  assert.strictEqual(entries[0].traceId, undefined);
  assert.strictEqual(entries[1].traceId, '0123456789abcdef0123456789abcdef');
  assert.match(String(entries[1].spanId), /^[0-9a-f]{16}$/);
  assert.strictEqual(entries[1].handler, 'direct_mention');
  assert.match(String(entries[2].traceId), /^[0-9a-f]{32}$/);
  assert.strictEqual(entries[2].handler, undefined);
});
