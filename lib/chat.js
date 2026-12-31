// Backend-agnostic chat orchestration. `chat` is one of the adapters from
// lib/chat-backends.js; conversation history lives in `convoStore` (Keyv in
// prod, in-memory shim in tests) keyed by Slack user id.
//
// Return shape: { text, streamed }.

import { summarizeAttachedFiles } from './files.js';
import { GENERIC_ERROR_TEXT } from './responses.js';
import { logger } from './logger.js';
import { metrics } from './metrics.js';
import { isContentPolicyError } from './resilience.js';

/** @typedef {import('./types.js').ChatAdapter} ChatAdapter */
/** @typedef {import('./types.js').ChatMessage} ChatMessage */
/** @typedef {import('./types.js').ConvoStore} ConvoStore */
/** @typedef {import('./types.js').DeltaHandler} DeltaHandler */
/** @typedef {import('./types.js').HandledReply} HandledReply */
/** @typedef {import('./types.js').IncomingSlackMessage} IncomingSlackMessage */

const DEFAULT_HISTORY_LIMIT = 20;

/**
 * Isolate public/private channel history from DM history so private DM context
 * never leaks into shared channels.
 * @param {string} userId
 * @param {string | undefined} [channelId]
 * @param {string | undefined} [channelType]
 * @returns {string}
 */
function convoKey(userId, channelId, channelType) {
  if (channelId && channelType && channelType !== 'im' && channelType !== 'mpim') {
    return `convo:${userId}:channel:${channelId}`;
  }
  return `convo:${userId}`;
}

// Per-user write serialization. handleMessage does a read-modify-write on a
// user's history (get → chat → set); two messages arriving close together from
// the same user would otherwise both read the same base history and the second
// set() would clobber the first turn ("Data forgot what I just said"). Chain
// each user's turns through a promise so they apply in order — later turns also
// see earlier ones in context. In-process only, which is sufficient: the bot
// runs as a single process. The map self-cleans once a user goes idle.
// NOTE: this lock does NOT hold across processes — going multi-replica needs a
// Redis-level lock instead. See GitHub issue #33.
/** @type {Map<string, Promise<void>>} */
const userLocks = new Map();

/**
 * @template T
 * @param {string} key
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
function withUserLock(key, fn) {
  const prev = userLocks.get(key) || Promise.resolve();
  const run = prev.then(fn, fn); // run after prev settles, either way
  const tail = run.then(
    () => {},
    () => {}
  );
  userLocks.set(key, tail);
  tail.then(() => {
    if (userLocks.get(key) === tail) userLocks.delete(key);
  });
  return run;
}

// Wipe a single user's stored conversation history. Serialized through
// withUserLock so /forget cannot race with an in-flight handleMessage write.
// When channelId is supplied, clears both the channel-scoped history and the
// user's DM history.
/**
 * @param {string | undefined} userId
 * @param {{ convoStore: ConvoStore, channelId?: string }} deps
 * @returns {Promise<boolean>}
 */
export async function clearHistory(userId, { convoStore, channelId }) {
  if (!userId) return false;
  const dmKey = convoKey(userId);
  await withUserLock(dmKey, () => convoStore.delete(dmKey));
  if (channelId) {
    const channelKey = convoKey(userId, channelId, 'channel');
    await withUserLock(channelKey, () => convoStore.delete(channelKey));
  }
  return true;
}

/**
 * Return the number of stored conversation turns (user + assistant pairs)
 * currently held in convoStore for a user (DM by default, or channel-scoped
 * when channelId and channelType are supplied).
 * @param {string | undefined} userId
 * @param {{ convoStore: ConvoStore, channelId?: string, channelType?: string }} deps
 * @returns {Promise<number>}
 */
export async function getHistoryTurnCount(userId, { convoStore, channelId, channelType }) {
  if (!userId) return 0;
  const history = (await convoStore.get(convoKey(userId, channelId, channelType))) || [];
  return Math.floor(history.length / 2);
}

// Optional streaming: pass `onDelta(chunk)` and, if the adapter implements
// `chatStream`, reply text is pushed through it incrementally as well. The
// returned `streamed` flag means "the full reply was already delivered via
// onDelta" — it is false whenever the returned text is a fallback (error or
// empty reply), so the caller knows that text has NOT reached the stream.
/**
 * @param {IncomingSlackMessage} message
 * @param {{
 *   chat: ChatAdapter,
 *   convoStore: ConvoStore,
 *   historyLimit?: number,
 *   onDelta?: DeltaHandler,
 *   promptText?: string,
 *   bypassHistory?: boolean,
 * }} deps
 * @returns {Promise<HandledReply>}
 */
export async function handleMessage(
  message,
  {
    chat,
    convoStore,
    historyLimit = DEFAULT_HISTORY_LIMIT,
    onDelta,
    promptText,
    bypassHistory = false,
  }
) {
  const text = message.text || '';
  const images = message.images || [];
  const textFiles = message.textFiles || [];
  const effectivePrompt = promptText || text;
  if (!effectivePrompt && !images.length) {
    return {
      text: 'I apologize, but I cannot process an empty message. How may I assist you?',
      streamed: false,
    };
  }

  const key = convoKey(message.user || 'unknown', message.channel, message.channel_type);
  /** @type {ChatMessage} */
  const userTurn = { role: 'user', content: effectivePrompt };
  if (images.length) userTurn.images = images;

  /** @returns {Promise<HandledReply>} */
  const runTurn = async () => {
    const startedAt = Date.now();
    const history = bypassHistory ? [] : (await convoStore.get(key)) || [];
    const streaming = typeof onDelta === 'function' && typeof chat.chatStream === 'function';
    let status = 'ok';
    try {
      const messages = [...history, userTurn];
      const result =
        streaming && chat.chatStream
          ? await chat.chatStream({ messages, onDelta })
          : await chat.chat({ messages });
      const reply = result.text || '';

      // An empty reply (e.g. the model emitted only tokenizer artifacts that the
      // adapter stripped) must not be persisted or posted: a blank assistant turn
      // pollutes history, and say('') is rejected by Slack (no_text) which would
      // surface as a bogus "technical difficulties" error. Bail with a real reply.
      if (!reply.trim()) {
        status = 'empty';
        logger.warn(
          { userId: message.user || 'unknown' },
          'Chat backend returned an empty reply; not persisting the turn.'
        );
        return {
          text: 'I apologize, but I was unable to formulate a response. Could you please rephrase your request?',
          streamed: false,
        };
      }

      if (!bypassHistory) {
        // Persist only the text portion of the user turn (or a compact filename
        // placeholder for file-only uploads) — image bytes and full file bodies
        // are large and Slack file URLs expire.
        const persistedContent = text || summarizeAttachedFiles(textFiles);
        /** @type {ChatMessage} */
        const persistedUserTurn = { role: 'user', content: persistedContent };
        /** @type {ChatMessage} */
        const assistantTurn = { role: 'assistant', content: reply };
        const nextHistory = [...history, persistedUserTurn, assistantTurn].slice(-historyLimit);
        await convoStore.set(key, nextHistory);
      }

      return { text: reply, streamed: streaming };
    } catch (error) {
      logger.error({ err: error, userId: message.user || 'unknown' }, 'Error in handleMessage');
      if (isContentPolicyError(error)) {
        status = 'content_error';
        return {
          text: 'I apologize, but I encountered an issue processing your message. Could you please rephrase your request?',
          streamed: false,
        };
      }
      status = 'error';
      return { text: GENERIC_ERROR_TEXT, streamed: false };
    } finally {
      metrics.incCounter(
        'data_chat_turns_total',
        { status },
        1,
        'Total chat turns handled by status.'
      );
      metrics.observeDuration(
        'data_chat_duration_seconds',
        (Date.now() - startedAt) / 1000,
        'End-to-end duration of handled chat turns in seconds.'
      );
    }
  };

  // Serialize stateful read-modify-writes so concurrent turns from the same user
  // don't race on history (see withUserLock). Stateless turns skip convoStore.
  return bypassHistory ? runTurn() : withUserLock(key, runTurn);
}
