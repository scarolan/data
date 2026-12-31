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
import {
  buildTranscriptLines,
  fetchThreadMessages,
  makeNameResolver,
  trimTranscript,
} from './thread.js';

/** @typedef {import('./types.js').ChatAdapter} ChatAdapter */
/** @typedef {import('./types.js').ChatMessage} ChatMessage */
/** @typedef {import('./types.js').DeltaHandler} DeltaHandler */
/** @typedef {import('./types.js').HandledReply} HandledReply */
/** @typedef {import('./types.js').SlackSummaryClient} SlackSummaryClient */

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
    const fetched = await fetchThreadMessages(client, channel, threadTs, {
      maxMessages: MAX_THREAD_MESSAGES,
      maxPages: MAX_THREAD_PAGES,
    });
    const nameFor = makeNameResolver(client, { botUserId, botName });
    const lines = await buildTranscriptLines(fetched.messages, { triggerTs, nameFor });

    if (!lines.length) {
      status = 'nothing';
      return { text: NOTHING_TO_SUMMARIZE_TEXT, streamed: false };
    }

    const trimmed = trimTranscript(lines.join('\n'), MAX_TRANSCRIPT_CHARS);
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
