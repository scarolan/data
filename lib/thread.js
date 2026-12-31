// Shared Slack thread transcript and multi-user conversational context helpers.
// Used by both lib/summarize.js (one-shot thread briefings) and app.js
// (thread-aware @Data conversations in channels and group DMs).
//
// Slack client is injected so unit tests can mock conversations.replies and
// users.info without network access or credentials.

import { appendTextFilesToPrompt } from './files.js';
import { logger } from './logger.js';
import { metrics } from './metrics.js';

/** @typedef {import('./types.js').ImageAttachment} ImageAttachment */
/** @typedef {import('./types.js').IncomingSlackMessage} IncomingSlackMessage */
/** @typedef {import('./types.js').SlackContext} SlackContext */
/** @typedef {import('./types.js').SlackSummaryClient} SlackSummaryClient */
/** @typedef {import('./types.js').SlackThreadMessage} SlackThreadMessage */
/** @typedef {import('./types.js').TextFileAttachment} TextFileAttachment */
/** @typedef {import('./types.js').ThreadContext} ThreadContext */

const DEFAULT_THREAD_PAGE_LIMIT = 200;
const DEFAULT_THREAD_MAX_PAGES = 5;
const DEFAULT_CONTEXT_MAX_MESSAGES = 50;
const DEFAULT_CONTEXT_MAX_CHARS = 8000;

/**
 * Resolve a Slack user id to a human-readable name, with a per-call cache so a
 * long thread costs one users.info per distinct participant. Falls back to the
 * raw id if the lookup fails so partial metadata never breaks a turn.
 * @param {SlackSummaryClient} client
 * @param {{ botUserId?: string, botName?: string }} [options]
 * @returns {(userId: string | undefined) => Promise<string>}
 */
export function makeNameResolver(client, { botUserId, botName } = {}) {
  /** @type {Map<string, string>} */
  const cache = new Map();
  return async function nameFor(userId) {
    if (!userId) return 'unknown';
    if (botUserId && userId === botUserId) return botName || 'Data';
    const cached = cache.get(userId);
    if (cached !== undefined) return cached;
    let name = userId;
    try {
      if (client.users?.info) {
        const info = await client.users.info({ user: userId });
        name = info?.user?.profile?.display_name || info?.user?.real_name || userId;
      }
    } catch (err) {
      logger.warn({ err, userId }, 'users.info failed during thread name resolution');
    }
    cache.set(userId, name);
    return name;
  };
}

/**
 * Replace inline `<@U123>` / `<@U123|label>` Slack mentions with `@Name`.
 * @param {string} text
 * @param {(userId: string | undefined) => Promise<string>} nameFor
 * @returns {Promise<string>}
 */
async function resolveMentions(text, nameFor) {
  let rendered = text;
  for (const match of text.matchAll(/<@([A-Z0-9]+)(?:\|[^>]*)?>/g)) {
    const token = match[0];
    const mentionUserId = match[1];
    rendered = rendered.replaceAll(token, `@${await nameFor(mentionUserId)}`);
  }
  return rendered;
}

/**
 * @param {string | undefined} msgTs
 * @param {string | undefined} triggerTs
 * @param {boolean} excludeAfterTrigger
 * @returns {boolean}
 */
function shouldSkipByTimestamp(msgTs, triggerTs, excludeAfterTrigger) {
  if (!triggerTs || !msgTs) return false;
  if (msgTs === triggerTs) return true;
  if (!excludeAfterTrigger) return false;
  const msgNum = Number(msgTs);
  const triggerNum = Number(triggerTs);
  return Number.isFinite(msgNum) && Number.isFinite(triggerNum) && msgNum >= triggerNum;
}

/**
 * @param {SlackThreadMessage} message
 * @returns {boolean}
 */
function isRenderableThreadMessage(message) {
  if (message.subtype && message.subtype !== 'bot_message' && message.subtype !== 'file_share') {
    return false;
  }
  return Boolean((message.text || '').trim());
}

/**
 * @param {SlackThreadMessage} message
 * @param {(userId: string | undefined) => Promise<string>} nameFor
 * @returns {Promise<string>}
 */
async function resolveAuthor(message, nameFor) {
  if (message.user) return nameFor(message.user);
  if (message.bot_profile?.name) return message.bot_profile.name;
  if (message.username) return message.username;
  return nameFor(message.bot_id);
}

/**
 * Render fetched thread messages as `Name: text` lines. Skips the triggering
 * mention itself (and optionally messages after it), empty messages, and
 * channel-event noise. Inline `<@U123>` mentions are resolved to `@Name`.
 * @param {SlackThreadMessage[]} messages
 * @param {{
 *   triggerTs?: string,
 *   excludeAfterTrigger?: boolean,
 *   nameFor: (userId: string | undefined) => Promise<string>,
 * }} options
 * @returns {Promise<string[]>}
 */
export async function buildTranscriptLines(
  messages,
  { triggerTs, excludeAfterTrigger = false, nameFor }
) {
  /** @type {string[]} */
  const lines = [];
  for (const m of messages) {
    if (shouldSkipByTimestamp(m.ts, triggerTs, excludeAfterTrigger)) continue;
    if (!isRenderableThreadMessage(m)) continue;
    const text = (m.text || '').trim();
    const author = await resolveAuthor(m, nameFor);
    const rendered = await resolveMentions(text, nameFor);
    lines.push(`${author}: ${rendered}`);
  }
  return lines;
}

/**
 * Fetch up to `maxPages` pages from `conversations.replies` (oldest-first).
 * When `maxMessages` is given, retains at most the most recent `maxMessages`.
 * @param {SlackSummaryClient} client
 * @param {string} channel
 * @param {string} threadTs
 * @param {{ maxMessages?: number, maxPages?: number, pageLimit?: number }} [options]
 * @returns {Promise<{ messages: SlackThreadMessage[], truncated: boolean }>}
 */
export async function fetchThreadMessages(
  client,
  channel,
  threadTs,
  { maxMessages, maxPages = DEFAULT_THREAD_MAX_PAGES, pageLimit = DEFAULT_THREAD_PAGE_LIMIT } = {}
) {
  /** @type {SlackThreadMessage[]} */
  const allMessages = [];
  /** @type {string | undefined} */
  let cursor;
  let truncated = false;

  for (let page = 0; page < maxPages; page += 1) {
    const res = await client.conversations.replies({
      channel,
      ts: threadTs,
      limit: pageLimit,
      ...(cursor ? { cursor } : {}),
    });
    if (res?.messages?.length) allMessages.push(...res.messages);
    const nextCursor = res?.response_metadata?.next_cursor;
    if (!res?.has_more) break;
    if (!nextCursor || page + 1 >= maxPages) {
      truncated = true;
      break;
    }
    cursor = nextCursor;
  }

  if (maxMessages !== undefined && allMessages.length > maxMessages) {
    return { messages: allMessages.slice(-maxMessages), truncated: true };
  }
  return { messages: allMessages, truncated };
}

/**
 * Trim a transcript to at most `maxChars` from the end, preferring a newline
 * boundary so the kept portion does not start mid-line.
 * @param {string} transcript
 * @param {number} maxChars
 * @returns {{ text: string, truncated: boolean }}
 */
export function trimTranscript(transcript, maxChars) {
  if (transcript.length <= maxChars) {
    return { text: transcript, truncated: false };
  }
  const startIdx = transcript.length - maxChars;
  const tail = transcript.slice(startIdx);
  if (transcript[startIdx - 1] !== '\n') {
    const firstNewline = tail.indexOf('\n');
    if (firstNewline !== -1 && firstNewline < tail.length - 1) {
      return { text: tail.slice(firstNewline + 1), truncated: true };
    }
  }
  return { text: tail, truncated: true };
}

/**
 * Whether an incoming Slack message belongs to a multi-user thread that should
 * load shared thread context instead of per-user convoStore history.
 * Preserves existing 1:1 DM (`im`) and top-level mention behavior.
 * @param {IncomingSlackMessage} message
 * @returns {boolean}
 */
export function shouldUseThreadContext(message) {
  return Boolean(
    message.thread_ts &&
    message.channel &&
    message.channel_type !== 'im' &&
    message.thread_ts !== message.ts
  );
}

/**
 * Build a multi-user thread context prompt that gives the model the recent
 * thread transcript alongside the triggering participant's latest message.
 * @param {{
 *   transcript: string,
 *   truncated?: boolean,
 *   speakerName?: string,
 *   currentMessage: string,
 *   hasImages?: boolean,
 * }} params
 * @returns {string}
 */
export function buildThreadContextPrompt({
  transcript,
  truncated = false,
  speakerName,
  currentMessage,
  hasImages = false,
}) {
  const truncationNote = truncated
    ? ' (older messages were omitted; only the most recent portion of the thread is shown)'
    : '';
  const speaker = speakerName || 'a crew member';
  const body = currentMessage.trim() || (hasImages ? '(attached an image)' : '');
  return [
    `You are participating in a multi-user Slack thread${truncationNote}. Here are the recent messages in the thread for context:`,
    '',
    '--- THREAD CONTEXT ---',
    transcript,
    '--- END THREAD CONTEXT ---',
    '',
    `Respond directly to the latest message below from ${speaker}. Use the thread context to track what each participant said, address participants by name when helpful, and do not prefix your reply with your own name.`,
    '',
    `${speaker}: ${body}`,
  ].join('\n');
}

/**
 * Fetch bounded, name-resolved prior messages from a Slack thread for a chat
 * turn. Excludes the triggering message and any messages posted after it so
 * simultaneous multi-user mentions stay causally consistent.
 * @param {{
 *   client: SlackSummaryClient,
 *   channel: string,
 *   threadTs: string,
 *   triggerTs?: string,
 *   triggerUserId?: string,
 *   botUserId?: string,
 *   botName?: string,
 *   maxMessages?: number,
 *   maxPages?: number,
 *   maxChars?: number,
 * }} params
 * @returns {Promise<ThreadContext>}
 */
export async function fetchThreadContext({
  client,
  channel,
  threadTs,
  triggerTs,
  triggerUserId,
  botUserId,
  botName,
  maxMessages = DEFAULT_CONTEXT_MAX_MESSAGES,
  maxPages = DEFAULT_THREAD_MAX_PAGES,
  maxChars = DEFAULT_CONTEXT_MAX_CHARS,
}) {
  const startedAt = Date.now();
  let status = 'ok';
  try {
    const fetched = await fetchThreadMessages(client, channel, threadTs, { maxPages });

    let eligible = fetched.messages.filter(
      (m) => !shouldSkipByTimestamp(m.ts, triggerTs, true) && isRenderableThreadMessage(m)
    );
    let messageTruncated = false;
    if (eligible.length > maxMessages) {
      eligible = eligible.slice(-maxMessages);
      messageTruncated = true;
    }

    const nameFor = makeNameResolver(client, { botUserId, botName });
    /** @param {string} text */
    const resolveText = (text) => resolveMentions(text, nameFor);
    const lines = await buildTranscriptLines(eligible, { nameFor });
    const speakerName = await nameFor(triggerUserId);

    if (!lines.length) {
      status = 'empty';
      return {
        transcript: '',
        truncated: false,
        messageCount: 0,
        speakerName,
        resolveText,
      };
    }

    const trimmed = trimTranscript(lines.join('\n'), maxChars);
    const truncated = fetched.truncated || messageTruncated || trimmed.truncated;

    logger.info(
      {
        channel,
        threadTs,
        messageCount: lines.length,
        transcriptChars: trimmed.text.length,
        truncated,
      },
      'Loaded Slack thread context for chat turn'
    );

    return {
      transcript: trimmed.text,
      truncated,
      messageCount: lines.length,
      speakerName,
      resolveText,
    };
  } catch (err) {
    status = 'error';
    throw err;
  } finally {
    metrics.incCounter(
      'data_thread_context_total',
      { status },
      1,
      'Total thread context fetches by status.'
    );
    metrics.observeDuration(
      'data_thread_context_duration_seconds',
      (Date.now() - startedAt) / 1000,
      'End-to-end duration of thread context fetches in seconds.'
    );
  }
}

/**
 * Attempt to load bounded multi-user thread context for a chat turn, returning
 * null if the message is not in a multi-user thread, has no prior messages, or
 * if the Slack fetch fails.
 * @param {{
 *   message: IncomingSlackMessage,
 *   client?: SlackSummaryClient,
 *   context?: SlackContext,
 *   botName?: string,
 * }} params
 * @returns {Promise<ThreadContext | null>}
 */
async function tryLoadThreadContext({ message, client, context, botName }) {
  if (!shouldUseThreadContext(message) || !client?.conversations?.replies) return null;
  try {
    const fetched = await fetchThreadContext({
      client,
      channel: message.channel || '',
      threadTs: message.thread_ts || '',
      triggerTs: message.ts,
      triggerUserId: message.user,
      botUserId: context?.botUserId,
      botName,
    });
    return fetched.transcript ? fetched : null;
  } catch (err) {
    logger.warn(
      { err, channel: message.channel, threadTs: message.thread_ts },
      'Failed to fetch thread context; continuing without prior thread messages'
    );
    return null;
  }
}

/**
 * Resolve prompt framing and history-bypass behavior for a chat turn. When the
 * message is inside a multi-user channel or MPIM thread, loads bounded prior
 * thread messages and wraps the current turn without polluting personal
 * convoStore history. Gracefully falls back if Slack thread fetch fails.
 * @param {{
 *   message: IncomingSlackMessage,
 *   images: ImageAttachment[],
 *   textFiles?: TextFileAttachment[],
 *   client?: SlackSummaryClient,
 *   context?: SlackContext,
 *   botName?: string,
 *   buildSpecialPrompt?: (text: string) => { promptText?: string, bypassHistory: boolean },
 * }} params
 * @returns {Promise<{ promptText?: string, bypassHistory: boolean }>}
 */
export async function resolveThreadTurn({
  message,
  images,
  textFiles = [],
  client,
  context,
  botName,
  buildSpecialPrompt,
}) {
  const threadContext = await tryLoadThreadContext({ message, client, context, botName });

  let specialInput = message.text || '';
  if (threadContext && specialInput) {
    const withoutBot = context?.botUserId
      ? specialInput.replaceAll(`<@${context.botUserId}>`, '')
      : specialInput;
    specialInput = await threadContext.resolveText(withoutBot);
  }

  const special =
    specialInput && buildSpecialPrompt
      ? buildSpecialPrompt(specialInput)
      : { bypassHistory: false };

  if (!threadContext) {
    if (!textFiles.length) return special;
    return {
      promptText: appendTextFilesToPrompt(special.promptText || message.text || '', textFiles),
      bypassHistory: special.bypassHistory,
    };
  }

  const baseMessage = special.promptText || (await threadContext.resolveText(message.text || ''));
  const currentMessage = appendTextFilesToPrompt(baseMessage, textFiles);
  return {
    promptText: buildThreadContextPrompt({
      transcript: threadContext.transcript,
      truncated: threadContext.truncated,
      speakerName: threadContext.speakerName,
      currentMessage,
      hasImages: images.length > 0,
    }),
    bypassHistory: true,
  };
}
