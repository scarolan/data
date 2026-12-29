// Lightweight circuit breaker and exponential-backoff retry utilities for
// protecting external API calls (Ollama, Gemini, dad-joke HTTP API).

import { logger } from './logger.js';
import { metrics } from './metrics.js';

/** @typedef {import('./types.js').CircuitBreakerLike} CircuitBreakerLike */
/** @typedef {import('./types.js').RetryOptions} RetryOptions */

export class CircuitOpenError extends Error {
  /**
   * @param {string} name
   * @param {number} retryAfterMs
   */
  constructor(name, retryAfterMs) {
    super(`Circuit breaker "${name}" is open; retry after ${Math.ceil(retryAfterMs / 1000)}s`);
    this.name = 'CircuitOpenError';
    this.breakerName = name;
    this.retryAfterMs = retryAfterMs;
  }
}

/**
 * Default heuristic: retry transient network/5xx/rate-limit errors, but do not
 * retry explicit client/policy/validation errors or open circuit breakers.
 * @param {unknown} err
 * @returns {boolean}
 */
export function isTransientError(err) {
  if (err instanceof CircuitOpenError) return false;
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  if (
    msg.includes('safety') ||
    msg.includes('policy') ||
    msg.includes('moderation') ||
    msg.includes('blocked') ||
    msg.includes('prohibited') ||
    msg.includes('content filter')
  ) {
    return false;
  }
  return (
    msg.includes('econnreset') ||
    msg.includes('econnrefused') ||
    msg.includes('etimedout') ||
    msg.includes('timeout') ||
    msg.includes('network') ||
    msg.includes('fetch failed') ||
    msg.includes('429') ||
    msg.includes('502') ||
    msg.includes('503') ||
    msg.includes('504')
  );
}

/**
 * Execute `fn` with bounded exponential-backoff retries on transient errors.
 * @template T
 * @param {() => Promise<T>} fn
 * @param {RetryOptions} [options]
 * @returns {Promise<T>}
 */
export async function withRetry(fn, options = {}) {
  const maxRetries = options.maxRetries ?? 0;
  const baseDelayMs = options.baseDelayMs ?? 200;
  const maxDelayMs = options.maxDelayMs ?? 2000;
  const shouldRetry = options.shouldRetry ?? isTransientError;
  const sleep =
    options.sleep ??
    ((/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms)));

  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= maxRetries || !shouldRetry(err)) {
        throw err;
      }
      const delayMs = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
      attempt += 1;
      metrics.incCounter('data_retries_total', {}, 1, 'Total transient external call retries.');
      logger.warn(
        { err, attempt, maxRetries, delayMs },
        'Transient external call failure; retrying with backoff'
      );
      await sleep(delayMs);
    }
  }
}

/**
 * Three-state circuit breaker (closed -> open -> half_open -> closed).
 * @implements {CircuitBreakerLike}
 */
export class CircuitBreaker {
  /**
   * @param {{
   *   name: string,
   *   failureThreshold?: number,
   *   resetTimeoutMs?: number,
   *   now?: () => number,
   * }} options
   */
  constructor({ name, failureThreshold = 5, resetTimeoutMs = 30_000, now = Date.now }) {
    this.name = name;
    this.failureThreshold = failureThreshold;
    this.resetTimeoutMs = resetTimeoutMs;
    this.now = now;
    /** @type {'closed' | 'open' | 'half_open'} */
    this.state = 'closed';
    this.consecutiveFailures = 0;
    this.openedAt = 0;
  }

  /**
   * @template T
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>}
   */
  async execute(fn) {
    if (this.state === 'open') {
      const elapsed = this.now() - this.openedAt;
      if (elapsed < this.resetTimeoutMs) {
        throw new CircuitOpenError(this.name, this.resetTimeoutMs - elapsed);
      }
      this.state = 'half_open';
      logger.info({ breaker: this.name }, 'Circuit breaker entering half-open probe state');
    }

    try {
      const result = await fn();
      if (this.state !== 'closed' || this.consecutiveFailures > 0) {
        logger.info({ breaker: this.name }, 'Circuit breaker closed after successful call');
      }
      this.state = 'closed';
      this.consecutiveFailures = 0;
      return result;
    } catch (err) {
      this.consecutiveFailures += 1;
      if (this.state === 'half_open' || this.consecutiveFailures >= this.failureThreshold) {
        this.state = 'open';
        this.openedAt = this.now();
        metrics.incCounter(
          'data_circuit_breaker_trips_total',
          { breaker: this.name },
          1,
          'Total circuit breaker open transitions.'
        );
        logger.warn(
          {
            breaker: this.name,
            consecutiveFailures: this.consecutiveFailures,
            resetTimeoutMs: this.resetTimeoutMs,
          },
          'Circuit breaker opened after repeated upstream failures'
        );
      }
      throw err;
    }
  }
}
