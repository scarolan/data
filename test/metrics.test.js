import test from 'node:test';
import assert from 'node:assert';

import { createMetricsRegistry } from '../lib/metrics.js';

test('createMetricsRegistry tracks counters, label escaping, histograms, and process gauges', () => {
  const reg = createMetricsRegistry({ startedAt: Date.now() - 2500, buckets: [0.1, 1] });

  reg.incCounter('demo_requests_total', { path: '/healthz', status: '200' }, 1, 'Demo requests.');
  reg.incCounter('demo_requests_total', { status: '200', path: '/healthz' }, 2);
  reg.incCounter('demo_requests_total', { path: '/a"b\\c\nd', status: '500' });
  reg.incCounter('demo_bare_total');

  reg.observeDuration('demo_duration_seconds', 0.05, 'Demo latency.');
  reg.observeDuration('demo_duration_seconds', 0.5);
  reg.observeDuration('demo_duration_seconds', -1);
  reg.observeDuration('demo_duration_seconds', Number.NaN);

  const output = reg.formatPrometheus();
  assert.match(output, /# TYPE process_uptime_seconds gauge/);
  assert.match(output, /# TYPE process_resident_memory_bytes gauge/);
  assert.match(output, /# HELP demo_requests_total Demo requests\./);
  assert.match(output, /demo_requests_total\{path="\/healthz",status="200"\} 3/);
  assert.match(output, /demo_requests_total\{path="\/a\\"b\\\\c\\nd",status="500"\} 1/);
  assert.match(output, /demo_bare_total 1/);
  assert.match(output, /demo_duration_seconds_bucket\{le="0\.1"\} 3/);
  assert.match(output, /demo_duration_seconds_bucket\{le="1"\} 4/);
  assert.match(output, /demo_duration_seconds_bucket\{le="\+Inf"\} 4/);
  assert.match(output, /demo_duration_seconds_count 4/);

  reg.reset();
  const afterReset = reg.formatPrometheus();
  assert.doesNotMatch(afterReset, /demo_requests_total/);
  assert.doesNotMatch(afterReset, /demo_duration_seconds/);
});
