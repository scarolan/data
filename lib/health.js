// Lightweight HTTP liveness (/healthz), readiness (/readyz), and Prometheus
// metrics (/metrics) server for systemd, Docker, or orchestrator monitoring.
// Uses Node's built-in node:http module with zero extra dependencies.

import http from 'node:http';

import { logger } from './logger.js';
import { metrics as defaultMetrics } from './metrics.js';

/**
 * @typedef {{ ok: boolean, reason?: string }} ReadinessResult
 */

/**
 * @param {http.ServerResponse} res
 * @param {number} statusCode
 * @param {Record<string, unknown>} payload
 */
function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}

/**
 * Create an HTTP server exposing /healthz, /readyz, and /metrics endpoints.
 * @param {{
 *   checkReady?: () => Promise<ReadinessResult> | ReadinessResult,
 *   serviceName?: string,
 *   startedAt?: number,
 *   metricsRegistry?: typeof defaultMetrics,
 * }} [options]
 * @returns {http.Server}
 */
function createHealthServer(options = {}) {
  const serviceName = options.serviceName || 'data-slackbot';
  const startedAt = options.startedAt ?? Date.now();
  const checkReady = options.checkReady || (() => ({ ok: true }));
  const metricsRegistry = options.metricsRegistry || defaultMetrics;

  return http.createServer(async (req, res) => {
    const method = req.method || 'GET';
    const urlPath = (req.url || '/').split('?')[0];

    if (method !== 'GET' && method !== 'HEAD') {
      sendJson(res, 405, { error: 'Method Not Allowed' });
      return;
    }

    const uptimeSeconds = Math.floor((Date.now() - startedAt) / 1000);

    if (urlPath === '/healthz') {
      metricsRegistry.incCounter(
        'data_http_probe_requests_total',
        { path: '/healthz', status: '200' },
        1,
        'Total HTTP probe and metrics requests.'
      );
      sendJson(res, 200, { status: 'ok', service: serviceName, uptimeSeconds });
      return;
    }

    if (urlPath === '/metrics') {
      metricsRegistry.incCounter(
        'data_http_probe_requests_total',
        { path: '/metrics', status: '200' },
        1,
        'Total HTTP probe and metrics requests.'
      );
      res.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' });
      res.end(metricsRegistry.formatPrometheus());
      return;
    }

    if (urlPath === '/readyz') {
      try {
        const result = await checkReady();
        const statusCode = result.ok ? 200 : 503;
        const body = result.ok
          ? { status: 'ready', service: serviceName, uptimeSeconds }
          : {
              status: 'not_ready',
              service: serviceName,
              reason: result.reason || 'Readiness check failed',
            };
        metricsRegistry.incCounter(
          'data_http_probe_requests_total',
          { path: '/readyz', status: String(statusCode) },
          1,
          'Total HTTP probe and metrics requests.'
        );
        sendJson(res, statusCode, body);
      } catch (err) {
        logger.warn({ err }, 'Readiness check threw an error');
        metricsRegistry.incCounter(
          'data_http_probe_requests_total',
          { path: '/readyz', status: '503' },
          1,
          'Total HTTP probe and metrics requests.'
        );
        sendJson(res, 503, {
          status: 'not_ready',
          service: serviceName,
          reason: 'Readiness check failed',
        });
      }
      return;
    }

    sendJson(res, 404, { error: 'Not Found' });
  });
}

/**
 * Start a health and metrics server listening on the given port and host.
 * @param {{
 *   port: number,
 *   host?: string,
 *   checkReady?: () => Promise<ReadinessResult> | ReadinessResult,
 *   serviceName?: string,
 *   metricsRegistry?: typeof defaultMetrics,
 * }} options
 * @returns {Promise<{ server: http.Server, port: number, close: () => Promise<void> }>}
 */
export function startHealthServer({
  port,
  host = '127.0.0.1',
  checkReady,
  serviceName,
  metricsRegistry,
}) {
  const server = createHealthServer({ checkReady, serviceName, metricsRegistry });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : port;
      logger.info({ host, port: boundPort }, 'Health probe server listening');
      resolve({
        server,
        port: boundPort,
        close: () =>
          new Promise((resClose, rejClose) => {
            server.close((err) => (err ? rejClose(err) : resClose()));
          }),
      });
    });
  });
}
