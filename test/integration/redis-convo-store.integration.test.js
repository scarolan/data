import test from 'node:test';
import assert from 'node:assert';
import { randomUUID } from 'node:crypto';
import Keyv from 'keyv';
import KeyvRedis from '@keyv/redis';

import { clearHistory, handleMessage } from '../../lib/chat.js';

/** @typedef {import('../../lib/types.js').ChatMessage} ChatMessage */

const REDIS_URL = process.env.REDIS_URL;
const REQUIRE_REDIS = process.env.REQUIRE_REDIS === '1';

/**
 * Create a Keyv instance backed by live Redis with an isolated namespace.
 * @param {string} namespace
 */
function createRedisStore(namespace) {
  const store = new KeyvRedis(/** @type {string} */ (REDIS_URL));
  /** @type {Keyv<ChatMessage[]>} */
  const keyv = new Keyv({ store, namespace, ttl: 60_000 });
  return { keyv, store };
}

test('Redis Keyv integration: persists multi-turn history across instances, enforces historyLimit, and clears via clearHistory', async (t) => {
  if (!REDIS_URL) {
    if (REQUIRE_REDIS) {
      throw new Error('REQUIRE_REDIS=1 is set, but REDIS_URL is missing');
    }
    t.skip('Set REDIS_URL to run live Redis integration tests');
    return;
  }

  const namespace = `data-it-${randomUUID()}`;
  const first = createRedisStore(namespace);
  const second = createRedisStore(namespace);

  t.after(async () => {
    await first.keyv.clear().catch(() => {});
    await first.store.disconnect().catch(() => {});
    await second.store.disconnect().catch(() => {});
  });

  /** @type {ChatMessage[][]} */
  const seenPrompts = [];
  const fakeChat = {
    /** @param {{ messages: ChatMessage[] }} req */
    async chat({ messages }) {
      seenPrompts.push(messages);
      const last = messages[messages.length - 1]?.content || '';
      return { text: `Echo: ${last}` };
    },
  };

  // Turn 1 written through first Keyv instance
  const reply1 = await handleMessage(
    { user: 'U_REDIS_1', text: 'First turn' },
    { chat: fakeChat, convoStore: first.keyv, historyLimit: 4 }
  );
  assert.strictEqual(reply1.text, 'Echo: First turn');

  // Turn 2 read through a completely separate Keyv/Redis client instance
  const reply2 = await handleMessage(
    { user: 'U_REDIS_1', text: 'Second turn' },
    { chat: fakeChat, convoStore: second.keyv, historyLimit: 4 }
  );
  assert.strictEqual(reply2.text, 'Echo: Second turn');
  assert.strictEqual(seenPrompts[1].length, 3);
  assert.strictEqual(seenPrompts[1][0].content, 'First turn');
  assert.strictEqual(seenPrompts[1][1].content, 'Echo: First turn');

  // Turn 3 verifies historyLimit (4 messages = last 2 turns) is enforced in Redis
  await handleMessage(
    { user: 'U_REDIS_1', text: 'Third turn' },
    { chat: fakeChat, convoStore: first.keyv, historyLimit: 4 }
  );
  const storedAfterThree = await second.keyv.get('convo:U_REDIS_1');
  assert.ok(Array.isArray(storedAfterThree));
  assert.strictEqual(storedAfterThree.length, 4);
  assert.strictEqual(storedAfterThree[0].content, 'Second turn');
  assert.strictEqual(storedAfterThree[3].content, 'Echo: Third turn');

  // Separate user does not see U_REDIS_1 history
  await handleMessage(
    { user: 'U_REDIS_2', text: 'Isolated user' },
    { chat: fakeChat, convoStore: second.keyv }
  );
  assert.strictEqual(seenPrompts[3].length, 1);

  // clearHistory (/forget) removes key from Redis
  assert.strictEqual(await clearHistory('U_REDIS_1', { convoStore: first.keyv }), true);
  assert.strictEqual(await second.keyv.get('convo:U_REDIS_1'), undefined);
});
