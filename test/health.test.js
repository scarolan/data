import test from 'node:test';
import assert from 'node:assert';

import { startHealthServer } from '../lib/health.js';
import { logger } from '../lib/logger.js';

test('health server serves /healthz, /readyz (200/503), 404, and 405', async (t) => {
  t.mock.method(logger, 'info', () => {});
  t.mock.method(logger, 'warn', () => {});

  /** @type {'ok' | 'unready' | 'throw'} */
  let mode = 'ok';
  const handle = await startHealthServer({
    port: 0,
    checkReady: async () => {
      if (mode === 'unready') return { ok: false, reason: 'redis unreachable' };
      if (mode === 'throw') throw new Error('store exploded');
      return { ok: true };
    },
  });

  try {
    const base = `http://127.0.0.1:${handle.port}`;

    const healthRes = await fetch(`${base}/healthz`);
    assert.strictEqual(healthRes.status, 200);
    const healthBody = /** @type {{ status: string, service: string, uptimeSeconds: number }} */ (
      await healthRes.json()
    );
    assert.strictEqual(healthBody.status, 'ok');
    assert.strictEqual(healthBody.service, 'data-slackbot');
    assert.strictEqual(typeof healthBody.uptimeSeconds, 'number');

    const readyRes = await fetch(`${base}/readyz?verbose=1`);
    assert.strictEqual(readyRes.status, 200);
    const readyBody = /** @type {{ status: string }} */ (await readyRes.json());
    assert.strictEqual(readyBody.status, 'ready');

    mode = 'unready';
    const unreadyRes = await fetch(`${base}/readyz`);
    assert.strictEqual(unreadyRes.status, 503);
    const unreadyBody = /** @type {{ status: string, reason: string }} */ (await unreadyRes.json());
    assert.strictEqual(unreadyBody.status, 'not_ready');
    assert.strictEqual(unreadyBody.reason, 'redis unreachable');

    mode = 'throw';
    const throwRes = await fetch(`${base}/readyz`);
    assert.strictEqual(throwRes.status, 503);
    const throwBody = /** @type {{ status: string, reason: string }} */ (await throwRes.json());
    assert.strictEqual(throwBody.status, 'not_ready');
    assert.strictEqual(throwBody.reason, 'Readiness check failed');

    const metricsRes = await fetch(`${base}/metrics`);
    assert.strictEqual(metricsRes.status, 200);
    assert.match(metricsRes.headers.get('content-type') || '', /text\/plain/);
    const metricsText = await metricsRes.text();
    assert.match(metricsText, /process_uptime_seconds/);
    assert.match(metricsText, /data_http_probe_requests_total\{path="\/healthz",status="200"\} /);

    const notFound = await fetch(`${base}/unknown`);
    assert.strictEqual(notFound.status, 404);

    const methodNotAllowed = await fetch(`${base}/healthz`, { method: 'POST' });
    assert.strictEqual(methodNotAllowed.status, 405);
  } finally {
    await handle.close();
  }
});

test('health server uses default ready check when checkReady is omitted', async (t) => {
  t.mock.method(logger, 'info', () => {});
  const handle = await startHealthServer({ port: 0, serviceName: 'custom-bot' });
  try {
    const res = await fetch(`http://127.0.0.1:${handle.port}/readyz`);
    assert.strictEqual(res.status, 200);
    const body = /** @type {{ status: string, service: string }} */ (await res.json());
    assert.strictEqual(body.status, 'ready');
    assert.strictEqual(body.service, 'custom-bot');
  } finally {
    await handle.close();
  }
});
