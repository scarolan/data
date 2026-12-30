// Structured JSON logger (pino) with automatic field redaction and secret
// scrubbing for log messages, URLs, and serialized errors.

import pino from 'pino';

import { getTraceContext } from './trace.js';

/** @typedef {import('pino').DestinationStream} DestinationStream */
/** @typedef {import('pino').Logger} Logger */
/** @typedef {import('pino').LoggerOptions} LoggerOptions */

const VALID_LEVELS = new Set(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']);

export const REDACT_PATHS = [
  'token',
  'botToken',
  'appToken',
  'apiKey',
  'password',
  'secret',
  'authorization',
  'cookie',
  '*.token',
  '*.botToken',
  '*.appToken',
  '*.apiKey',
  '*.password',
  '*.secret',
  '*.authorization',
  '*.cookie',
  'headers.authorization',
  'headers.cookie',
  'req.headers.authorization',
  'req.headers.cookie',
  '*.headers.authorization',
  '*.headers.cookie',
];

const SECRET_PATTERNS = [
  { pattern: /\bxox[baprs]-[A-Za-z0-9-]+\b/g, replacement: '[REDACTED]' },
  { pattern: /\bxapp-\d+-[A-Za-z0-9-]+\b/g, replacement: '[REDACTED]' },
  { pattern: /\bAIza[0-9A-Za-z_-]{20,}\b/g, replacement: '[REDACTED]' },
  { pattern: /\b(Bearer)\s+[A-Za-z0-9._~+/-]+=*/gi, replacement: '$1 [REDACTED]' },
  { pattern: /(\b(?:https?|rediss?):\/\/[^:@/\s]*):([^@/\s]+)@/gi, replacement: '$1:[REDACTED]@' },
];

/**
 * Scrub known secret patterns (Slack tokens, Gemini API keys, Bearer tokens,
 * and credentials embedded in HTTP/Redis URLs) from a string.
 * @param {string} value
 * @returns {string}
 */
export function scrubString(value) {
  let out = value;
  for (const { pattern, replacement } of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

/**
 * Scrub credentials from a connection URL (e.g. REDIS_URL) before logging.
 * @param {string} url
 * @returns {string}
 */
export function scrubUrl(url) {
  return scrubString(url);
}

/**
 * @param {unknown} err
 * @returns {Record<string, unknown>}
 */
function serializeError(err) {
  const serialized = pino.stdSerializers.err(err instanceof Error ? err : new Error(String(err)));
  if (typeof serialized.message === 'string') {
    serialized.message = scrubString(serialized.message);
  }
  if (typeof serialized.stack === 'string') {
    serialized.stack = scrubString(serialized.stack);
  }
  return serialized;
}

/**
 * @param {string | undefined} rawLevel
 * @returns {string}
 */
function resolveLogLevel(rawLevel) {
  const normalized = (rawLevel || 'info').toLowerCase().trim();
  return VALID_LEVELS.has(normalized) ? normalized : 'info';
}

/**
 * Create a structured JSON logger with redaction and secret scrubbing.
 * @param {{ level?: string, name?: string, redactPaths?: string[] }} [options]
 * @param {DestinationStream} [destination]
 * @returns {Logger}
 */
export function createLogger(options = {}, destination) {
  const level = resolveLogLevel(options.level ?? process.env.LOG_LEVEL);
  /** @type {LoggerOptions} */
  const pinoOptions = {
    level,
    base: { service: options.name || 'data-slackbot' },
    timestamp: pino.stdTimeFunctions.isoTime,
    mixin() {
      const trace = getTraceContext();
      if (!trace) return {};
      return {
        traceId: trace.traceId,
        spanId: trace.spanId,
        ...(trace.handler ? { handler: trace.handler } : {}),
      };
    },
    formatters: {
      level(label) {
        return { level: label };
      },
    },
    redact: {
      paths: options.redactPaths || REDACT_PATHS,
      censor: '[REDACTED]',
    },
    serializers: {
      err: serializeError,
      error: serializeError,
    },
    hooks: {
      logMethod(args, method) {
        const scrubbed = args.map((arg) => (typeof arg === 'string' ? scrubString(arg) : arg));
        return method.apply(this, /** @type {[unknown, string?, ...unknown[]]} */ (scrubbed));
      },
    },
  };

  return destination ? pino(pinoOptions, destination) : pino(pinoOptions);
}

const defaultLoggerLevel =
  process.env.LOG_LEVEL ?? (process.env.NODE_TEST_CONTEXT ? 'silent' : undefined);

export const logger = createLogger(defaultLoggerLevel ? { level: defaultLoggerLevel } : undefined);
