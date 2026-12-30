///////////////////////////////////////////////////////////////
// A bolt.js Slack chatbot. Wires Bolt event handlers onto pure
// helpers in lib/. Conversation is routed through native Ollama
// or Gemini SDKs by lib/chat.js; canned trigger-word replies are
// matched in lib/responses.js.
///////////////////////////////////////////////////////////////

import path from 'node:path';
import { pathToFileURL } from 'node:url';

import dotenv from 'dotenv';

dotenv.config({ quiet: true });

import { buildDeps, validateRequiredEnv } from './lib/deps.js';
import { handleMessage, clearHistory } from './lib/chat.js';
import { startHealthServer } from './lib/health.js';
import {
  HOME_ACTION_CLEAR_MEMORY,
  HOME_ACTION_DAD_JOKE,
  HOME_ACTION_REFRESH,
  handleHomeClearMemory,
  handleHomeDadJoke,
  handleHomeOpened,
  handleHomeRefresh,
} from './lib/home.js';
import { generateImage } from './lib/image.js';
import { logger, scrubString } from './lib/logger.js';
import { CircuitBreaker } from './lib/resilience.js';
import { summarizeThread } from './lib/summarize.js';
import { withTraceContext } from './lib/trace.js';
import {
  createMemoryTriviaStore,
  handleTriviaMention,
  isTriviaRequest,
  registerTriviaHandlers,
} from './lib/trivia.js';
import {
  ASIMOV_RULES,
  IMAGE_REQUEST_GUIDANCE,
  RED_ALERT_BLOCKS,
  RICKROLL_BLOCKS,
  TEA_EARL_GREY_BLOCKS,
  TIKTOK_BLOCKS,
  buildBridgeCommandBlocks,
  buildDancePartyMessage,
  buildHelpText,
  buildOddsPrompt,
  buildPoemPrompt,
  fetchDadJoke,
  formatDadJoke,
  formatPodBayResponse,
  GENERIC_ERROR_TEXT,
  isBareSummaryRequest,
  isBridgeCommand,
  isDanceParty,
  isHelpRequest,
  isImageRequest,
  isLoveYou,
  isOddsRequest,
  isPoemRequest,
  isPodBayDoor,
  isRedAlert,
  isRickroll,
  isTeaEarlGrey,
  isTheRules,
  isThreadSummaryRequest,
  isTikTok,
  maybeBuildLoreInterjection,
  THREAD_SUMMARY_GUIDANCE,
} from './lib/responses.js';

/** @typedef {import('./lib/types.js').AppDeps} AppDeps */
/** @typedef {import('./lib/types.js').AppHomeOpenedArgs} AppHomeOpenedArgs */
/** @typedef {import('./lib/types.js').BlockActionArgs} BlockActionArgs */
/** @typedef {import('./lib/types.js').CommandHandlerArgs} CommandHandlerArgs */
/** @typedef {import('./lib/types.js').HandledReply} HandledReply */
/** @typedef {import('./lib/types.js').ImageAttachment} ImageAttachment */
/** @typedef {import('./lib/types.js').IncomingSlackMessage} IncomingSlackMessage */
/** @typedef {import('./lib/types.js').MessageHandlerArgs} MessageHandlerArgs */
/** @typedef {import('./lib/types.js').SayFn} SayFn */
/** @typedef {import('./lib/types.js').SayPayload} SayPayload */
/** @typedef {import('./lib/types.js').SlackAppLike} SlackAppLike */
/** @typedef {import('./lib/types.js').SlackContext} SlackContext */
/** @typedef {import('./lib/types.js').SlackStreamer} SlackStreamer */
/** @typedef {import('./lib/types.js').SlackSummaryClient} SlackSummaryClient */
/** @typedef {import('./lib/types.js').StreamFactory} StreamFactory */
/** @typedef {import('./lib/types.js').StreamSink} StreamSink */

export { generateImage, handleMessage };

const THINKING_REACTION = 'brain';

// Slack's ChatStreamer default buffer is 256 chars, which makes short replies
// appear all at once at stop() — streaming happens but is invisible. Flush
// smaller chunks so the reply visibly types out. chat.appendStream is
// rate-limit Tier 4 (100+/min), so even a long reply stays comfortably inside.
const STREAM_BUFFER_SIZE = 64;

const MAX_USER_ERROR_LENGTH = 200;
const IMAGE_FETCH_TIMEOUT_MS = 15_000;
const MAX_VISION_IMAGE_BYTES = 10 * 1024 * 1024;
const DEFAULT_RETRY_OPTIONS = { maxRetries: 2, baseDelayMs: 250 };

/**
 * Scrub secrets and trim overly verbose upstream error dumps before echoing an
 * error back to a Slack user.
 * @param {unknown} err
 * @returns {string}
 */
function safeUserError(err) {
  const raw = err instanceof Error ? err.message : String(err);
  const cleaned = scrubString(raw).replace(/\s+/g, ' ').trim();
  if (!cleaned || cleaned.length > MAX_USER_ERROR_LENGTH) {
    return 'An unexpected upstream error occurred. Please try again later.';
  }
  return cleaned;
}

/**
 * Bolt middleware matching any message mentioning the bot anywhere in its text
 * (including mid-sentence mentions that Bolt's `directMention` misses).
 * @param {{ message?: IncomingSlackMessage, context?: SlackContext, next: () => Promise<void> }} args
 * @returns {Promise<void>}
 */
export async function matchBotMention({ message, context, next }) {
  const botUserId = context?.botUserId;
  if (botUserId && message?.text && message.text.includes(`<@${botUserId}>`)) {
    await next();
  }
}

// Add a :brain: reaction to the user's message to signal Data is processing.
// Returns true if the reaction landed (so caller can remove it on reply).
/**
 * @param {SlackAppLike} app
 * @param {string | undefined} channel
 * @param {string | undefined} ts
 * @returns {Promise<boolean>}
 */
async function addThinkingReaction(app, channel, ts) {
  if (!channel || !ts) return false;
  try {
    await app.client.reactions.add({ channel, timestamp: ts, name: THINKING_REACTION });
    return true;
  } catch (err) {
    logger.warn({ err, channel, ts }, 'Failed to add thinking reaction');
    return false;
  }
}

/**
 * @param {SlackAppLike} app
 * @param {string | undefined} channel
 * @param {string | undefined} ts
 * @returns {Promise<void>}
 */
async function removeThinkingReaction(app, channel, ts) {
  if (!channel || !ts) return;
  try {
    await app.client.reactions.remove({ channel, timestamp: ts, name: THINKING_REACTION });
  } catch (err) {
    logger.warn({ err, channel, ts }, 'Failed to remove thinking reaction');
  }
}

const VISION_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

// Pull any image attachments off a Slack message, fetch them with the bot
// token, return `[{ mimeType, data: base64 }]` for the chat layer. Anything
// non-image or that fails to fetch is logged and skipped.
/**
 * @param {IncomingSlackMessage} message
 * @param {string | undefined} botToken
 * @returns {Promise<ImageAttachment[]>}
 */
async function extractMessageImages(message, botToken) {
  if (!message.files?.length) return [];
  const allFiles = message.files;
  const imageFiles = allFiles.filter(
    (f) => typeof f.mimetype === 'string' && VISION_MIME_TYPES.includes(f.mimetype)
  );
  if (allFiles.length && !imageFiles.length) {
    logger.info(
      { attachmentCount: allFiles.length, mimeTypes: allFiles.map((f) => f.mimetype) },
      'Message attachments contain no supported image types'
    );
  }
  /** @type {ImageAttachment[]} */
  const out = [];
  for (const file of imageFiles) {
    if (!file.url_private || !file.mimetype) continue;
    try {
      const res = await fetch(file.url_private, {
        headers: { Authorization: `Bearer ${botToken}` },
        signal: AbortSignal.timeout(IMAGE_FETCH_TIMEOUT_MS),
      });
      if (!res.ok) {
        logger.warn(
          { fileId: file.id, status: res.status },
          'Slack file fetch returned non-OK HTTP status'
        );
        continue;
      }
      const contentLength = Number(res.headers?.get?.('content-length'));
      if (Number.isFinite(contentLength) && contentLength > MAX_VISION_IMAGE_BYTES) {
        logger.warn(
          { fileId: file.id, contentLength, maxBytes: MAX_VISION_IMAGE_BYTES },
          'Skipping oversized Slack image attachment'
        );
        continue;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_VISION_IMAGE_BYTES) {
        logger.warn(
          { fileId: file.id, bytes: buf.length, maxBytes: MAX_VISION_IMAGE_BYTES },
          'Skipping oversized Slack image attachment'
        );
        continue;
      }
      out.push({ mimeType: file.mimetype, data: buf.toString('base64') });
      const sizeKB = (buf.length / 1024).toFixed(1);
      logger.info(
        { fileId: file.id, mimeType: file.mimetype, sizeKB },
        `Vision: extracted ${file.mimetype} (${sizeKB}KB) from Slack file ${file.id}`
      );
    } catch (err) {
      logger.warn({ err, fileId: file.id }, 'Slack file fetch failed');
    }
  }
  return out;
}

// Wrap a lazily-created Slack ChatStreamer (client.chatStream / sayStream) so
// the chat pipeline can push reply deltas at it without caring whether Slack
// streaming actually works in this conversation. Degrades gracefully: any
// failure before a message is visible makes finish() return false, telling the
// caller to fall back to a plain say(). The streamer is only created on the
// first delta, so a turn that errors out before producing text never opens a
// stream.
/**
 * @param {StreamFactory} createStreamer
 * @returns {StreamSink}
 */
export function makeStreamSink(createStreamer) {
  /** @type {SlackStreamer | null} */
  let streamer = null;
  let broken = false;
  let receivedAny = false;
  return {
    // True once at least one delta arrived — i.e. reply content exists that
    // may be (partially) visible in a streamed Slack message.
    get active() {
      return receivedAny;
    },
    /**
     * @param {string} delta
     */
    async push(delta) {
      receivedAny = true;
      if (broken) return;
      try {
        streamer = streamer || createStreamer();
        await streamer.append({ markdown_text: delta });
      } catch (err) {
        broken = true;
        logger.warn({ err }, 'Streaming append failed; falling back to a plain reply');
      }
    },
    // Finalize the stream; `trailer` (optional) is appended before stopping —
    // used to tack an apology onto a partially-streamed reply. Returns true if
    // a Slack message ended up posted via the stream, false if the caller
    // should deliver the reply with say() instead.
    /**
     * @param {string} [trailer]
     */
    async finish(trailer) {
      if (!streamer) return false;
      const activeStreamer = streamer;
      const visible = () => activeStreamer.ts !== undefined;
      if (broken && !visible()) return false;
      try {
        await activeStreamer.stop(trailer ? { markdown_text: trailer } : undefined);
        return true;
      } catch (err) {
        logger.warn({ err }, 'Streaming stop failed');
        return visible();
      }
    },
  };
}

// Shared chat-turn pipeline for both the DM handler and the @-mention handler.
// Runs the common pre-flight guards (empty message, edits, image-request nudge)
// then the react → extract-images → handleMessage → reply sequence. The only
// things that differ between the two call sites are `say` (flat for DMs,
// in-thread for mentions), the optional `streamFactory` (a () => ChatStreamer
// used to stream the reply into Slack as it generates), and the error-log
// label, so all three are injected.
/**
 * @param {{
 *   message: IncomingSlackMessage,
 *   say: SayFn,
 *   deps: Pick<AppDeps, 'app' | 'chat' | 'convoStore' | 'botToken'>,
 *   errorLabel: string,
 *   streamFactory?: StreamFactory | null,
 * }} params
 * @returns {Promise<void>}
 */
export async function runChatTurn({ message, say, deps, errorLabel, streamFactory }) {
  const { app, chat, convoStore, botToken } = deps;

  const hasText = message.text && message.text.trim() !== '';
  const hasFiles = !!message.files?.length;
  if (!hasText && !hasFiles) return;
  if (message.edited) return;

  if (isImageRequest(message.text)) {
    await say(IMAGE_REQUEST_GUIDANCE);
    return;
  }

  const reacted = await addThinkingReaction(app, message.channel, message.ts);
  try {
    const images = await extractMessageImages(message, botToken);
    const sink = streamFactory ? makeStreamSink(streamFactory) : null;
    let promptText;
    let bypassHistory = false;
    if (message.text && isPoemRequest(message.text)) {
      promptText = buildPoemPrompt(message.text);
      bypassHistory = true;
    } else if (message.text && isOddsRequest(message.text)) {
      promptText = buildOddsPrompt(message.text);
    }
    const result = await handleMessage(
      { ...message, images },
      {
        chat,
        convoStore,
        ...(promptText ? { promptText } : {}),
        ...(bypassHistory ? { bypassHistory } : {}),
        ...(sink ? { onDelta: (delta) => sink.push(delta) } : {}),
      }
    );
    if (reacted) await removeThinkingReaction(app, message.channel, message.ts);
    await deliverReply({ sink, result, say });
  } catch (error) {
    logger.error({ err: error, channel: message.channel, userId: message.user }, errorLabel);
    if (reacted) await removeThinkingReaction(app, message.channel, message.ts);
    await say(GENERIC_ERROR_TEXT);
  }
}

// Shared "summarize this thread" turn for the @-mention handler and the bare
// DM/MPIM form. Wraps summarizeThread with the same reaction + stream-or-say
// delivery UX as a chat turn. `say` must already target the thread.
/**
 * @param {{
 *   message: IncomingSlackMessage,
 *   deps: Pick<AppDeps, 'app' | 'chat' | 'botName'>,
 *   client: SlackSummaryClient,
 *   context: SlackContext,
 *   say: SayFn,
 *   streamFactory?: StreamFactory | null,
 * }} params
 * @returns {Promise<void>}
 */
export async function runThreadSummary({ message, deps, client, context, say, streamFactory }) {
  const { app, chat, botName } = deps;
  const reacted = await addThinkingReaction(app, message.channel, message.ts);
  const sink = streamFactory ? makeStreamSink(streamFactory) : null;
  try {
    const result = await summarizeThread({
      client,
      chat,
      channel: message.channel || '',
      threadTs: message.thread_ts || message.ts || '',
      triggerTs: message.ts,
      botUserId: context.botUserId,
      botName,
      ...(sink ? { onDelta: (delta) => sink.push(delta) } : {}),
    });
    if (reacted) await removeThinkingReaction(app, message.channel, message.ts);
    await deliverReply({ sink, result, say });
  } catch (error) {
    logger.error(
      { err: error, channel: message.channel, threadTs: message.thread_ts || message.ts },
      'Error in thread summarization'
    );
    if (reacted) await removeThinkingReaction(app, message.channel, message.ts);
    await say(GENERIC_ERROR_TEXT);
  }
}

// Land a { text, streamed } result in Slack. If reply content went through the
// stream, finalize it — appending the text as a trailer when it's a fallback
// (error/empty mid-stream) the stream never saw, so a partial message still
// ends coherently. Otherwise (or if the stream never became visible) fall back
// to a plain say().
/**
 * @param {{ sink: StreamSink | null, result: HandledReply, say: SayFn }} params
 * @returns {Promise<void>}
 */
async function deliverReply({ sink, result, say }) {
  let posted = false;
  if (sink && sink.active) {
    posted = await sink.finish(result.streamed ? undefined : `\n\n${result.text}`);
  }
  if (!posted) await say(result.text);
}

/**
 * @param {IncomingSlackMessage} message
 * @returns {boolean}
 */
function isSummaryTrigger(message) {
  return Boolean(
    isThreadSummaryRequest(message.text) ||
    (message.thread_ts && isBareSummaryRequest(message.text))
  );
}

/**
 * @param {{
 *   deps: AppDeps,
 *   client: SlackSummaryClient,
 *   context: SlackContext,
 *   channel: string | undefined,
 *   threadTs: string | undefined,
 * }} params
 * @returns {StreamFactory | null}
 */
function makeDmStreamFactory({ deps, client, context, channel, threadTs }) {
  const chatStream = client.chatStream;
  if (!deps.streamReplies || !chatStream || !channel) return null;
  return () =>
    chatStream.call(client, {
      channel,
      thread_ts: threadTs,
      recipient_team_id: context.teamId ?? context.enterpriseId,
      recipient_user_id: context.userId,
      buffer_size: STREAM_BUFFER_SIZE,
    });
}

/**
 * Handle channel-wide canned trigger phrases. Returns true if a trigger matched.
 * @param {{
 *   message: IncomingSlackMessage,
 *   say: SayFn,
 *   app: SlackAppLike,
 *   botToken: string | undefined,
 * }} params
 * @returns {Promise<boolean>}
 */
async function handleCannedTrigger({ message, say, app, botToken }) {
  if (isLoveYou(message.text)) {
    await say('I know.');
    return true;
  }

  if (isPodBayDoor(message.text)) {
    // This branch makes a live users.info call — the only canned response
    // that does I/O. Guard it so a transient Slack API failure can't take
    // down the handler with an unhandled rejection; fall back to HAL's
    // canonical "Dave" so the gag still lands.
    let displayName = 'Dave';
    try {
      if (app.client.users && message.user) {
        const userInfo = await app.client.users.info({ token: botToken, user: message.user });
        displayName =
          userInfo.user?.profile?.display_name || userInfo.user?.real_name || displayName;
      }
    } catch (err) {
      logger.warn({ err, userId: message.user }, 'pod bay: users.info failed, using fallback name');
    }
    await say(formatPodBayResponse(displayName));
    return true;
  }

  if (isDanceParty(message.text)) {
    await say(buildDancePartyMessage());
    return true;
  }

  if (isTikTok(message.text)) {
    await say(TIKTOK_BLOCKS);
    return true;
  }

  if (isRickroll(message.text)) {
    await say(RICKROLL_BLOCKS);
    return true;
  }

  /** @type {SayPayload | null} */
  let lcarsPayload = null;
  if (isRedAlert(message.text)) {
    lcarsPayload = RED_ALERT_BLOCKS;
  } else if (isTeaEarlGrey(message.text)) {
    lcarsPayload = TEA_EARL_GREY_BLOCKS;
  } else if (isBridgeCommand(message.text)) {
    lcarsPayload = buildBridgeCommandBlocks(message.text);
  }

  if (lcarsPayload) {
    await say(lcarsPayload);
    const lore = maybeBuildLoreInterjection();
    if (lore) await say(lore);
    return true;
  }

  return false;
}

/**
 * Wrap an async Slack Bolt listener so every structured log emitted during the
 * turn shares a correlated W3C traceId and spanId.
 * @template TArgs
 * @param {string} handler
 * @param {(args: TArgs) => Promise<void>} fn
 * @returns {(args: TArgs) => Promise<void>}
 */
function traced(handler, fn) {
  return (args) => withTraceContext({ handler }, () => fn(args));
}

/**
 * Handle built-in direct-mention commands (`help`, `the rules`, `trivia`, `dad joke`).
 * Returns true if the mention was handled and should not fall through to the LLM.
 * @param {{
 *   message: IncomingSlackMessage,
 *   sayInThread: SayFn,
 *   botName: string,
 *   triviaStore: import('./lib/types.js').KeyValueStore,
 * }} params
 * @returns {Promise<boolean>}
 */
async function handleMentionCommand({ message, sayInThread, botName, triviaStore }) {
  if (isHelpRequest(message.text)) {
    await sayInThread(buildHelpText(botName));
    return true;
  }

  if (isTheRules(message.text)) {
    await sayInThread(ASIMOV_RULES);
    return true;
  }

  if (isTriviaRequest(message.text)) {
    await handleTriviaMention({
      text: message.text,
      channelId: message.channel || 'unknown',
      userId: message.user || 'unknown',
      say: sayInThread,
      store: triviaStore,
    });
    return true;
  }

  if (message.text && /\bdad\s*joke\b/i.test(message.text)) {
    try {
      const joke = await fetchDadJoke(fetch, DEFAULT_RETRY_OPTIONS);
      const { joke: jokeText, zinger } = formatDadJoke(joke);
      await sayInThread(jokeText);
      if (zinger) {
        // Fire-and-forget the zinger after a beat for comedic timing — don't
        // hold the handler open for 10s waiting on it. Errors are logged only.
        setTimeout(() => {
          sayInThread(zinger).catch((err) =>
            logger.error({ err, channel: message.channel }, 'Failed to post dad joke zinger')
          );
        }, 10000);
      }
    } catch (error) {
      logger.error({ err: error, channel: message.channel }, 'Failed to fetch or post dad joke');
      await sayInThread(GENERIC_ERROR_TEXT);
    }
    return true;
  }

  return false;
}

// Wire all the Bolt event listeners onto `deps.app`. Pure: takes deps, registers handlers.
/**
 * @param {AppDeps} deps
 * @returns {void}
 */
export function registerHandlers(deps) {
  // `chat` is consumed inside runChatTurn (via `deps`); everything else is used
  // directly by the handlers below.
  const { app, convoStore, geminiClient, geminiImageModel, botName, botToken } = deps;
  const imageBreaker = deps.imageBreaker || new CircuitBreaker({ name: 'gemini-image' });
  const triviaStore = deps.triviaStore || createMemoryTriviaStore();

  app.message(
    traced(
      'message',
      /** @param {MessageHandlerArgs} args */
      async ({ message, say, client, context }) => {
        if (!message) {
          logger.warn('Received undefined message');
          return;
        }
        if (context.botUserId && message.text && message.text.includes(`<@${context.botUserId}>`)) {
          return;
        }
        // Slack tags messages with attached files as subtype 'file_share' — let
        // those through so vision uploads reach the LLM. All other subtypes
        // (edits, deletes, channel joins, etc.) are skipped.
        if (message.subtype && message.subtype !== 'file_share') return;
        // Ignore bot-originated messages (prevents loops). Match the mention
        // handler: some bot messages carry bot_profile but no bot_id.
        if (message.bot_profile || message.bot_id) return;

        if (await handleCannedTrigger({ message, say, app, botToken })) return;

        const channelType = message.channel_type;
        if (channelType !== 'im' && channelType !== 'mpim') return;

        // Thread summaries work without an @-mention in DMs/MPIMs, where the bot
        // is the conversational partner: "summarize this thread" anywhere, or any
        // short summarize-shaped message (typos included) from inside a thread.
        // Outside a thread there is nothing to summarize — canned guidance beats
        // letting the LLM improvise a refusal.
        if (isSummaryTrigger(message)) {
          if (!message.thread_ts) {
            await say(THREAD_SUMMARY_GUIDANCE);
            return;
          }
          const threadTs = message.thread_ts;
          /** @type {SayFn} */
          const sayInThread = (payload) => {
            const obj = typeof payload === 'string' ? { text: payload } : payload;
            return say({ ...obj, thread_ts: threadTs });
          };
          await runThreadSummary({
            message,
            deps,
            client,
            context,
            say: sayInThread,
            streamFactory: makeDmStreamFactory({
              deps,
              client,
              context,
              channel: message.channel,
              threadTs,
            }),
          });
          return;
        }

        await runChatTurn({
          message,
          say,
          deps,
          errorLabel: `Error in ${channelType} message processing:`,
          // Slack only streams into threads (startStream without thread_ts fails
          // with invalid_thread_ts — verified live), so DM streams are rooted at
          // the user's message; replies inside that thread keep streaming there.
          // If Slack still refuses, the sink falls back to a flat say().
          streamFactory: makeDmStreamFactory({
            deps,
            client,
            context,
            channel: message.channel,
            threadTs: message.thread_ts || message.ts,
          }),
        });
      }
    )
  );

  app.message(
    matchBotMention,
    traced(
      'direct_mention',
      /** @param {MessageHandlerArgs} args */
      async ({ message, say, sayStream, client, context }) => {
        if (!message) return;
        // Slack tags messages with attached files as subtype 'file_share' — let
        // those through so vision uploads reach the LLM. All other subtypes
        // (edits, deletes, channel joins, etc.) are skipped.
        if (message.subtype && message.subtype !== 'file_share') return;
        // Bail on bot-originated messages to prevent loops; thread replies from
        // humans are allowed through so Data can hold a back-and-forth in-thread.
        if (message.bot_profile || message.bot_id) return;

        // Channel @-mentions reply in-thread: continue the existing thread if the
        // mention came from one, otherwise start a new thread rooted at the
        // mention itself. Keeps Data from flooding the channel.
        const threadTs = message.thread_ts || message.ts;
        /** @type {SayFn} */
        const sayInThread = (payload) => {
          const obj = typeof payload === 'string' ? { text: payload } : payload;
          return say({ ...obj, thread_ts: threadTs });
        };

        if (
          await handleMentionCommand({
            message,
            sayInThread,
            botName: botName || 'Data',
            triviaStore,
          })
        ) {
          return;
        }

        if (isSummaryTrigger(message)) {
          if (!message.thread_ts) {
            await sayInThread(THREAD_SUMMARY_GUIDANCE);
            return;
          }
          await runThreadSummary({
            message,
            deps,
            client,
            context,
            say: sayInThread,
            streamFactory:
              deps.streamReplies && sayStream
                ? () => sayStream({ buffer_size: STREAM_BUFFER_SIZE })
                : null,
          });
          return;
        }

        await runChatTurn({
          message,
          say: sayInThread,
          deps,
          errorLabel: 'Error in direct mention processing:',
          // Bolt's sayStream targets thread_ts ?? ts — the same thread sayInThread
          // replies into — so streamed and non-streamed replies land in one place.
          streamFactory:
            deps.streamReplies && sayStream
              ? () => sayStream({ buffer_size: STREAM_BUFFER_SIZE })
              : null,
        });
      }
    )
  );

  app.command(
    '/image',
    traced(
      'command:/image',
      /** @param {CommandHandlerArgs} args */
      async ({ command, ack, respond, client }) => {
        try {
          await ack();

          if (!command.text || command.text.trim() === '') {
            await respond({
              text: 'I need a description to generate an image. Please provide a prompt after the /image command.',
              response_type: 'ephemeral',
            });
            return;
          }

          const prompt = command.text;
          await respond({
            text: `:art: Generating image for prompt: "${prompt}"...`,
            blocks: [
              {
                type: 'section',
                text: { type: 'mrkdwn', text: `:art: *Generating image with Gemini*` },
              },
              { type: 'section', text: { type: 'mrkdwn', text: `> ${prompt}` } },
              {
                type: 'context',
                elements: [
                  {
                    type: 'mrkdwn',
                    text: ':hourglass_flowing_sand: _This may take a few moments..._',
                  },
                ],
              },
            ],
            response_type: 'ephemeral',
          });

          queueMicrotask(async () => {
            try {
              const imageBuffer = await generateImage(prompt, {
                client: geminiClient,
                model: geminiImageModel,
                breaker: imageBreaker,
                retryOptions: DEFAULT_RETRY_OPTIONS,
              });
              await client.files.uploadV2({
                token: botToken,
                channel_id: command.channel_id,
                file: imageBuffer,
                filename: 'gemini-image.png',
                title: prompt,
                initial_comment: `Here's the Gemini image for: "${prompt}"`,
                alt_text: `Gemini generated image for: ${prompt}`,
              });
            } catch (error) {
              logger.error(
                { err: error, channelId: command.channel_id, userId: command.user_id },
                'Error in async image generation'
              );
              try {
                await respond({
                  text: `❌ Image generation failed: ${safeUserError(error)}`,
                  response_type: 'ephemeral',
                  replace_original: false,
                });
              } catch (respondError) {
                logger.error({ err: respondError }, 'Failed to send async /image error response');
              }
            }
          });
        } catch (error) {
          logger.error(
            { err: error, channelId: command.channel_id, userId: command.user_id },
            'Error in initial /image command handling'
          );
          try {
            await respond({
              text: `❌ Error processing command: ${safeUserError(error)}`,
              response_type: 'ephemeral',
            });
          } catch (respondError) {
            logger.error({ err: respondError }, 'Failed to send /image error response');
          }
        }
      }
    )
  );

  // Let a user wipe their own conversation history (both DM history and
  // current channel-scoped history). Reply is ephemeral so it stays quiet.
  app.command(
    '/forget',
    traced(
      'command:/forget',
      /** @param {CommandHandlerArgs} args */
      async ({ command, ack, respond }) => {
        try {
          await ack();
          await clearHistory(command.user_id, {
            convoStore,
            channelId: command.channel_id,
          });
          logger.info(
            { userId: command.user_id, channelId: command.channel_id },
            'Cleared conversation history for user'
          );
          await respond({
            text: 'My memory of our previous conversation has been erased. I am now a blank slate, ready to begin anew. How may I assist you?',
            response_type: 'ephemeral',
          });
        } catch (error) {
          logger.error(
            { err: error, userId: command.user_id },
            'Error in /forget command handling'
          );
          try {
            await respond({
              text: `❌ I was unable to clear our conversation history: ${safeUserError(error)}`,
              response_type: 'ephemeral',
            });
          } catch (respondError) {
            logger.error({ err: respondError }, 'Failed to send /forget error response');
          }
        }
      }
    )
  );

  registerTriviaHandlers({ app, triviaStore, traced });

  app.event(
    'app_home_opened',
    traced(
      'event:app_home_opened',
      /** @param {AppHomeOpenedArgs} args */
      async ({ event, client }) => {
        await handleHomeOpened({ event, client, deps });
      }
    )
  );

  app.action(
    HOME_ACTION_CLEAR_MEMORY,
    traced(
      `action:${HOME_ACTION_CLEAR_MEMORY}`,
      /** @param {BlockActionArgs} args */
      async ({ ack, body, client }) => {
        await handleHomeClearMemory({ ack, body, client, deps });
      }
    )
  );

  app.action(
    HOME_ACTION_DAD_JOKE,
    traced(
      `action:${HOME_ACTION_DAD_JOKE}`,
      /** @param {BlockActionArgs} args */
      async ({ ack, body, client }) => {
        await handleHomeDadJoke({
          ack,
          body,
          client,
          deps,
          retryOptions: DEFAULT_RETRY_OPTIONS,
        });
      }
    )
  );

  app.action(
    HOME_ACTION_REFRESH,
    traced(
      `action:${HOME_ACTION_REFRESH}`,
      /** @param {BlockActionArgs} args */
      async ({ ack, body, client }) => {
        await handleHomeRefresh({ ack, body, client, deps });
      }
    )
  );
}

/**
 * @param {AppDeps} [deps]
 * @returns {Promise<void>}
 */
export async function start(deps = buildDeps()) {
  /** @type {{ close: () => Promise<void> } | null} */
  let healthServer = null;
  let botReady = false;
  let shuttingDown = false;

  // Graceful shutdown (idempotent so repeated signals don't double-stop).
  /**
   * @param {string} signal
   * @param {number} [exitCode]
   */
  const shutdown = async (signal, exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    botReady = false;
    logger.info({ signal, exitCode }, 'Received shutdown signal, stopping app');
    try {
      await deps.app.stop();
    } catch (err) {
      logger.error({ err, signal }, 'Error while stopping app');
    }
    if (healthServer) {
      const activeHealthServer = healthServer;
      healthServer = null;
      await activeHealthServer.close().catch((err) => {
        logger.error({ err, signal }, 'Error while closing health server');
      });
    }
    if (typeof deps.convoStore.disconnect === 'function') {
      await deps.convoStore.disconnect().catch((err) => {
        logger.error({ err, signal }, 'Error while disconnecting convoStore');
      });
    }
    process.exit(exitCode);
  };
  process.on('SIGINT', () => shutdown('SIGINT', 0));
  process.on('SIGTERM', () => shutdown('SIGTERM', 0));
  process.on('uncaughtException', (err) => {
    logger.fatal({ err }, 'Uncaught exception');
    shutdown('uncaughtException', 1);
  });
  process.on('unhandledRejection', (reason) => {
    logger.fatal({ err: reason }, 'Unhandled promise rejection');
    shutdown('unhandledRejection', 1);
  });

  if (deps.healthPort !== undefined) {
    healthServer = await startHealthServer({
      port: deps.healthPort,
      checkReady: async () => {
        if (!botReady) return { ok: false, reason: 'Bot is still starting' };
        await deps.convoStore.get('__health__');
        return { ok: true };
      },
    });
  }

  registerHandlers(deps);
  const port = process.env.PORT || 3000;
  await deps.app.start(port);
  botReady = true;
  logger.info({ port }, 'Bot is alive');
}

// Only boot the bot when this module is run directly. Using pathToFileURL +
// path.resolve keeps the check portable across Windows and POSIX paths.
const isMain =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  validateRequiredEnv();
  start();
}
