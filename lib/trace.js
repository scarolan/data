// Lightweight request/turn correlation context built on Node's AsyncLocalStorage.
// Generates W3C-compatible 32-hex traceId and 16-hex spanId values so every
// structured log emitted during a Slack event or command shares one traceId.

import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';

/**
 * @typedef {{
 *   traceId: string,
 *   spanId: string,
 *   handler?: string,
 * }} TraceContext
 */

/** @type {AsyncLocalStorage<TraceContext>} */
const traceStorage = new AsyncLocalStorage();

/**
 * Generate a 128-bit W3C-compatible lowercase hex trace ID (32 chars).
 * @returns {string}
 */
export function generateTraceId() {
  return randomBytes(16).toString('hex');
}

/**
 * Generate a 64-bit W3C-compatible lowercase hex span ID (16 chars).
 * @returns {string}
 */
export function generateSpanId() {
  return randomBytes(8).toString('hex');
}

/**
 * Read the active trace context for the current async execution chain, if any.
 * @returns {TraceContext | undefined}
 */
export function getTraceContext() {
  return traceStorage.getStore();
}

/**
 * Execute `fn` inside a trace context. Preserves an existing parent `traceId`
 * when called nested while minting a fresh `spanId`.
 * @template T
 * @param {{ traceId?: string, handler?: string }} attrs
 * @param {() => T} fn
 * @returns {T}
 */
export function withTraceContext(attrs, fn) {
  const parent = traceStorage.getStore();
  /** @type {TraceContext} */
  const ctx = {
    traceId: attrs.traceId || parent?.traceId || generateTraceId(),
    spanId: generateSpanId(),
    ...(attrs.handler
      ? { handler: attrs.handler }
      : parent?.handler
        ? { handler: parent.handler }
        : {}),
  };
  return traceStorage.run(ctx, fn);
}
