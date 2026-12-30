import test from 'node:test';
import assert from 'node:assert';

import { makeFlatStreamSink } from '../lib/stream-sink.js';

/**
 * @typedef {{ channel: string, text: string, thread_ts?: string }} PostCall
 * @typedef {{ channel: string, ts: string, text: string }} UpdateCall
 */

/**
 * @param {{
 *   postThrows?: boolean,
 *   postReturnsNoTs?: boolean,
 *   resolvedChannel?: string,
 *   updateThrowsOnCall?: number,
 *   updateAlwaysThrows?: boolean,
 * }} [options]
 */
function makeFakeChatClient({
  postThrows = false,
  postReturnsNoTs = false,
  resolvedChannel,
  updateThrowsOnCall = 0,
  updateAlwaysThrows = false,
} = {}) {
  /** @type {PostCall[]} */
  const posts = [];
  /** @type {UpdateCall[]} */
  const updates = [];
  let updateCount = 0;

  return {
    posts,
    updates,
    /** @param {PostCall} args */
    async postMessage(args) {
      posts.push(args);
      if (postThrows) throw new Error('post_failed');
      if (postReturnsNoTs) return {};
      return { ts: '500.001', channel: resolvedChannel || args.channel };
    },
    /** @param {UpdateCall} args */
    async update(args) {
      updateCount += 1;
      updates.push(args);
      if (updateAlwaysThrows || (updateThrowsOnCall > 0 && updateCount === updateThrowsOnCall)) {
        throw new Error('update_failed');
      }
      return { ok: true, ts: args.ts };
    },
  };
}

test('makeFlatStreamSink is inactive and performs no calls when no deltas arrive', async () => {
  const chat = makeFakeChatClient();
  const sink = makeFlatStreamSink({ chat, channel: 'D1' });

  assert.strictEqual(sink.active, false);
  assert.strictEqual(await sink.finish(), false);
  assert.strictEqual(chat.posts.length, 0);
  assert.strictEqual(chat.updates.length, 0);
});

test('makeFlatStreamSink posts short fast replies once with no chat.update', async () => {
  let clock = 1000;
  const chat = makeFakeChatClient();
  const sink = makeFlatStreamSink({ chat, channel: 'D1', now: () => clock });

  await sink.push('Affirm');
  clock += 40;
  await sink.push('ative.');
  assert.strictEqual(sink.active, true);
  assert.strictEqual(chat.posts.length, 0);

  assert.strictEqual(await sink.finish(), true);
  assert.deepStrictEqual(chat.posts, [{ channel: 'D1', text: 'Affirmative.' }]);
  assert.strictEqual(chat.updates.length, 0);
});

test('makeFlatStreamSink posts after initial delay and skips redundant final update', async () => {
  let clock = 1000;
  const chat = makeFakeChatClient({ resolvedChannel: 'D1_RESOLVED' });
  const sink = makeFlatStreamSink({
    chat,
    channel: 'D1',
    minInitialChars: 64,
    minInitialDelayMs: 250,
    now: () => clock,
  });

  await sink.push('Hello ');
  assert.strictEqual(chat.posts.length, 0);

  clock += 260;
  await sink.push('Captain.');
  assert.deepStrictEqual(chat.posts, [{ channel: 'D1', text: 'Hello Captain.' }]);
  assert.strictEqual(chat.updates.length, 0);

  // Buffer matches lastSentText, so finish() skips chat.update.
  assert.strictEqual(await sink.finish(), true);
  assert.strictEqual(chat.updates.length, 0);
});

test('makeFlatStreamSink throttles chat.update calls and flushes the final tail', async () => {
  let clock = 1000;
  const chat = makeFakeChatClient({ resolvedChannel: 'D_CANON' });
  const sink = makeFlatStreamSink({
    chat,
    channel: 'D1',
    minInitialChars: 10,
    minInitialDelayMs: 250,
    updateIntervalMs: 450,
    now: () => clock,
  });

  // Reaches minInitialChars immediately -> initial post.
  await sink.push('First chunk!');
  assert.deepStrictEqual(chat.posts, [{ channel: 'D1', text: 'First chunk!' }]);

  // Within throttle window -> buffered, no update yet.
  clock += 200;
  await sink.push(' Second');
  assert.strictEqual(chat.updates.length, 0);

  // Past throttle window -> flushes via chat.update using resolved channel.
  clock += 300;
  await sink.push(' Third');
  assert.deepStrictEqual(chat.updates, [
    { channel: 'D_CANON', ts: '500.001', text: 'First chunk! Second Third' },
  ]);

  // Tail arrives within throttle window -> flushed on finish().
  clock += 100;
  await sink.push(' Fourth.');
  assert.strictEqual(chat.updates.length, 1);

  assert.strictEqual(await sink.finish(), true);
  assert.strictEqual(chat.updates.length, 2);
  assert.deepStrictEqual(chat.updates[1], {
    channel: 'D_CANON',
    ts: '500.001',
    text: 'First chunk! Second Third Fourth.',
  });
});

test('makeFlatStreamSink skips whitespace-only buffers and returns false on finish', async () => {
  const chat = makeFakeChatClient();
  const sink = makeFlatStreamSink({ chat, channel: 'D1', minInitialChars: 1 });

  await sink.push('   \n  ');
  assert.strictEqual(chat.posts.length, 0);
  assert.strictEqual(await sink.finish(), false);
  assert.strictEqual(chat.posts.length, 0);
});

test('makeFlatStreamSink appends trailer to visible message on mid-stream error', async () => {
  const chat = makeFakeChatClient();
  const sink = makeFlatStreamSink({ chat, channel: 'D1', minInitialChars: 5 });

  await sink.push('Partial reply');
  assert.strictEqual(chat.posts.length, 1);

  assert.strictEqual(await sink.finish('\n\nApologies, an error occurred.'), true);
  assert.deepStrictEqual(chat.updates, [
    {
      channel: 'D1',
      ts: '500.001',
      text: 'Partial reply\n\nApologies, an error occurred.',
    },
  ]);
});

test('makeFlatStreamSink returns false on mid-stream error before any message is posted', async () => {
  const chat = makeFakeChatClient();
  const sink = makeFlatStreamSink({ chat, channel: 'D1', minInitialChars: 64 });

  await sink.push('Short');
  assert.strictEqual(chat.posts.length, 0);

  // Caller falls back to a clean say() instead of publishing a broken fragment.
  assert.strictEqual(await sink.finish('\n\nApologies, an error occurred.'), false);
  assert.strictEqual(chat.posts.length, 0);
  assert.strictEqual(chat.updates.length, 0);
});

test('makeFlatStreamSink falls back cleanly when postMessage fails or omits ts', async () => {
  const failing = makeFakeChatClient({ postThrows: true });
  const sink1 = makeFlatStreamSink({ chat: failing, channel: 'D1', minInitialChars: 4 });
  await sink1.push('Hello');
  await sink1.push(' world');
  assert.strictEqual(await sink1.finish(), false);
  assert.strictEqual(failing.posts.length, 1);

  const failingOnFinish = makeFakeChatClient({ postThrows: true });
  const sink2 = makeFlatStreamSink({ chat: failingOnFinish, channel: 'D1', minInitialChars: 64 });
  await sink2.push('Hi');
  assert.strictEqual(await sink2.finish(), false);
  assert.strictEqual(failingOnFinish.posts.length, 1);

  const missingTs = makeFakeChatClient({ postReturnsNoTs: true });
  const sink3 = makeFlatStreamSink({ chat: missingTs, channel: 'D1', minInitialChars: 4 });
  await sink3.push('Hello');
  assert.strictEqual(await sink3.finish(), false);
});

test('makeFlatStreamSink stops intermediate updates after failure but still attempts final update without double-posting', async () => {
  let clock = 1000;
  const chat = makeFakeChatClient({ updateThrowsOnCall: 1 });
  const sink = makeFlatStreamSink({
    chat,
    channel: 'D1',
    minInitialChars: 5,
    updateIntervalMs: 100,
    now: () => clock,
  });

  await sink.push('Initial');
  clock += 150;
  await sink.push(' fail-mid');
  // Intermediate update failed -> further push updates are suppressed.
  clock += 150;
  await sink.push(' skipped');
  assert.strictEqual(chat.updates.length, 1);

  // Final update still runs to deliver the complete text.
  assert.strictEqual(await sink.finish(), true);
  assert.strictEqual(chat.updates.length, 2);
  assert.strictEqual(chat.updates[1].text, 'Initial fail-mid skipped');

  // Even if final update also fails, returns true because the initial post is visible.
  let clock2 = 1000;
  const alwaysFails = makeFakeChatClient({ updateAlwaysThrows: true });
  const sink2 = makeFlatStreamSink({
    chat: alwaysFails,
    channel: 'D1',
    minInitialChars: 5,
    updateIntervalMs: 100,
    now: () => clock2,
  });
  await sink2.push('Initial');
  clock2 += 150;
  await sink2.push(' more');
  assert.strictEqual(await sink2.finish(), true);
});
