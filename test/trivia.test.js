import test from 'node:test';
import assert from 'node:assert';

import { CATEGORY_LABELS, DIFFICULTY_META, TRIVIA_QUESTIONS } from '../lib/trivia-bank.js';
import {
  TRIVIA_HELP_TEXT,
  buildLeaderboardBlocks,
  buildTriviaQuestionBlocks,
  buildTriviaRevealedBlocks,
  createMemoryTriviaStore,
  extractTriviaArg,
  formatGuessFeedback,
  getLeaderboard,
  handleTriviaMention,
  isTriviaRequest,
  parseTriviaCommand,
  pickQuestion,
  registerTriviaHandlers,
  revealRound,
  startTriviaRound,
  submitGuess,
} from '../lib/trivia.js';

/** @typedef {import('../lib/types.js').CommandHandlerArgs} CommandHandlerArgs */
/** @typedef {import('../lib/types.js').SayPayload} SayPayload */
/** @typedef {import('../lib/types.js').SlackActionArgs} SlackActionArgs */
/** @typedef {import('../lib/types.js').SlackRespondPayload} SlackRespondPayload */

// --- Question bank integrity -----------------------------------------------

test('TRIVIA_QUESTIONS has a large library with valid schema and Trekkie deep cuts', () => {
  assert.ok(
    TRIVIA_QUESTIONS.length >= 70,
    `expected >= 70 questions, got ${TRIVIA_QUESTIONS.length}`
  );

  const seenIds = new Set();
  /** @type {Record<string, number>} */
  const byCategory = {};

  for (const q of TRIVIA_QUESTIONS) {
    assert.ok(q.id && typeof q.id === 'string', 'question id must be non-empty string');
    assert.ok(!seenIds.has(q.id), `duplicate question id: ${q.id}`);
    seenIds.add(q.id);

    assert.ok(q.category in CATEGORY_LABELS, `unknown category ${q.category} on ${q.id}`);
    assert.ok(q.difficulty in DIFFICULTY_META, `unknown difficulty ${q.difficulty} on ${q.id}`);
    assert.ok(q.question.trim().length > 10, `question too short on ${q.id}`);
    assert.strictEqual(q.choices.length, 4, `expected 4 choices on ${q.id}`);
    assert.strictEqual(new Set(q.choices).size, 4, `duplicate choices on ${q.id}`);
    assert.ok(
      Number.isInteger(q.answerIndex) && q.answerIndex >= 0 && q.answerIndex < 4,
      `invalid answerIndex on ${q.id}`
    );
    assert.ok(q.explanation.trim().length > 10, `explanation too short on ${q.id}`);

    byCategory[q.category] = (byCategory[q.category] || 0) + 1;
  }

  assert.ok((byCategory['deep-cuts'] || 0) >= 20, 'expected >= 20 Trekkie deep-cut questions');
  assert.ok((byCategory.trek || 0) >= 15, 'expected >= 15 Star Trek questions');
  assert.ok((byCategory.scifi || 0) >= 10, 'expected >= 10 sci-fi questions');
  assert.ok((byCategory.tech || 0) >= 10, 'expected >= 10 tech questions');
});

// --- Parsing & mention detection -------------------------------------------

test('parseTriviaCommand handles categories, aliases, scores, help, and unknown args', () => {
  assert.deepStrictEqual(parseTriviaCommand(''), { action: 'play', category: null });
  assert.deepStrictEqual(parseTriviaCommand('mix'), { action: 'play', category: null });
  assert.deepStrictEqual(parseTriviaCommand('random'), { action: 'play', category: null });
  assert.deepStrictEqual(parseTriviaCommand('trek'), { action: 'play', category: 'trek' });
  assert.deepStrictEqual(parseTriviaCommand('startrek'), { action: 'play', category: 'trek' });
  assert.deepStrictEqual(parseTriviaCommand('deep-cuts'), {
    action: 'play',
    category: 'deep-cuts',
  });
  assert.deepStrictEqual(parseTriviaCommand('deepcuts'), {
    action: 'play',
    category: 'deep-cuts',
  });
  assert.deepStrictEqual(parseTriviaCommand('deep cuts'), {
    action: 'play',
    category: 'deep-cuts',
  });
  assert.deepStrictEqual(parseTriviaCommand('admiral'), {
    action: 'play',
    category: 'deep-cuts',
  });
  assert.deepStrictEqual(parseTriviaCommand('sci-fi'), { action: 'play', category: 'scifi' });
  assert.deepStrictEqual(parseTriviaCommand('tech'), { action: 'play', category: 'tech' });
  assert.deepStrictEqual(parseTriviaCommand('scores'), { action: 'scores' });
  assert.deepStrictEqual(parseTriviaCommand('leaderboard'), { action: 'scores' });
  assert.deepStrictEqual(parseTriviaCommand('help'), { action: 'help' });
  assert.deepStrictEqual(parseTriviaCommand('klingon-opera'), {
    action: 'unknown',
    raw: 'klingon-opera',
  });
});

test('isTriviaRequest and extractTriviaArg parse @-mention trivia invocations', () => {
  assert.strictEqual(isTriviaRequest('<@U_BOT> trivia'), true);
  assert.strictEqual(isTriviaRequest('<@U_BOT> trivia deep-cuts'), true);
  assert.strictEqual(isTriviaRequest('trivia scores'), true);
  assert.strictEqual(isTriviaRequest('<@U_BOT> what is a trivia game?'), false);
  assert.strictEqual(isTriviaRequest(''), false);

  assert.strictEqual(extractTriviaArg('<@U_BOT> trivia'), '');
  assert.strictEqual(extractTriviaArg('<@U_BOT> trivia deep-cuts'), 'deep-cuts');
  assert.strictEqual(extractTriviaArg('TRIVIA scores'), 'scores');
});

// --- Question selection & round lifecycle ----------------------------------

test('pickQuestion filters by category and avoids recently asked IDs until exhausted', () => {
  const techQuestions = TRIVIA_QUESTIONS.filter((q) => q.category === 'tech');
  assert.ok(techQuestions.length >= 2);

  const q1 = pickQuestion({
    category: 'tech',
    recentIds: [techQuestions[0].id],
    rng: () => 0,
  });
  assert.strictEqual(q1.id, techQuestions[1].id);

  // When every question in the category is in recentIds, falls back cleanly to full pool.
  const qWrap = pickQuestion({
    category: 'tech',
    recentIds: techQuestions.map((q) => q.id),
    rng: () => 0,
  });
  assert.strictEqual(qWrap.id, techQuestions[0].id);
});

test('startTriviaRound, submitGuess, revealRound, and getLeaderboard enforce game rules', async () => {
  const store = createMemoryTriviaStore();
  assert.strictEqual(await store.delete('nonexistent'), false);

  const { round, question } = await startTriviaRound({
    store,
    channelId: 'C_TRIVIA',
    userId: 'U_STARTER',
    category: 'deep-cuts',
    rng: () => 0,
  });

  assert.strictEqual(round.channelId, 'C_TRIVIA');
  assert.strictEqual(question.category, 'deep-cuts');
  assert.strictEqual(round.revealed, false);

  const expectedPoints = DIFFICULTY_META[question.difficulty].points;
  const wrongIdx = (question.answerIndex + 1) % 4;

  // Player 1 answers correctly.
  const g1 = await submitGuess({
    store,
    roundId: round.roundId,
    userId: 'U_PICARD',
    choiceIndex: question.answerIndex,
  });
  assert.strictEqual(g1.status, 'recorded');
  assert.strictEqual(g1.guess?.correct, true);
  assert.strictEqual(g1.pointsEarned, expectedPoints);
  assert.strictEqual(g1.playerScore?.streak, 1);

  // Duplicate guess by Player 1 is rejected.
  const dup = await submitGuess({
    store,
    roundId: round.roundId,
    userId: 'U_PICARD',
    choiceIndex: wrongIdx,
  });
  assert.strictEqual(dup.status, 'duplicate');
  assert.strictEqual(dup.guess?.choiceIndex, question.answerIndex);

  // Player 2 answers incorrectly.
  const g2 = await submitGuess({
    store,
    roundId: round.roundId,
    userId: 'U_RIKER',
    choiceIndex: wrongIdx,
  });
  assert.strictEqual(g2.status, 'recorded');
  assert.strictEqual(g2.guess?.correct, false);
  assert.strictEqual(g2.pointsEarned, 0);
  assert.strictEqual(g2.playerScore?.streak, 0);

  // Reveal the round.
  const revealed = await revealRound({ store, roundId: round.roundId });
  assert.strictEqual(revealed.status, 'revealed');
  assert.ok(revealed.round?.revealed);

  // Second reveal is idempotent.
  const revealedAgain = await revealRound({ store, roundId: round.roundId });
  assert.strictEqual(revealedAgain.status, 'already_revealed');

  // Guess after reveal is rejected.
  const late = await submitGuess({
    store,
    roundId: round.roundId,
    userId: 'U_WORF',
    choiceIndex: question.answerIndex,
  });
  assert.strictEqual(late.status, 'revealed');

  // Missing round returns expired.
  const missing = await submitGuess({
    store,
    roundId: 'missing-id',
    userId: 'U_WORF',
    choiceIndex: 0,
  });
  assert.strictEqual(missing.status, 'expired');
  const missingReveal = await revealRound({ store, roundId: 'missing-id' });
  assert.strictEqual(missingReveal.status, 'expired');

  // Check leaderboard ordering and stats.
  const board = await getLeaderboard({ store, channelId: 'C_TRIVIA' });
  assert.strictEqual(board.length, 2);
  assert.strictEqual(board[0].userId, 'U_PICARD');
  assert.strictEqual(board[0].points, expectedPoints);
  assert.strictEqual(board[0].correct, 1);
  assert.strictEqual(board[0].bestStreak, 1);
  assert.strictEqual(board[1].userId, 'U_RIKER');
  assert.strictEqual(board[1].points, 0);
  assert.strictEqual(board[1].total, 1);

  // Second round avoids repeating the previous question and increments Picard's streak.
  const next = await startTriviaRound({
    store,
    channelId: 'C_TRIVIA',
    userId: 'U_PICARD',
    category: 'deep-cuts',
    rng: () => 0,
  });
  assert.notStrictEqual(next.question.id, question.id);
  const g3 = await submitGuess({
    store,
    roundId: next.round.roundId,
    userId: 'U_PICARD',
    choiceIndex: next.question.answerIndex,
  });
  assert.strictEqual(g3.status, 'recorded');
  assert.strictEqual(g3.playerScore?.streak, 2);
});

// --- Block Kit builders & feedback formatting ------------------------------

test('Block Kit card builders and feedback formatter produce valid LCARS payloads', async () => {
  const store = createMemoryTriviaStore();
  const { round, question } = await startTriviaRound({
    store,
    channelId: 'C1',
    userId: 'U1',
    category: 'trek',
    rng: () => 0,
  });

  const qCard = buildTriviaQuestionBlocks({ round, question });
  assert.match(qCard.text, /LCARS Trivia/);
  assert.ok(Array.isArray(qCard.attachments));
  assert.strictEqual(qCard.attachments[0].color, '#FF9900');

  const correctRes = await submitGuess({
    store,
    roundId: round.roundId,
    userId: 'U_DATA',
    choiceIndex: question.answerIndex,
  });
  const wrongRes = await submitGuess({
    store,
    roundId: round.roundId,
    userId: 'U_LORE',
    choiceIndex: (question.answerIndex + 1) % 4,
  });
  const dupRes = await submitGuess({
    store,
    roundId: round.roundId,
    userId: 'U_DATA',
    choiceIndex: 0,
  });

  const rev = await revealRound({ store, roundId: round.roundId });
  assert.ok(rev.round && rev.question);

  const lateRes = await submitGuess({
    store,
    roundId: round.roundId,
    userId: 'U_GEORDI',
    choiceIndex: 0,
  });

  const rCard = buildTriviaRevealedBlocks({ round: rev.round, question: rev.question });
  assert.match(rCard.text, /Answer:/);
  assert.strictEqual(rCard.attachments[0].color, '#FF9900');

  // Also test revealed card with 0 guesses and with wrong-only guesses.
  const emptyRound = { ...rev.round, guesses: {} };
  assert.ok(buildTriviaRevealedBlocks({ round: emptyRound, question: rev.question }).text);
  const wrongOnlyRound = {
    ...rev.round,
    guesses: { U_LORE: { choiceIndex: 0, correct: false, points: 0, at: 1 } },
  };
  assert.ok(buildTriviaRevealedBlocks({ round: wrongOnlyRound, question: rev.question }).text);

  const emptyBoard = buildLeaderboardBlocks({ entries: [] });
  assert.match(emptyBoard.text, /No trivia scores/);

  const board = await getLeaderboard({ store, channelId: 'C1' });
  const populatedBoard = buildLeaderboardBlocks({ entries: board });
  assert.match(populatedBoard.text, /LCARS Trivia Leaderboard/);

  assert.match(formatGuessFeedback(correctRes), /Affirmative/);
  assert.match(formatGuessFeedback(wrongRes), /Negative/);
  assert.match(formatGuessFeedback(dupRes), /already submitted/);
  assert.match(formatGuessFeedback(lateRes), /already been revealed/);
  assert.match(formatGuessFeedback({ status: 'expired' }), /expired/);
  assert.match(TRIVIA_HELP_TEXT, /deep-cuts/);
});

// --- Mention & Bolt slash/action handler wiring ----------------------------

test('handleTriviaMention handles play, scores, help, and unknown category', async () => {
  const store = createMemoryTriviaStore();
  /** @type {SayPayload[]} */
  const said = [];
  /** @param {SayPayload} p */
  const say = async (p) => {
    said.push(p);
  };

  await handleTriviaMention({
    text: '<@B1> trivia help',
    channelId: 'C1',
    userId: 'U1',
    say,
    store,
  });
  assert.match(String(said.at(-1)), /LCARS Trivia Terminal/);

  await handleTriviaMention({
    text: '<@B1> trivia scores',
    channelId: 'C1',
    userId: 'U1',
    say,
    store,
  });
  assert.match(/** @type {{ text?: string }} */ (said.at(-1)).text || '', /No trivia scores/);

  await handleTriviaMention({
    text: '<@B1> trivia bogus',
    channelId: 'C1',
    userId: 'U1',
    say,
    store,
  });
  assert.match(String(said.at(-1)), /Unknown trivia category/);

  await handleTriviaMention({
    text: '<@B1> trivia tech',
    channelId: 'C1',
    userId: 'U1',
    say,
    store,
  });
  assert.match(/** @type {{ text?: string }} */ (said.at(-1)).text || '', /LCARS Trivia/);
});

test('registerTriviaHandlers wires /trivia and all Block Kit interactive actions', async () => {
  const triviaStore = createMemoryTriviaStore();
  /** @type {Record<string, (args: CommandHandlerArgs) => Promise<void>>} */
  const commands = {};
  /** @type {Array<{ pattern: string | RegExp, fn: (args: SlackActionArgs) => Promise<void> }>} */
  const actions = [];
  /** @type {Array<Record<string, unknown>>} */
  const chatUpdates = [];
  /** @type {Array<Record<string, unknown>>} */
  const chatPosts = [];

  const chatClient = {
    chat: {
      /** @param {Record<string, unknown>} args */
      async postMessage(args) {
        chatPosts.push(args);
        return { ok: true };
      },
      /** @param {Record<string, unknown>} args */
      async update(args) {
        chatUpdates.push(args);
        return { ok: true };
      },
    },
  };

  /** @type {import('../lib/types.js').SlackFileUploadClient} */
  const commandClient = {
    files: {
      async uploadV2() {
        return {};
      },
    },
    chat: chatClient.chat,
  };

  /** @type {import('../lib/types.js').SlackFileUploadClient} */
  const respondOnlyClient = {
    files: {
      async uploadV2() {
        return {};
      },
    },
  };

  /** @type {import('../lib/types.js').SlackAppLike} */
  const fakeApp = {
    client: {
      reactions: { async add() {}, async remove() {} },
    },
    message() {},
    command(name, fn) {
      commands[String(name)] = /** @type {(args: CommandHandlerArgs) => Promise<void>} */ (fn);
    },
    event() {},
    action(pattern, fn) {
      actions.push({
        pattern,
        fn: /** @type {(args: SlackActionArgs) => Promise<void>} */ (fn),
      });
    },
    async start() {},
    async stop() {},
  };

  registerTriviaHandlers({
    app: fakeApp,
    triviaStore,
    traced: (_meta, fn) => fn,
  });

  assert.ok(commands['/trivia']);
  assert.strictEqual(actions.length, 4);

  // 1. Run /trivia deep-cuts via respond fallback (no client.chat)
  /** @type {SlackRespondPayload[]} */
  const responses = [];
  let acked = 0;
  await commands['/trivia']({
    command: { text: 'deep-cuts', user_id: 'U_HOST', channel_id: 'C_GAME' },
    ack: async () => {
      acked++;
    },
    respond: async (p) => {
      responses.push(p);
    },
    client: respondOnlyClient,
  });
  assert.strictEqual(acked, 1);
  assert.strictEqual(responses[0].response_type, 'in_channel');
  assert.match(responses[0].text || '', /LCARS Trivia/);

  // Extract roundId from the first answer button value.
  const attachment =
    /** @type {{ blocks?: Array<{ type?: string, elements?: Array<{ value?: string }> }> }} */ (
      responses[0].attachments?.[0] || {}
    );
  const actionsBlock = (attachment.blocks || []).find((b) => b.type === 'actions');
  const firstBtnVal = actionsBlock?.elements?.[0]?.value || '';
  const { roundId } = JSON.parse(firstBtnVal);
  assert.ok(roundId);

  // Also test /trivia using client.chat.postMessage
  await commands['/trivia']({
    command: { text: 'trek', user_id: 'U_HOST', channel_id: 'C_GAME' },
    ack: async () => {},
    respond: async () => {},
    client: commandClient,
  });
  assert.strictEqual(chatPosts.length, 1);

  // 2. Click answer button via trivia_answer_0 action (updates tally in-place).
  const answerAction = actions.find(
    (a) => a.pattern instanceof RegExp && a.pattern.test('trivia_answer_0')
  );
  assert.ok(answerAction);
  /** @type {SlackRespondPayload[]} */
  const answerRes = [];
  await answerAction.fn({
    ack: async () => {},
    action: { action_id: 'trivia_answer_0', value: JSON.stringify({ roundId, choiceIndex: 0 }) },
    body: {
      user: { id: 'U_PLAYER' },
      channel: { id: 'C_GAME' },
      message: { ts: '999.111' },
    },
    respond: async (p) => {
      answerRes.push(p);
    },
    client: chatClient,
  });
  assert.strictEqual(answerRes[0].response_type, 'ephemeral');
  assert.match(answerRes[0].text || '', /Affirmative|Negative/);
  assert.strictEqual(chatUpdates.length, 1);

  // 3. Click Reveal Answer button (updates message in place via client.chat.update).
  const revealAction = actions.find((a) => a.pattern === 'trivia_reveal');
  assert.ok(revealAction);
  await revealAction.fn({
    ack: async () => {},
    action: { action_id: 'trivia_reveal', value: JSON.stringify({ roundId }) },
    body: {
      user: { id: 'U_HOST' },
      channel: { id: 'C_GAME' },
      message: { ts: '999.111' },
    },
    respond: async () => {},
    client: chatClient,
  });
  assert.strictEqual(chatUpdates.length, 2);
  assert.strictEqual(chatUpdates[1].ts, '999.111');

  // Expired reveal responds ephemerally.
  /** @type {SlackRespondPayload[]} */
  const expiredRevealRes = [];
  await revealAction.fn({
    ack: async () => {},
    action: { action_id: 'trivia_reveal', value: JSON.stringify({ roundId: 'does-not-exist' }) },
    body: { user: { id: 'U_HOST' }, channel: { id: 'C_GAME' } },
    respond: async (p) => {
      expiredRevealRes.push(p);
    },
    client: chatClient,
  });
  assert.match(expiredRevealRes[0].text || '', /expired/);

  // 4. Click Next Question button (with thread_ts -> posts to thread via chat.postMessage, and fallback to respond).
  const nextAction = actions.find((a) => a.pattern === 'trivia_next');
  assert.ok(nextAction);
  await nextAction.fn({
    ack: async () => {},
    action: { action_id: 'trivia_next', value: JSON.stringify({ category: 'deep-cuts' }) },
    body: {
      user: { id: 'U_PLAYER' },
      channel: { id: 'C_GAME' },
      message: { ts: '999.111', thread_ts: '999.000' },
    },
    respond: async () => {},
    client: chatClient,
  });
  assert.strictEqual(chatPosts.length, 2);
  assert.strictEqual(chatPosts[1].thread_ts, '999.000');

  /** @type {SlackRespondPayload[]} */
  const nextFallbackRes = [];
  await nextAction.fn({
    ack: async () => {},
    action: { action_id: 'trivia_next', value: JSON.stringify({ category: null }) },
    body: { user: { id: 'U_PLAYER' }, channel: { id: 'C_GAME' } },
    respond: async (p) => {
      nextFallbackRes.push(p);
    },
    client: {},
  });
  assert.strictEqual(nextFallbackRes[0].response_type, 'in_channel');

  // 5. Click Leaderboard button.
  const scoresAction = actions.find((a) => a.pattern === 'trivia_scores');
  assert.ok(scoresAction);
  /** @type {SlackRespondPayload[]} */
  const scoreRes = [];
  await scoresAction.fn({
    ack: async () => {},
    action: { action_id: 'trivia_scores' },
    body: { user: { id: 'U_PLAYER' }, channel: { id: 'C_GAME' } },
    respond: async (p) => {
      scoreRes.push(p);
    },
    client: chatClient,
  });
  assert.strictEqual(scoreRes[0].response_type, 'in_channel');
  assert.match(scoreRes[0].text || '', /LCARS Trivia Leaderboard/);

  // 6. Test /trivia help, /trivia scores, /trivia invalid-cat, and error recovery
  /** @type {SlackRespondPayload[]} */
  const miscRes = [];
  for (const text of ['help', 'scores', 'unknown-topic']) {
    await commands['/trivia']({
      command: { text, user_id: 'U_HOST', channel_id: 'C_GAME' },
      ack: async () => {},
      respond: async (p) => {
        miscRes.push(p);
      },
      client: respondOnlyClient,
    });
  }
  assert.match(miscRes[0].text || '', /LCARS Trivia Terminal/);
  assert.match(miscRes[1].text || '', /LCARS Trivia Leaderboard/);
  assert.match(miscRes[2].text || '', /Unknown trivia category/);

  // Error recovery when chat.postMessage throws
  /** @type {SlackRespondPayload[]} */
  const errRes = [];
  await commands['/trivia']({
    command: { text: 'trek', user_id: 'U_HOST', channel_id: 'C_GAME' },
    ack: async () => {},
    respond: async (p) => {
      errRes.push(p);
    },
    client: {
      files: {
        async uploadV2() {
          return {};
        },
      },
      chat: {
        async postMessage() {
          throw new Error('slack down');
        },
        async update() {
          return {};
        },
      },
    },
  });
  assert.match(errRes[0].text || '', /trivia subroutine encountered an error/);
});
