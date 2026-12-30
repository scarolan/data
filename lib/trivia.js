// Interactive Star Trek & tech trivia mini-game engine, LCARS Block Kit card
// builders, Keyv/Redis round & leaderboard persistence, and Bolt handlers.

import { randomBytes } from 'node:crypto';

import { logger } from './logger.js';
import { CATEGORY_LABELS, DIFFICULTY_META, TRIVIA_QUESTIONS } from './trivia-bank.js';

/** @typedef {import('./trivia-bank.js').TriviaCategory} TriviaCategory */
/** @typedef {import('./trivia-bank.js').TriviaQuestion} TriviaQuestion */
/** @typedef {import('./types.js').CommandHandlerArgs} CommandHandlerArgs */
/** @typedef {import('./types.js').KeyValueStore} KeyValueStore */
/** @typedef {import('./types.js').SayFn} SayFn */
/** @typedef {import('./types.js').SlackActionArgs} SlackActionArgs */
/** @typedef {import('./types.js').SlackAppLike} SlackAppLike */

/**
 * @typedef {{
 *   choiceIndex: number,
 *   correct: boolean,
 *   points: number,
 *   at: number,
 * }} TriviaGuess
 *
 * @typedef {{
 *   roundId: string,
 *   questionId: string,
 *   channelId: string,
 *   categoryFilter: TriviaCategory | null,
 *   createdBy: string,
 *   createdAt: number,
 *   guesses: Record<string, TriviaGuess>,
 *   revealed: boolean,
 * }} TriviaRound
 *
 * @typedef {{
 *   points: number,
 *   correct: number,
 *   total: number,
 *   streak: number,
 *   bestStreak: number,
 * }} PlayerScore
 *
 * @typedef {Record<string, PlayerScore>} ChannelScores
 */

const CHOICE_LETTERS = ['A', 'B', 'C', 'D'];
const ROUND_TTL_MS = 60 * 60 * 1000;
const RECENT_HISTORY_LIMIT = 30;

/** @type {Record<TriviaCategory, string>} */
const CATEGORY_COLORS = {
  trek: '#FF9900',
  'deep-cuts': '#CC6699',
  scifi: '#9999FF',
  tech: '#33CC99',
};

/** @type {Record<string, TriviaCategory>} */
const CATEGORY_ALIASES = {
  trek: 'trek',
  startrek: 'trek',
  'star trek': 'trek',
  tng: 'trek',
  ds9: 'trek',
  voyager: 'trek',
  tos: 'trek',
  deep: 'deep-cuts',
  deepcuts: 'deep-cuts',
  'deep-cuts': 'deep-cuts',
  'deep cuts': 'deep-cuts',
  hard: 'deep-cuts',
  admiral: 'deep-cuts',
  scifi: 'scifi',
  'sci-fi': 'scifi',
  'sci fi': 'scifi',
  tech: 'tech',
  code: 'tech',
  computing: 'tech',
  linux: 'tech',
};

/** @type {Map<string, TriviaQuestion>} */
const QUESTION_BY_ID = new Map(TRIVIA_QUESTIONS.map((q) => [q.id, q]));

export const TRIVIA_HELP_TEXT = [
  `*LCARS Trivia Terminal* (${TRIVIA_QUESTIONS.length} questions loaded)`,
  '• `/trivia` or `@Data trivia` — Start a random trivia round across all categories',
  '• `/trivia trek` — Star Trek classics (TOS, TNG, DS9, VOY)',
  '• `/trivia deep-cuts` — Trekkie deep cuts (Admiral-tier lore)',
  '• `/trivia scifi` — Classic science fiction',
  '• `/trivia tech` — Tech, computing & HipChat-era classics',
  "• `/trivia scores` — Show this channel's trivia leaderboard",
].join('\n');

// Per-key in-process lock so simultaneous button clicks on the same round or
// leaderboard never clobber each other's writes.
/** @type {Map<string, Promise<void>>} */
const triviaLocks = new Map();

/**
 * @template T
 * @param {string} key
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
function withTriviaLock(key, fn) {
  const prev = triviaLocks.get(key) || Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.then(
    () => {},
    () => {}
  );
  triviaLocks.set(key, tail);
  tail.then(() => {
    if (triviaLocks.get(key) === tail) triviaLocks.delete(key);
  });
  return run;
}

/**
 * Create an in-memory KeyValueStore fallback for tests or when no store is passed.
 * @returns {KeyValueStore}
 */
export function createMemoryTriviaStore() {
  /** @type {Map<string, unknown>} */
  const data = new Map();
  return {
    async get(key) {
      return data.get(key);
    },
    async set(key, value) {
      data.set(key, value);
      return true;
    },
    async delete(key) {
      return data.delete(key);
    },
  };
}

/**
 * Match "@Data trivia [args]" messages (mentions stripped first).
 * @param {string | undefined} text
 * @returns {boolean}
 */
export function isTriviaRequest(text) {
  const cleaned = (text || '').replace(/<@[^>]+>/g, ' ').trim();
  return /^trivia(?:\s+.*)?$/i.test(cleaned);
}

/**
 * Extract the argument portion after "trivia" from a mention message.
 * @param {string | undefined} text
 * @returns {string}
 */
export function extractTriviaArg(text) {
  const cleaned = (text || '').replace(/<@[^>]+>/g, ' ').trim();
  return cleaned.replace(/^trivia\b/i, '').trim();
}

/**
 * Parse a `/trivia` or `@Data trivia` argument string.
 * @param {string | undefined} rawText
 * @returns {
 *   | { action: 'play', category: TriviaCategory | null }
 *   | { action: 'scores' }
 *   | { action: 'help' }
 *   | { action: 'unknown', raw: string }
 * }
 */
export function parseTriviaCommand(rawText) {
  const trimmed = (rawText || '').trim().toLowerCase();
  if (
    !trimmed ||
    trimmed === 'all' ||
    trimmed === 'any' ||
    trimmed === 'mix' ||
    trimmed === 'random'
  ) {
    return { action: 'play', category: null };
  }
  if (trimmed === 'help' || trimmed === '?') {
    return { action: 'help' };
  }
  if (
    trimmed === 'scores' ||
    trimmed === 'score' ||
    trimmed === 'leaderboard' ||
    trimmed === 'leaders' ||
    trimmed === 'top' ||
    trimmed === 'ranks'
  ) {
    return { action: 'scores' };
  }
  const matched = CATEGORY_ALIASES[trimmed];
  if (matched) {
    return { action: 'play', category: matched };
  }
  return { action: 'unknown', raw: (rawText || '').trim() };
}

/**
 * Pick a question matching `category` (or any category when null), preferring
 * questions not in `recentIds` so rounds stay fresh.
 * @param {{
 *   category?: TriviaCategory | null,
 *   recentIds?: string[],
 *   rng?: () => number,
 * }} [options]
 * @returns {TriviaQuestion}
 */
export function pickQuestion({ category = null, recentIds = [], rng = Math.random } = {}) {
  const pool = category
    ? TRIVIA_QUESTIONS.filter((q) => q.category === category)
    : TRIVIA_QUESTIONS;
  const recentSet = new Set(recentIds);
  const fresh = pool.filter((q) => !recentSet.has(q.id));
  const candidates = fresh.length ? fresh : pool;
  return candidates[Math.floor(rng() * candidates.length)];
}

/**
 * Start a new trivia round and persist it in `store`.
 * @param {{
 *   store: KeyValueStore,
 *   channelId: string,
 *   userId: string,
 *   category?: TriviaCategory | null,
 *   rng?: () => number,
 *   now?: () => number,
 *   roundId?: string,
 * }} params
 * @returns {Promise<{ round: TriviaRound, question: TriviaQuestion }>}
 */
export async function startTriviaRound({
  store,
  channelId,
  userId,
  category = null,
  rng = Math.random,
  now = Date.now,
  roundId = randomBytes(6).toString('hex'),
}) {
  const recentKey = `recent:${channelId}`;
  const existingRecent = /** @type {string[] | undefined} */ (await store.get(recentKey)) || [];
  const question = pickQuestion({ category, recentIds: existingRecent, rng });
  const nextRecent = [...existingRecent.filter((id) => id !== question.id), question.id].slice(
    -RECENT_HISTORY_LIMIT
  );

  /** @type {TriviaRound} */
  const round = {
    roundId,
    questionId: question.id,
    channelId,
    categoryFilter: category,
    createdBy: userId,
    createdAt: now(),
    guesses: {},
    revealed: false,
  };

  await store.set(`round:${roundId}`, round, ROUND_TTL_MS);
  await store.set(recentKey, nextRecent, ROUND_TTL_MS * 24);
  return { round, question };
}

/**
 * Record a player's first guess for a round and update the channel leaderboard.
 * Rejects expired rounds, revealed rounds, and repeat clicks from the same user.
 * @param {{
 *   store: KeyValueStore,
 *   roundId: string,
 *   userId: string,
 *   choiceIndex: number,
 *   now?: () => number,
 * }} params
 */
export async function submitGuess({ store, roundId, userId, choiceIndex, now = Date.now }) {
  return withTriviaLock(`round:${roundId}`, async () => {
    const round = /** @type {TriviaRound | undefined} */ (await store.get(`round:${roundId}`));
    if (!round) return { status: /** @type {const} */ ('expired') };

    const question = QUESTION_BY_ID.get(round.questionId);
    if (!question) return { status: /** @type {const} */ ('expired') };
    if (round.revealed) return { status: /** @type {const} */ ('revealed'), round, question };

    const prior = round.guesses[userId];
    if (prior) {
      return { status: /** @type {const} */ ('duplicate'), round, question, guess: prior };
    }

    const correct = choiceIndex === question.answerIndex;
    const pointsEarned = correct ? DIFFICULTY_META[question.difficulty].points : 0;
    /** @type {TriviaGuess} */
    const guess = { choiceIndex, correct, points: pointsEarned, at: now() };
    round.guesses[userId] = guess;
    await store.set(`round:${roundId}`, round, ROUND_TTL_MS);

    const playerScore = await withTriviaLock(`scores:${round.channelId}`, async () => {
      const scores =
        /** @type {ChannelScores | undefined} */ (await store.get(`scores:${round.channelId}`)) ||
        {};
      const prev = scores[userId] || { points: 0, correct: 0, total: 0, streak: 0, bestStreak: 0 };
      const streak = correct ? prev.streak + 1 : 0;
      /** @type {PlayerScore} */
      const updated = {
        points: prev.points + pointsEarned,
        correct: prev.correct + (correct ? 1 : 0),
        total: prev.total + 1,
        streak,
        bestStreak: Math.max(prev.bestStreak, streak),
      };
      scores[userId] = updated;
      await store.set(`scores:${round.channelId}`, scores);
      return updated;
    });

    return {
      status: /** @type {const} */ ('recorded'),
      round,
      question,
      guess,
      pointsEarned,
      playerScore,
    };
  });
}

/**
 * Reveal the answer for an active trivia round.
 * @param {{ store: KeyValueStore, roundId: string }} params
 */
export async function revealRound({ store, roundId }) {
  return withTriviaLock(`round:${roundId}`, async () => {
    const round = /** @type {TriviaRound | undefined} */ (await store.get(`round:${roundId}`));
    if (!round) return { status: /** @type {const} */ ('expired') };
    const question = QUESTION_BY_ID.get(round.questionId);
    if (!question) return { status: /** @type {const} */ ('expired') };
    if (round.revealed) {
      return { status: /** @type {const} */ ('already_revealed'), round, question };
    }
    round.revealed = true;
    await store.set(`round:${roundId}`, round, ROUND_TTL_MS);
    return { status: /** @type {const} */ ('revealed'), round, question };
  });
}

/**
 * Return the sorted leaderboard entries for a channel.
 * @param {{ store: KeyValueStore, channelId: string, limit?: number }} params
 * @returns {Promise<Array<{ userId: string } & PlayerScore>>}
 */
export async function getLeaderboard({ store, channelId, limit = 10 }) {
  const scores =
    /** @type {ChannelScores | undefined} */ (await store.get(`scores:${channelId}`)) || {};
  return Object.entries(scores)
    .map(([userId, stats]) => ({ userId, ...stats }))
    .sort((a, b) => b.points - a.points || b.correct - a.correct || b.bestStreak - a.bestStreak)
    .slice(0, limit);
}

/**
 * Render an active LCARS Trivia Challenge card with A/B/C/D buttons + Reveal.
 * @param {{ round: TriviaRound, question: TriviaQuestion }} params
 */
export function buildTriviaQuestionBlocks({ round, question }) {
  const categoryLabel = CATEGORY_LABELS[question.category];
  const diff = DIFFICULTY_META[question.difficulty];
  const guessCount = Object.keys(round.guesses).length;
  const guessNote =
    guessCount === 0
      ? 'No crew responses logged yet'
      : `${guessCount} crew ${guessCount === 1 ? 'member' : 'members'} answered`;

  const choicesText = question.choices
    .map((choice, idx) => `*${CHOICE_LETTERS[idx]}.* ${choice}`)
    .join('\n');

  return {
    text: `LCARS Trivia [${categoryLabel} - ${diff.label}]: ${question.question}`,
    attachments: [
      {
        color: CATEGORY_COLORS[question.category],
        blocks: [
          {
            type: 'header',
            text: {
              type: 'plain_text',
              text: ':vulcan_salute: LCARS // TRIVIA CHALLENGE',
              emoji: true,
            },
          },
          {
            type: 'context',
            elements: [
              {
                type: 'mrkdwn',
                text: `\`${categoryLabel.toUpperCase()}\` · \`RANK: ${diff.label.toUpperCase()} (+${diff.points} PTS)\` · \`${guessNote}\``,
              },
            ],
          },
          { type: 'divider' },
          {
            type: 'section',
            text: {
              type: 'mrkdwn',
              text: `*${question.question}*\n\n${choicesText}`,
            },
          },
          {
            type: 'actions',
            elements: [
              ...CHOICE_LETTERS.map((letter, idx) => ({
                type: 'button',
                text: { type: 'plain_text', text: letter },
                action_id: `trivia_answer_${idx}`,
                value: JSON.stringify({ roundId: round.roundId, choiceIndex: idx }),
              })),
              {
                type: 'button',
                text: { type: 'plain_text', text: 'Reveal Answer' },
                style: 'primary',
                action_id: 'trivia_reveal',
                value: JSON.stringify({ roundId: round.roundId }),
              },
            ],
          },
        ],
      },
    ],
  };
}

/**
 * Render the revealed answer LCARS card with Data's commentary and Next Question / Leaderboard buttons.
 * @param {{ round: TriviaRound, question: TriviaQuestion }} params
 */
export function buildTriviaRevealedBlocks({ round, question }) {
  const categoryLabel = CATEGORY_LABELS[question.category];
  const diff = DIFFICULTY_META[question.difficulty];
  const entries = Object.entries(round.guesses);
  const winners = entries.filter(([, g]) => g.correct).map(([uid]) => `<@${uid}>`);

  const choicesText = question.choices
    .map((choice, idx) =>
      idx === question.answerIndex
        ? `:white_check_mark: *${CHOICE_LETTERS[idx]}. ${choice}*`
        : `~${CHOICE_LETTERS[idx]}. ${choice}~`
    )
    .join('\n');

  const winnerLine =
    winners.length > 0
      ? `:trophy: *Correct (${winners.length}/${entries.length}):* ${winners.join(', ')}`
      : entries.length > 0
        ? `No crew members answered correctly (${entries.length} ${entries.length === 1 ? 'attempt' : 'attempts'}).`
        : 'No responses were logged before the answer was revealed.';

  return {
    text: `Answer: ${CHOICE_LETTERS[question.answerIndex]}. ${question.choices[question.answerIndex]} — ${question.explanation}`,
    attachments: [
      {
        color: CATEGORY_COLORS[question.category],
        blocks: [
          {
            type: 'header',
            text: {
              type: 'plain_text',
              text: ':white_check_mark: LCARS // ANSWER REVEALED',
              emoji: true,
            },
          },
          {
            type: 'context',
            elements: [
              {
                type: 'mrkdwn',
                text: `\`${categoryLabel.toUpperCase()}\` · \`RANK: ${diff.label.toUpperCase()} (+${diff.points} PTS)\``,
              },
            ],
          },
          { type: 'divider' },
          {
            type: 'section',
            text: {
              type: 'mrkdwn',
              text: `*${question.question}*\n\n${choicesText}\n\n_${question.explanation}_\n\n${winnerLine}`,
            },
          },
          {
            type: 'actions',
            elements: [
              {
                type: 'button',
                text: { type: 'plain_text', text: 'Next Question' },
                style: 'primary',
                action_id: 'trivia_next',
                value: JSON.stringify({ category: round.categoryFilter }),
              },
              {
                type: 'button',
                text: { type: 'plain_text', text: 'Leaderboard' },
                action_id: 'trivia_scores',
                value: JSON.stringify({ channelId: round.channelId }),
              },
            ],
          },
        ],
      },
    ],
  };
}

/**
 * Render an LCARS Trivia Leaderboard card for a channel.
 * @param {{ entries: Array<{ userId: string } & PlayerScore> }} params
 */
export function buildLeaderboardBlocks({ entries }) {
  if (!entries.length) {
    return {
      text: 'No trivia scores recorded in this channel yet. Start a round with /trivia!',
      attachments: [
        {
          color: '#FF9900',
          blocks: [
            {
              type: 'header',
              text: {
                type: 'plain_text',
                text: ':trophy: LCARS // TRIVIA LEADERBOARD',
                emoji: true,
              },
            },
            { type: 'divider' },
            {
              type: 'section',
              text: {
                type: 'mrkdwn',
                text: 'No crew scores have been logged in this channel yet. Invoke `/trivia` or `@Data trivia` to begin a round.',
              },
            },
          ],
        },
      ],
    };
  }

  const medals = [':first_place_medal:', ':second_place_medal:', ':third_place_medal:'];
  const lines = entries.map((e, i) => {
    const prefix = medals[i] || `\`#${i + 1}\``;
    const accuracy = e.total > 0 ? Math.round((e.correct / e.total) * 100) : 0;
    const streak = e.streak >= 2 ? ` · :fire: ${e.streak} streak` : '';
    return `${prefix} <@${e.userId}> — *${e.points} pts* (${e.correct}/${e.total}, ${accuracy}%${streak})`;
  });

  return {
    text: `LCARS Trivia Leaderboard (${entries.length} players)`,
    attachments: [
      {
        color: '#FF9900',
        blocks: [
          {
            type: 'header',
            text: { type: 'plain_text', text: ':trophy: LCARS // TRIVIA LEADERBOARD', emoji: true },
          },
          {
            type: 'context',
            elements: [{ type: 'mrkdwn', text: '`LCARS 47988.2` · `CHANNEL STANDINGS`' }],
          },
          { type: 'divider' },
          {
            type: 'section',
            text: { type: 'mrkdwn', text: lines.join('\n') },
          },
        ],
      },
    ],
  };
}

/**
 * Format private ephemeral feedback for a player who clicked an answer button.
 * @param {Awaited<ReturnType<typeof submitGuess>>} result
 * @returns {string}
 */
export function formatGuessFeedback(result) {
  if (result.status === 'expired') {
    return 'That trivia round has expired. Start a fresh round with `/trivia` or `@Data trivia`!';
  }
  if (result.status === 'revealed') {
    return 'This round has already been revealed. Click *Next Question* or run `/trivia` for a new one!';
  }
  if (result.status === 'duplicate' && result.guess) {
    const letter = CHOICE_LETTERS[result.guess.choiceIndex] || '?';
    return `You have already submitted an answer for this round (*${letter}*). Only your first response is recorded.`;
  }
  if (result.status === 'recorded' && result.guess && result.question && result.playerScore) {
    const letter = CHOICE_LETTERS[result.guess.choiceIndex];
    if (result.guess.correct) {
      const streakNote =
        result.playerScore.streak >= 2 ? ` (${result.playerScore.streak} in a row!)` : '';
      return `:white_check_mark: Affirmative! *${letter}* is correct (+${result.pointsEarned} pts, total: ${result.playerScore.points}${streakNote}).\n_${result.question.explanation}_`;
    }
    return `:x: Negative. You selected *${letter}*. Your attempt has been logged (total: ${result.playerScore.points} pts). Click *Reveal Answer* once the rest of the crew has guessed.`;
  }
  return 'Unable to process your trivia guess.';
}

/**
 * Safely parse a JSON button value payload.
 * @param {string | undefined} raw
 * @returns {Record<string, unknown> | null}
 */
function parseButtonValue(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Handle an in-thread `@Data trivia [arg]` mention request.
 * @param {{
 *   text: string | undefined,
 *   channelId: string,
 *   userId: string,
 *   say: SayFn,
 *   store: KeyValueStore,
 * }} params
 */
export async function handleTriviaMention({ text, channelId, userId, say, store }) {
  const parsed = parseTriviaCommand(extractTriviaArg(text));
  if (parsed.action === 'help') {
    await say(TRIVIA_HELP_TEXT);
    return;
  }
  if (parsed.action === 'unknown') {
    await say(
      `Unknown trivia category "${parsed.raw}". Available categories: \`trek\`, \`deep-cuts\`, \`scifi\`, \`tech\`, or \`scores\`.`
    );
    return;
  }
  if (parsed.action === 'scores') {
    const entries = await getLeaderboard({ store, channelId });
    await say(buildLeaderboardBlocks({ entries }));
    return;
  }
  const { round, question } = await startTriviaRound({
    store,
    channelId,
    userId,
    category: parsed.category,
  });
  await say(buildTriviaQuestionBlocks({ round, question }));
}

/**
 * Register the `/trivia` slash command and interactive Block Kit button
 * listeners (`trivia_answer_*`, `trivia_reveal`, `trivia_next`, `trivia_scores`).
 * @param {{
 *   app: SlackAppLike,
 *   triviaStore: KeyValueStore,
 *   traced: <TArgs>(handler: string, fn: (args: TArgs) => Promise<void>) => (args: TArgs) => Promise<void>,
 * }} params
 */
export function registerTriviaHandlers({ app, triviaStore, traced }) {
  app.command(
    '/trivia',
    traced(
      'command:/trivia',
      /** @param {CommandHandlerArgs} args */
      async ({ command, ack, respond, client }) => {
        try {
          await ack();
          const parsed = parseTriviaCommand(command.text);
          if (parsed.action === 'help') {
            await respond({ text: TRIVIA_HELP_TEXT, response_type: 'ephemeral' });
            return;
          }
          if (parsed.action === 'unknown') {
            await respond({
              text: `Unknown trivia category "${parsed.raw}". Available categories: \`trek\`, \`deep-cuts\`, \`scifi\`, \`tech\`, or \`scores\`.`,
              response_type: 'ephemeral',
            });
            return;
          }
          if (parsed.action === 'scores') {
            const entries = await getLeaderboard({
              store: triviaStore,
              channelId: command.channel_id,
            });
            const card = buildLeaderboardBlocks({ entries });
            await respond({ ...card, response_type: 'in_channel' });
            return;
          }

          const { round, question } = await startTriviaRound({
            store: triviaStore,
            channelId: command.channel_id,
            userId: command.user_id,
            category: parsed.category,
          });
          const card = buildTriviaQuestionBlocks({ round, question });
          if (client.chat?.postMessage) {
            await client.chat.postMessage({ channel: command.channel_id, ...card });
          } else {
            await respond({ ...card, response_type: 'in_channel' });
          }
        } catch (error) {
          logger.error(
            { err: error, channelId: command.channel_id, userId: command.user_id },
            'Error in /trivia command handling'
          );
          try {
            await respond({
              text: 'I apologize, but the LCARS trivia subroutine encountered an error. Please try again.',
              response_type: 'ephemeral',
            });
          } catch (respondError) {
            logger.error({ err: respondError }, 'Failed to send /trivia error response');
          }
        }
      }
    )
  );

  if (typeof app.action !== 'function') return;

  app.action(
    /^trivia_answer_([0-3])$/,
    traced(
      'action:trivia_answer',
      /** @param {SlackActionArgs} args */
      async ({ ack, action, body, respond, client }) => {
        await ack();
        const payload = parseButtonValue(action.value);
        const userId = body.user?.id;
        if (!payload || typeof payload.roundId !== 'string' || !userId) return;
        const choiceIndex = Number(payload.choiceIndex);
        if (!Number.isInteger(choiceIndex) || choiceIndex < 0 || choiceIndex > 3) return;

        const result = await submitGuess({
          store: triviaStore,
          roundId: payload.roundId,
          userId,
          choiceIndex,
        });

        await respond({
          text: formatGuessFeedback(result),
          response_type: 'ephemeral',
          replace_original: false,
        });

        if (
          result.status === 'recorded' &&
          result.round &&
          result.question &&
          body.channel?.id &&
          body.message?.ts &&
          client.chat?.update
        ) {
          try {
            await client.chat.update({
              channel: body.channel.id,
              ts: body.message.ts,
              ...buildTriviaQuestionBlocks({ round: result.round, question: result.question }),
            });
          } catch (err) {
            logger.warn({ err, roundId: payload.roundId }, 'Failed to update trivia answer tally');
          }
        }
      }
    )
  );

  app.action(
    'trivia_reveal',
    traced(
      'action:trivia_reveal',
      /** @param {SlackActionArgs} args */
      async ({ ack, action, body, respond, client }) => {
        await ack();
        const payload = parseButtonValue(action.value);
        if (!payload || typeof payload.roundId !== 'string') return;

        const result = await revealRound({ store: triviaStore, roundId: payload.roundId });
        if (result.status === 'expired' || !result.round || !result.question) {
          await respond({
            text: 'That trivia round has expired. Start a new one with `/trivia`!',
            response_type: 'ephemeral',
            replace_original: false,
          });
          return;
        }

        const revealedCard = buildTriviaRevealedBlocks({
          round: result.round,
          question: result.question,
        });
        if (body.channel?.id && body.message?.ts && client.chat?.update) {
          await client.chat.update({
            channel: body.channel.id,
            ts: body.message.ts,
            ...revealedCard,
          });
        } else {
          await respond({ ...revealedCard, replace_original: true });
        }
      }
    )
  );

  app.action(
    'trivia_next',
    traced(
      'action:trivia_next',
      /** @param {SlackActionArgs} args */
      async ({ ack, action, body, respond, client }) => {
        await ack();
        const payload = parseButtonValue(action.value);
        const channelId = body.channel?.id;
        const userId = body.user?.id || 'unknown';
        if (!channelId) return;

        const rawCategory = payload?.category;
        const category =
          typeof rawCategory === 'string' && rawCategory in CATEGORY_LABELS
            ? /** @type {TriviaCategory} */ (rawCategory)
            : null;

        const { round, question } = await startTriviaRound({
          store: triviaStore,
          channelId,
          userId,
          category,
        });
        const card = buildTriviaQuestionBlocks({ round, question });
        const threadTs = body.message?.thread_ts;
        if (client.chat?.postMessage) {
          await client.chat.postMessage({
            channel: channelId,
            ...(threadTs ? { thread_ts: threadTs } : {}),
            ...card,
          });
        } else {
          await respond({ ...card, response_type: 'in_channel', replace_original: false });
        }
      }
    )
  );

  app.action(
    'trivia_scores',
    traced(
      'action:trivia_scores',
      /** @param {SlackActionArgs} args */
      async ({ ack, body, respond }) => {
        await ack();
        const channelId = body.channel?.id;
        if (!channelId) return;
        const entries = await getLeaderboard({ store: triviaStore, channelId });
        const card = buildLeaderboardBlocks({ entries });
        await respond({ ...card, response_type: 'in_channel', replace_original: false });
      }
    )
  );
}
