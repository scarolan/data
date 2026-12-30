// Thread summarization: fetch a Slack thread, render it as a name-resolved
// transcript, and ask the chat backend for a one-shot briefing. Deliberately
// bypasses convoStore — a summary is a stateless command, and stuffing a whole
// thread transcript into the invoking user's history would both pollute their
// context and blow the history budget.
//
// Slack client and chat adapter are injected (see CLAUDE.md "Adding a function
// that calls an external API") so tests can fake both.

import { logger } from './logger.js';
import { metrics } from './metrics.js';

/** @typedef {import('./types.js').ChatAdapter} ChatAdapter */
/** @typedef {import('./types.js').ChatMessage} ChatMessage */
/** @typedef {import('./types.js').DeltaHandler} DeltaHandler */
/** @typedef {import('./types.js').HandledReply} HandledReply */
/** @typedef {import('./types.js').SlackSummaryClient} SlackSummaryClient */
/** @typedef {import('./types.js').SlackThreadMessage} SlackThreadMessage */

// Retain at most this many of the most recent messages in the thread.
const MAX_THREAD_MESSAGES = 200;
// Bound Slack pagination so pathological mega-threads cannot stall a turn.
const MAX_THREAD_PAGES = 5;

// Cap the transcript so a giant thread can't blow the local model's context
// window. Keeps the most recent content — endings carry decisions/action items.
const MAX_TRANSCRIPT_CHARS = 12000;

export const NOTHING_TO_SUMMARIZE_TEXT =
  'There does not appear to be any discussion in this thread for me to summarize. Perhaps you could invoke me again once the conversation has progressed.';

/**
 * @param {string} transcript
 * @param {{ truncated?: boolean }} [options]
 * @returns {string}
 */
export function buildSummaryPrompt(transcript, { truncated = false } = {}) {
  const truncationNote = truncated
    ? ' (the transcript below was truncated; only the most recent portion is shown)'
    : '';
  return [
    `A crew member has asked you to summarize the following Slack thread${truncationNote}.`,
    'Provide a concise briefing of the discussion: the main topic, the key points and any decisions reached, and outstanding action items with their owners, if any.',
    'Use short paragraphs. Do not invent details that are not present in the transcript.',
    '',
    '--- THREAD TRANSCRIPT ---',
    transcript,
    '--- END TRANSCRIPT ---',
  ].join('\n');
}

// Resolve a Slack user id to a human-readable name, with a per-call cache so a
// long thread costs one users.info per distinct participant. Falls back to the
// raw id if the lookup fails — a summary with an occasional <U123> beats a
// failed summary.
/**
 * @param {SlackSummaryClient} client
 * @param {{ botUserId?: string, botName?: string }} options
 * @returns {(userId: string | undefined) => Promise<string>}
 */
function makeNameResolver(client, { botUserId, botName }) {
  /** @type {Map<string, string>} */
  const cache = new Map();
  return async function nameFor(userId) {
    if (!userId) return 'unknown';
    if (botUserId && userId === botUserId) return botName || 'Data';
    const cached = cache.get(userId);
    if (cached !== undefined) return cached;
    let name = userId;
    try {
      const info = await client.users.info({ user: userId });
      name = info?.user?.profile?.display_name || info?.user?.real_name || userId;
    } catch (err) {
      logger.warn({ err, userId }, 'users.info failed during thread name resolution');
    }
    cache.set(userId, name);
    return name;
  };
}

// Render fetched thread messages as "Name: text" lines. Skips the triggering
// mention itself (it's the request, not the discussion), messages with no
// text, and channel-event noise. Inline <@U123> mentions are resolved to
// @Name so the model reads names, not ids.
/**
 * @param {SlackThreadMessage[]} messages
 * @param {{ triggerTs?: string, nameFor: (userId: string | undefined) => Promise<string> }} options
 * @returns {Promise<string[]>}
 */
async function buildTranscript(messages, { triggerTs, nameFor }) {
  const lines = [];
  for (const m of messages) {
    if (m.ts === triggerTs) continue;
    if (m.subtype && m.subtype !== 'bot_message' && m.subtype !== 'file_share') continue;
    const text = (m.text || '').trim();
    if (!text) continue;
    const author = await nameFor(m.user || m.bot_id);
    let rendered = text;
    for (const match of text.matchAll(/<@([A-Z0-9]+)(?:\|[^>]*)?>/g)) {
      const token = match[0];
      const mentionUserId = match[1];
      rendered = rendered.replaceAll(token, `@${await nameFor(mentionUserId)}`);
    }
    lines.push(`${author}: ${rendered}`);
  }
  return lines;
}

/**
 * Fetch up to MAX_THREAD_PAGES pages from conversations.replies (which Slack
 * returns oldest-first) and keep the most recent MAX_THREAD_MESSAGES messages.
 * @param {SlackSummaryClient} client
 * @param {string} channel
 * @param {string} threadTs
 * @returns {Promise<{ messages: SlackThreadMessage[], truncated: boolean }>}
 */
async function fetchThreadMessages(client, channel, threadTs) {
  /** @type {SlackThreadMessage[]} */
  const allMessages = [];
  /** @type {string | undefined} */
  let cursor;
  let truncated = false;

  for (let page = 0; page < MAX_THREAD_PAGES; page += 1) {
    const res = await client.conversations.replies({
      channel,
      ts: threadTs,
      limit: MAX_THREAD_MESSAGES,
      ...(cursor ? { cursor } : {}),
    });
    if (res?.messages?.length) allMessages.push(...res.messages);
    const nextCursor = res?.response_metadata?.next_cursor;
    if (!res?.has_more) break;
    if (!nextCursor || page + 1 >= MAX_THREAD_PAGES) {
      truncated = true;
      break;
    }
    cursor = nextCursor;
  }

  if (allMessages.length > MAX_THREAD_MESSAGES) {
    return { messages: allMessages.slice(-MAX_THREAD_MESSAGES), truncated: true };
  }
  return { messages: allMessages, truncated };
}

/**
 * Trim a transcript to at most MAX_TRANSCRIPT_CHARS from the end, preferring a
 * newline boundary so the kept portion doesn't start mid-line.
 * @param {string} transcript
 * @returns {{ text: string, truncated: boolean }}
 */
function trimTranscript(transcript) {
  if (transcript.length <= MAX_TRANSCRIPT_CHARS) {
    return { text: transcript, truncated: false };
  }
  const startIdx = transcript.length - MAX_TRANSCRIPT_CHARS;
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
 * @param {{
 *   client: SlackSummaryClient,
 *   chat: ChatAdapter,
 *   channel: string,
 *   threadTs: string,
 *   triggerTs?: string,
 *   botUserId?: string,
 *   botName?: string,
 *   onDelta?: DeltaHandler,
 * }} params
 * @returns {Promise<HandledReply>}
 */
export async function summarizeThread({
  client,
  chat,
  channel,
  threadTs,
  triggerTs,
  botUserId,
  botName,
  onDelta,
}) {
  const startedAt = Date.now();
  let status = 'ok';
  try {
    const fetched = await fetchThreadMessages(client, channel, threadTs);
    const nameFor = makeNameResolver(client, { botUserId, botName });
    const lines = await buildTranscript(fetched.messages, { triggerTs, nameFor });

    if (!lines.length) {
      status = 'nothing';
      return { text: NOTHING_TO_SUMMARIZE_TEXT, streamed: false };
    }

    const trimmed = trimTranscript(lines.join('\n'));
    const transcript = trimmed.text;
    const truncated = fetched.truncated || trimmed.truncated;

    logger.info(
      {
        channel,
        threadTs,
        messageCount: lines.length,
        transcriptChars: transcript.length,
        truncated,
      },
      'Summarizing Slack thread'
    );

    /** @type {ChatMessage[]} */
    const messages = [{ role: 'user', content: buildSummaryPrompt(transcript, { truncated }) }];
    const streaming = typeof onDelta === 'function' && typeof chat.chatStream === 'function';
    const result =
      streaming && chat.chatStream
        ? await chat.chatStream({ messages, onDelta })
        : await chat.chat({ messages });
    const text = (result.text || '').trim();

    if (!text) {
      status = 'empty';
      return {
        text: 'I apologize, but I was unable to formulate a summary of this thread.',
        streamed: false,
      };
    }
    return { text, streamed: streaming };
  } catch (err) {
    status = 'error';
    throw err;
  } finally {
    metrics.incCounter(
      'data_thread_summaries_total',
      { status },
      1,
      'Total thread summarization requests by status.'
    );
    metrics.observeDuration(
      'data_thread_summary_duration_seconds',
      (Date.now() - startedAt) / 1000,
      'End-to-end duration of thread summarization requests in seconds.'
    );
  }
}
