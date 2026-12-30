// Dependency factory. Production calls buildDeps() with no args during start().
// Tests pass overrides for any clients they want to fake.

import pkg from '@slack/bolt';
const { App } = pkg;
import { GoogleGenAI } from '@google/genai';
import Keyv from 'keyv';
import KeyvRedis from '@keyv/redis';

import { makeOllamaChat, makeGeminiChat } from './chat-backends.js';
import { logger, scrubUrl } from './logger.js';
import { CircuitBreaker } from './resilience.js';
import { createMemoryTriviaStore } from './trivia.js';

/** @typedef {import('./types.js').AppDeps} AppDeps */
/** @typedef {import('./types.js').ChatMessage} ChatMessage */
/** @typedef {import('./types.js').ConvoStore} ConvoStore */
/** @typedef {import('./types.js').DepsOverrides} DepsOverrides */
/** @typedef {import('./types.js').GeminiClientLike} GeminiClientLike */

const DEFAULT_OLLAMA_MODEL = 'gemma4:26b-a4b-it-qat';
const DEFAULT_OLLAMA_HOST = 'http://localhost:11434';
const DEFAULT_GEMINI_CHAT_MODEL = 'gemini-3-flash-latest';
const DEFAULT_GEMINI_IMAGE_MODEL = 'gemini-3.1-flash-image';
const DEFAULT_CHAT_BACKEND = 'ollama';

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @param {(code?: number) => void} [exit]
 * @returns {void}
 */
export function validateRequiredEnv(env = process.env, exit = process.exit) {
  const required = ['SLACK_BOT_TOKEN', 'SLACK_APP_TOKEN', 'SLACK_BOT_USER_NAME'];
  const backend = (env.CHAT_BACKEND || DEFAULT_CHAT_BACKEND).toLowerCase();
  if (backend === 'gemini') required.push('GEMINI_API_KEY');
  const missing = required.filter((k) => !env[k]);
  if (missing.length) {
    logger.error(
      { missing },
      'Missing required environment variables; please set them (see .env.example) and restart the process.'
    );
    exit(1);
    return;
  }
  if (backend !== 'gemini' && !env.GEMINI_API_KEY) {
    logger.warn(
      'GEMINI_API_KEY is not set; chat will work with Ollama, but /image will be unavailable.'
    );
  }
}

/**
 * @param {number | undefined} overridePort
 * @param {NodeJS.ProcessEnv} env
 * @returns {number | undefined}
 */
function parseHealthPort(overridePort, env) {
  const candidate = overridePort ?? (env.HEALTH_PORT ? parseInt(env.HEALTH_PORT, 10) : undefined);
  return candidate !== undefined && !Number.isNaN(candidate) ? candidate : undefined;
}

/**
 * Parse a positive integer env var with a safe default fallback.
 * @param {string | undefined} raw
 * @param {number} fallback
 * @returns {number}
 */
function parsePositiveInt(raw, fallback) {
  if (!raw) return fallback;
  const parsed = parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * @param {{
 *   env: NodeJS.ProcessEnv,
 *   geminiClient: GeminiClientLike | null,
 *   systemMessage: string,
 * }} params
 */
function createChatBackend({ env, geminiClient, systemMessage }) {
  const backend = (env.CHAT_BACKEND || DEFAULT_CHAT_BACKEND).toLowerCase();
  const retryOptions = { maxRetries: 2, baseDelayMs: 250 };
  const timeoutMs = parsePositiveInt(env.LLM_TIMEOUT_MS, 60_000);

  if (backend === 'gemini') {
    const model = env.GEMINI_CHAT_MODEL || DEFAULT_GEMINI_CHAT_MODEL;
    logger.info({ backend: 'gemini', model }, 'Chat backend configured');
    return makeGeminiChat({ client: geminiClient, model, systemMessage, retryOptions, timeoutMs });
  }
  if (backend === 'ollama') {
    const host = env.OLLAMA_HOST || DEFAULT_OLLAMA_HOST;
    const model = env.OLLAMA_MODEL || DEFAULT_OLLAMA_MODEL;
    logger.info({ backend: 'ollama', host: scrubUrl(host), model }, 'Chat backend configured');
    return makeOllamaChat({ host, model, systemMessage, retryOptions, timeoutMs });
  }
  throw new Error(
    `Unknown CHAT_BACKEND="${backend}". Supported values: "ollama" (default), "gemini".`
  );
}

/**
 * @param {DepsOverrides} [overrides]
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {AppDeps}
 */
export function buildDeps(overrides = {}, env = process.env) {
  const systemMessage =
    env.BOT_PERSONALITY ||
    `You are a Soong type Android named ${env.SLACK_BOT_USER_NAME}. You are a member of the crew of the USS Enterprise. You are a member of the science division. You respond to all inquiries in character as if you were Lieutenant Commander Data from Star Trek: The Next Generation. Reply only with spoken dialogue. Do not include third-person narration, stage directions, or parenthetical descriptions of your actions, expressions, or movements.`;

  const redisUrl = env.REDIS_URL || 'redis://localhost:6379';
  const memoryTtlHours = overrides.memoryTtlHours ?? parsePositiveInt(env.MEMORY_TTL_HOURS, 24);
  const memoryTtlMs = Math.max(60_000, memoryTtlHours * 60 * 60 * 1000);
  const geminiImageModel = env.GEMINI_IMAGE_MODEL || DEFAULT_GEMINI_IMAGE_MODEL;

  const app =
    overrides.app ||
    new App({
      token: env.SLACK_BOT_TOKEN,
      socketMode: true,
      appToken: env.SLACK_APP_TOKEN,
    });

  /** @type {ConvoStore | undefined} */
  let convoStore = overrides.convoStore;
  /** @type {import('./types.js').KeyValueStore | undefined} */
  let triviaStore = overrides.triviaStore;
  if (!convoStore) {
    const store = new KeyvRedis(redisUrl);
    /** @type {Keyv<ChatMessage[]>} */
    const keyv = new Keyv({ store, namespace: 'data-slackbot', ttl: memoryTtlMs });
    convoStore = keyv;
    if (!triviaStore) {
      triviaStore = new Keyv({ store, namespace: 'data-trivia' });
    }
    logger.info(
      { redisUrl: scrubUrl(redisUrl), memoryTtlHours },
      'Keyv/Redis configured for conversation history'
    );
  }
  if (!triviaStore) {
    triviaStore = createMemoryTriviaStore();
  }

  /** @type {GeminiClientLike | null} */
  const geminiClient =
    overrides.geminiClient !== undefined
      ? overrides.geminiClient
      : env.GEMINI_API_KEY
        ? new GoogleGenAI({ apiKey: env.GEMINI_API_KEY })
        : null;

  const chat = overrides.chat || createChatBackend({ env, geminiClient, systemMessage });
  const healthPort = parseHealthPort(overrides.healthPort, env);

  return {
    app,
    chat,
    convoStore,
    triviaStore,
    geminiClient,
    geminiImageModel,
    imageBreaker: overrides.imageBreaker || new CircuitBreaker({ name: 'gemini-image' }),
    botName: env.SLACK_BOT_USER_NAME,
    botToken: env.SLACK_BOT_TOKEN,
    // Stream chat replies into Slack as they generate (chat.startStream et al).
    // On by default; set STREAM_REPLIES=false to post whole replies like before.
    streamReplies: overrides.streamReplies ?? env.STREAM_REPLIES !== 'false',
    memoryTtlHours,
    ...(healthPort !== undefined ? { healthPort } : {}),
  };
}
