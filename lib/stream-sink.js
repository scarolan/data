// Streaming sinks that adapt Slack delivery mechanisms to a uniform StreamSink
// interface (`{ active, push(delta), finish(trailer) }`).
//
// - makeStreamSink: wraps Slack's native ChatStreamer (chat.startStream /
//   appendStream / stopStream), which requires a thread_ts (channels, MPIMs,
//   and explicit DM threads).
// - makeFlatStreamSink: emulates live streaming for top-level 1:1 DMs using
//   chat.postMessage + throttled chat.update so replies stay flat instead of
//   spawning a thread per message.

import { logger } from './logger.js';

/** @typedef {import('./types.js').SlackChatClient} SlackChatClient */
/** @typedef {import('./types.js').SlackStreamer} SlackStreamer */
/** @typedef {import('./types.js').StreamFactory} StreamFactory */
/** @typedef {import('./types.js').StreamSink} StreamSink */

const FLAT_STREAM_MIN_INITIAL_CHARS = 64;
const FLAT_STREAM_MIN_INITIAL_DELAY_MS = 250;
const FLAT_STREAM_UPDATE_INTERVAL_MS = 450;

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

/**
 * Create a StreamSink that posts a flat Slack message via `chat.postMessage`
 * and streams subsequent deltas via throttled `chat.update` calls.
 *
 * Short, fast replies that finish before the initial threshold post once via
 * `chat.postMessage` with no `(edited)` marker. Longer replies post once the
 * buffer reaches `minInitialChars` or `minInitialDelayMs` has elapsed, then
 * update at most once every `updateIntervalMs` until `finish()`.
 *
 * @param {{
 *   chat: SlackChatClient,
 *   channel: string,
 *   minInitialChars?: number,
 *   minInitialDelayMs?: number,
 *   updateIntervalMs?: number,
 *   now?: () => number,
 * }} options
 * @returns {StreamSink}
 */
export function makeFlatStreamSink({
  chat,
  channel,
  minInitialChars = FLAT_STREAM_MIN_INITIAL_CHARS,
  minInitialDelayMs = FLAT_STREAM_MIN_INITIAL_DELAY_MS,
  updateIntervalMs = FLAT_STREAM_UPDATE_INTERVAL_MS,
  now = () => Date.now(),
}) {
  let buffer = '';
  let lastSentText = '';
  /** @type {string | undefined} */
  let messageTs;
  let postedChannel = channel;
  /** @type {number | undefined} */
  let firstDeltaAt;
  let lastFlushAt = 0;
  let broken = false;
  let receivedAny = false;

  async function postInitial() {
    const res = await chat.postMessage({ channel, text: buffer });
    if (!res?.ts) {
      throw new Error('chat.postMessage did not return a message ts');
    }
    messageTs = res.ts;
    postedChannel = res.channel || channel;
    lastSentText = buffer;
    lastFlushAt = now();
  }

  async function updateMessage() {
    if (!messageTs || buffer === lastSentText) return;
    await chat.update({ channel: postedChannel, ts: messageTs, text: buffer });
    lastSentText = buffer;
    lastFlushAt = now();
  }

  return {
    get active() {
      return receivedAny;
    },

    /** @param {string} delta */
    async push(delta) {
      receivedAny = true;
      buffer += delta;
      if (broken || !buffer.trim()) return;

      const currentTime = now();
      if (firstDeltaAt === undefined) firstDeltaAt = currentTime;

      try {
        if (!messageTs) {
          const ready =
            buffer.length >= minInitialChars || currentTime - firstDeltaAt >= minInitialDelayMs;
          if (!ready) return;
          await postInitial();
          return;
        }
        if (currentTime - lastFlushAt >= updateIntervalMs && buffer !== lastSentText) {
          await updateMessage();
        }
      } catch (err) {
        broken = true;
        logger.warn({ err, channel }, 'Flat DM stream update failed; deferring to fallback');
      }
    },

    /** @param {string} [trailer] */
    async finish(trailer) {
      if (!receivedAny) return false;

      // Nothing was posted yet and the turn failed mid-stream: let the caller
      // post a clean fallback via say() rather than publishing a partial fragment.
      if (!messageTs && trailer) return false;

      if (trailer) buffer += trailer;

      if (!messageTs) {
        if (broken || !buffer.trim()) return false;
        try {
          await postInitial();
          return true;
        } catch (err) {
          logger.warn({ err, channel }, 'Flat DM stream initial post failed');
          return false;
        }
      }

      if (buffer === lastSentText) return true;
      try {
        await updateMessage();
        return true;
      } catch (err) {
        logger.warn({ err, channel, ts: messageTs }, 'Flat DM stream final update failed');
        // A message is already visible in Slack; returning false would cause the
        // caller to double-post via say().
        return true;
      }
    },
  };
}
