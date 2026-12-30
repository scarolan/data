// Slack App Home dashboard: pure Block Kit view builder plus thin handlers for
// `app_home_opened` and Home tab quick-action buttons.

import { clearHistory, getHistoryTurnCount } from './chat.js';
import { logger } from './logger.js';
import {
  fetchDadJoke,
  formatDadJoke,
  GENERIC_ERROR_TEXT,
  getCommandReference,
} from './responses.js';

/** @typedef {import('./types.js').AppDeps} AppDeps */
/** @typedef {import('./types.js').AppHomeOpenedEvent} AppHomeOpenedEvent */
/** @typedef {import('./types.js').BlockActionBody} BlockActionBody */
/** @typedef {import('./types.js').FetchLike} FetchLike */
/** @typedef {import('./types.js').RetryOptions} RetryOptions */
/** @typedef {import('./types.js').SlackHomeView} SlackHomeView */
/** @typedef {import('./types.js').SlackViewsClient} SlackViewsClient */

export const HOME_ACTION_CLEAR_MEMORY = 'home_clear_memory';
export const HOME_ACTION_DAD_JOKE = 'home_dad_joke';
export const HOME_ACTION_REFRESH = 'home_refresh';

const DEFAULT_MEMORY_TTL_HOURS = 24;

/**
 * Format a memory turn count for display in the Home status card.
 * @param {number | null | undefined} turnCount
 * @returns {string}
 */
function formatTurnCount(turnCount) {
  if (turnCount === null || turnCount === undefined) return 'Unavailable';
  return turnCount === 1 ? '1 turn saved' : `${turnCount} turns saved`;
}

/**
 * Format a TTL duration in hours for display in the Home status card.
 * @param {number | undefined} memoryTtlHours
 * @returns {string}
 */
function formatMemoryTtl(memoryTtlHours) {
  const hours = memoryTtlHours ?? DEFAULT_MEMORY_TTL_HOURS;
  return hours === 1 ? '1 hour' : `${hours} hours`;
}

/**
 * Format a list of `{ command, description }` entries as Slack mrkdwn bullets.
 * @param {Array<{ command: string, description: string }>} entries
 * @returns {string}
 */
function formatCommandBullets(entries) {
  return entries.map(({ command, description }) => `• \`${command}\` — ${description}`).join('\n');
}

/**
 * Build the Block Kit App Home dashboard view for a user.
 * @param {{
 *   botName?: string,
 *   backend?: string,
 *   model?: string,
 *   turnCount?: number | null,
 *   memoryTtlHours?: number,
 *   statusBanner?: string,
 * }} [options]
 * @returns {SlackHomeView}
 */
export function buildHomeView({
  botName = 'Data',
  backend = 'unknown',
  model = 'default',
  turnCount = 0,
  memoryTtlHours = DEFAULT_MEMORY_TTL_HOURS,
  statusBanner,
} = {}) {
  const name = botName || 'Data';
  const ref = getCommandReference(name);

  /** @type {Array<Record<string, unknown>>} */
  const blocks = [
    {
      type: 'header',
      text: {
        type: 'plain_text',
        text: `:robot_face: ${name} — Positronic Operations Console`,
        emoji: true,
      },
    },
    {
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: `Lt. Commander ${name} • USS Enterprise Science Division • Always-available dashboard`,
        },
      ],
    },
  ];

  if (statusBanner) {
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: statusBanner,
      },
    });
  }

  blocks.push(
    { type: 'divider' },
    {
      type: 'section',
      fields: [
        {
          type: 'mrkdwn',
          text: `*Chat Backend*\n\`${backend || 'unknown'}\``,
        },
        {
          type: 'mrkdwn',
          text: `*Active Model*\n\`${model || 'default'}\``,
        },
        {
          type: 'mrkdwn',
          text: `*Your Memory*\n${formatTurnCount(turnCount)}`,
        },
        {
          type: 'mrkdwn',
          text: `*Memory TTL*\n${formatMemoryTtl(memoryTtlHours)}`,
        },
      ],
    },
    {
      type: 'actions',
      elements: [
        {
          type: 'button',
          text: { type: 'plain_text', text: 'Tell a Dad Joke', emoji: true },
          action_id: HOME_ACTION_DAD_JOKE,
          style: 'primary',
        },
        {
          type: 'button',
          text: { type: 'plain_text', text: 'Clear My Memory', emoji: true },
          action_id: HOME_ACTION_CLEAR_MEMORY,
          style: 'danger',
        },
        {
          type: 'button',
          text: { type: 'plain_text', text: 'Refresh', emoji: true },
          action_id: HOME_ACTION_REFRESH,
        },
      ],
    },
    { type: 'divider' },
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*Slash Commands*\n${formatCommandBullets(ref.slashCommands)}`,
      },
    },
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*Direct Mentions (\`@${name}\`)*\n${formatCommandBullets(ref.mentionCommands)}`,
      },
    },
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*Channel Trigger Words (no @mention needed)*\n${formatCommandBullets(ref.triggers)}`,
      },
    },
    {
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: `Tip: Message me on the *Messages* tab for a DM, mention \`@${name}\` in any channel, or attach an image to ask me about it.`,
        },
      ],
    }
  );

  return { type: 'home', blocks };
}

/**
 * Compute live status for a user and publish their App Home view via `views.publish`.
 * @param {{
 *   client: SlackViewsClient,
 *   userId: string,
 *   deps: Pick<AppDeps, 'botName' | 'chat' | 'convoStore' | 'memoryTtlHours'>,
 *   statusBanner?: string,
 * }} params
 * @returns {Promise<SlackHomeView>}
 */
export async function publishHomeView({ client, userId, deps, statusBanner }) {
  /** @type {number | null} */
  let turnCount = null;
  try {
    turnCount = await getHistoryTurnCount(userId, { convoStore: deps.convoStore });
  } catch (err) {
    logger.warn({ err, userId }, 'Failed to read conversation turn count for App Home');
  }

  const view = buildHomeView({
    botName: deps.botName || 'Data',
    backend: deps.chat.backend || 'unknown',
    model: deps.chat.model || 'default',
    turnCount,
    memoryTtlHours: deps.memoryTtlHours ?? DEFAULT_MEMORY_TTL_HOURS,
    statusBanner,
  });

  await client.views.publish({ user_id: userId, view });
  return view;
}

/**
 * Safely publish the App Home view, logging any Slack API failure instead of
 * bubbling an unhandled rejection out of a Bolt listener.
 * @param {{
 *   client: SlackViewsClient,
 *   userId: string,
 *   deps: Pick<AppDeps, 'botName' | 'chat' | 'convoStore' | 'memoryTtlHours'>,
 *   statusBanner?: string,
 *   errorMessage: string,
 * }} params
 * @returns {Promise<void>}
 */
async function safePublishHomeView({ client, userId, deps, statusBanner, errorMessage }) {
  try {
    await publishHomeView({ client, userId, deps, statusBanner });
  } catch (err) {
    logger.error({ err, userId }, errorMessage);
  }
}

/**
 * Handle Slack's `app_home_opened` event by publishing the dashboard when the
 * user opens the Home tab (ignoring switches to the Messages tab).
 * @param {{
 *   event: AppHomeOpenedEvent,
 *   client: SlackViewsClient,
 *   deps: Pick<AppDeps, 'botName' | 'chat' | 'convoStore' | 'memoryTtlHours'>,
 * }} params
 * @returns {Promise<void>}
 */
export async function handleHomeOpened({ event, client, deps }) {
  if (!event?.user) return;
  if (event.tab && event.tab !== 'home') return;
  await safePublishHomeView({
    client,
    userId: event.user,
    deps,
    errorMessage: 'Failed to publish App Home view on app_home_opened',
  });
}

/**
 * Handle the "Clear My Memory" Home button: wipe DM conversation history and
 * refresh the Home tab with a confirmation banner.
 * @param {{
 *   ack: () => Promise<void>,
 *   body: BlockActionBody,
 *   client: SlackViewsClient,
 *   deps: Pick<AppDeps, 'botName' | 'chat' | 'convoStore' | 'memoryTtlHours'>,
 * }} params
 * @returns {Promise<void>}
 */
export async function handleHomeClearMemory({ ack, body, client, deps }) {
  await ack();
  const userId = body?.user?.id;
  if (!userId) return;

  let statusBanner =
    ':broom: *Memory cleared.* My memory of our previous conversation has been erased.';
  try {
    await clearHistory(userId, { convoStore: deps.convoStore });
    logger.info({ userId }, 'Cleared conversation history via App Home button');
  } catch (err) {
    logger.error({ err, userId }, 'Failed to clear conversation history from App Home');
    statusBanner =
      ':warning: Unable to clear your conversation history right now. Please try again.';
  }

  await safePublishHomeView({
    client,
    userId,
    deps,
    statusBanner,
    errorMessage: 'Failed to refresh App Home view after Clear My Memory',
  });
}

/**
 * Handle the "Tell a Dad Joke" Home button: fetch a dad joke and display it in
 * the refreshed Home view.
 * @param {{
 *   ack: () => Promise<void>,
 *   body: BlockActionBody,
 *   client: SlackViewsClient,
 *   deps: Pick<AppDeps, 'botName' | 'chat' | 'convoStore' | 'memoryTtlHours'>,
 *   fetchImpl?: FetchLike,
 *   retryOptions?: RetryOptions,
 *   rng?: () => number,
 * }} params
 * @returns {Promise<void>}
 */
export async function handleHomeDadJoke({
  ack,
  body,
  client,
  deps,
  fetchImpl = fetch,
  retryOptions,
  rng = Math.random,
}) {
  await ack();
  const userId = body?.user?.id;
  if (!userId) return;

  let statusBanner;
  try {
    const rawJoke = await fetchDadJoke(fetchImpl, retryOptions);
    const { joke, zinger } = formatDadJoke(rawJoke, rng);
    statusBanner = `:laughing: *Dad Joke*\n${joke}${zinger}`;
  } catch (err) {
    logger.error({ err, userId }, 'Failed to fetch dad joke from App Home');
    statusBanner = `:warning: ${GENERIC_ERROR_TEXT}`;
  }

  await safePublishHomeView({
    client,
    userId,
    deps,
    statusBanner,
    errorMessage: 'Failed to refresh App Home view after Tell a Dad Joke',
  });
}

/**
 * Handle the "Refresh" Home button: re-read current memory count and republish
 * the App Home dashboard.
 * @param {{
 *   ack: () => Promise<void>,
 *   body: BlockActionBody,
 *   client: SlackViewsClient,
 *   deps: Pick<AppDeps, 'botName' | 'chat' | 'convoStore' | 'memoryTtlHours'>,
 * }} params
 * @returns {Promise<void>}
 */
export async function handleHomeRefresh({ ack, body, client, deps }) {
  await ack();
  const userId = body?.user?.id;
  if (!userId) return;

  await safePublishHomeView({
    client,
    userId,
    deps,
    statusBanner: ':arrows_counterclockwise: Dashboard refreshed.',
    errorMessage: 'Failed to refresh App Home view',
  });
}
