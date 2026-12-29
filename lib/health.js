// Lightweight HTTP liveness (/healthz) and readiness (/readyz) probe server
// for systemd, Docker, or orchestrator monitoring. Uses Node's built-in
// node:http module with zero extra dependencies.

import http from 'node:http';

import { logger } from './logger.js';

/**
 * @typedef {{ ok: boolean, reason?: string }} ReadinessResult
 */

/**
 * Create an HTTP server exposing /healthz and /readyz JSON endpoints.
 * @param {{
 *   checkReady?: () => Promise<ReadinessResult> | ReadinessResult,
 *   serviceName?: string,
 *   startedAt?: number,
 * }} [options]
 * @returns {http.Server}
 */
function createHealthServer(options = {}) {
  const serviceName = options.serviceName || 'data-slackbot';
  const startedAt = options.startedAt ?? Date.now();
  const checkReady = options.checkReady || (() => ({ ok: true }));

  return http.createServer(async (req, res) => {
    const method = req.method || 'GET';
    const urlPath = (req.url || '/').split('?')[0];

    if (method !== 'GET' && method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Method Not Allowed' }));
      return;
    }

    const uptimeSeconds = Math.floor((Date.now() - startedAt) / 1000);

    if (urlPath === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', service: serviceName, uptimeSeconds }));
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
        res.writeHead(statusCode, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
      } catch (err) {
        logger.warn({ err }, 'Readiness check threw an error');
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            status: 'not_ready',
            service: serviceName,
            reason: 'Readiness check failed',
          }),
        );
      }
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not Found' }));
  });
}

/**
 * Start a health server listening on the given port and host.
 * @param {{
 *   port: number,
 *   host?: string,
 *   checkReady?: () => Promise<ReadinessResult> | ReadinessResult,
 *   serviceName?: string,
 * }} options
 * @returns {Promise<{ server: http.Server, port: number, close: () => Promise<void> }>}
 */
export function startHealthServer({ port, host = '127.0.0.1', checkReady, serviceName }) {
  const server = createHealthServer({ checkReady, serviceName });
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
