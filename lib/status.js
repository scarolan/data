// Runtime status and diagnostics for `/diag` and `@Data status`.
// Reports active backend/model, streaming state, caller memory turns + TTL,
// process uptime, and Redis store health in Data's voice without ever exposing
// tokens, API keys, or credentialed URLs.

import { getHistoryTurnCount } from './chat.js';
import { logger, scrubString } from './logger.js';
import { withTimeout } from './resilience.js';
import { buildLcarsCard } from './responses.js';

/** @typedef {import('./types.js').AppDeps} AppDeps */
/** @typedef {import('./types.js').CommandHandlerArgs} CommandHandlerArgs */
/** @typedef {import('./types.js').IncomingSlackMessage} IncomingSlackMessage */
/** @typedef {import('./types.js').SayFn} SayFn */

/**
 * @typedef {{
 *   botName: string,
 *   backend: string,
 *   model: string,
 *   streamReplies: boolean,
 *   turnCount: number | null,
 *   dmTurnCount: number | null,
 *   channelTurnCount: number | null,
 *   memoryTtlHours: number,
 *   uptimeSeconds: number,
 *   redisStatus: 'ok' | 'degraded',
 *   redisLatencyMs: number | null,
 *   redisError?: string,
 * }} StatusDiagnostics
 */

const DEFAULT_MEMORY_TTL_HOURS = 24;
const DEFAULT_REDIS_TIMEOUT_MS = 3_000;
const MAX_ERROR_REASON_LENGTH = 80;

const LCARS_STATUS_COLORS = {
  nominal: '#3399CC',
  degraded: '#CC6600',
};

const EXTRA_SECRET_PATTERNS = [
  { pattern: /\bsk-[A-Za-z0-9_-]{16,}\b/g, replacement: '[REDACTED]' },
  {
    pattern: /\b([a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi,
    replacement: '$1[REDACTED]@',
  },
  {
    pattern: /\b(api[_-]?key|token|password|passwd|secret)(\s*[:=]\s*)[^\s&;,]+/gi,
    replacement: '$1$2[REDACTED]',
  },
];

/**
 * Strip Slack mention tokens (<@U123>) so trigger matching sees only human text.
 * @param {string | undefined} text
 * @returns {string}
 */
function stripMentions(text) {
  return (text || '').replace(/<@[^>]+>/g, ' ');
}

/**
 * Match standalone status/diagnostics requests (`@Data status`, `@Data status report`,
 * `@Data system status`, `@Data diag`, `@Data diagnostics`) without hijacking normal
 * sentences that merely mention the word "status" or "diagnostics".
 * @param {string | undefined} text
 * @returns {boolean}
 */
export function isStatusRequest(text) {
  return /^\s*(?:system\s+status|status(?:\s+report)?|diag(?:nostics)?)[\s.!?]*$/i.test(
    stripMentions(text)
  );
}

/**
 * Scrub tokens, API keys, and credentialed URLs from any diagnostic string before
 * rendering it to Slack.
 * @param {unknown} value
 * @returns {string}
 */
export function sanitizeDiagnosticText(value) {
  let out = scrubString(String(value ?? ''));
  for (const { pattern, replacement } of EXTRA_SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out.replace(/\s+/g, ' ').trim();
}

/**
 * Sanitize and bound an error message for degraded status display.
 * @param {unknown} err
 * @returns {string}
 */
function sanitizeErrorReason(err) {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const cleaned = sanitizeDiagnosticText(raw);
  if (!cleaned) return 'store unreachable';
  if (cleaned.length <= MAX_ERROR_REASON_LENGTH) return cleaned;
  return `${cleaned.slice(0, MAX_ERROR_REASON_LENGTH - 1)}…`;
}

/**
 * Format process uptime in seconds into a compact human-readable duration.
 * @param {number} seconds
 * @returns {string}
 */
export function formatUptime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0s';
  const total = Math.floor(seconds);
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const secs = total % 60;

  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m ${secs}s`;
  if (minutes > 0) return `${minutes}m ${secs}s`;
  return `${secs}s`;
}

/**
 * Format memory TTL hours consistently (`1 hour` vs `24 hours`).
 * @param {number} hours
 * @returns {string}
 */
function formatMemoryTtl(hours) {
  return hours === 1 ? '1 hour' : `${hours} hours`;
}

/**
 * Format caller memory turn count for display.
 * @param {StatusDiagnostics} diagnostics
 * @returns {string}
 */
function formatMemoryTurns(diagnostics) {
  if (diagnostics.turnCount === null) return 'Unavailable';
  const dm = diagnostics.dmTurnCount ?? diagnostics.turnCount;
  const ch = diagnostics.channelTurnCount ?? 0;
  if (ch > 0 && dm > 0) {
    return `${diagnostics.turnCount} turns (${ch} channel, ${dm} DM)`;
  }
  if (ch > 0) {
    return ch === 1 ? '1 turn (channel)' : `${ch} turns (channel)`;
  }
  return dm === 1 ? '1 turn' : `${dm} turns`;
}

/**
 * Probe convoStore (Redis) and gather live runtime diagnostics for the caller.
 * Never throws on store failures; reports degraded status instead.
 * @param {{
 *   deps: Pick<AppDeps, 'botName' | 'chat' | 'convoStore' | 'streamReplies' | 'memoryTtlHours'>,
 *   userId?: string,
 *   channelId?: string,
 *   channelType?: string,
 *   uptimeSeconds?: number,
 *   redisTimeoutMs?: number,
 *   now?: () => number,
 * }} params
 * @returns {Promise<StatusDiagnostics>}
 */
export async function collectStatusDiagnostics({
  deps,
  userId,
  channelId,
  channelType,
  uptimeSeconds = process.uptime(),
  redisTimeoutMs = DEFAULT_REDIS_TIMEOUT_MS,
  now = Date.now,
}) {
  const botName = sanitizeDiagnosticText(deps.botName || 'Data') || 'Data';
  const backend = sanitizeDiagnosticText(deps.chat?.backend || 'unknown') || 'unknown';
  const model = sanitizeDiagnosticText(deps.chat?.model || 'default') || 'default';
  const streamReplies = Boolean(deps.streamReplies);
  const memoryTtlHours = deps.memoryTtlHours ?? DEFAULT_MEMORY_TTL_HOURS;

  const base = {
    botName,
    backend,
    model,
    streamReplies,
    memoryTtlHours,
    uptimeSeconds,
  };

  const probeStart = now();
  try {
    await withTimeout(deps.convoStore.get('__health__'), redisTimeoutMs, 'Redis health check');
    const redisLatencyMs = Math.max(0, Math.round(now() - probeStart));

    const dmTurnCount = await withTimeout(
      getHistoryTurnCount(userId, { convoStore: deps.convoStore }),
      redisTimeoutMs,
      'Memory turn count'
    );
    const shouldCheckChannel =
      Boolean(channelId) &&
      channelType !== 'im' &&
      channelType !== 'mpim' &&
      !channelId?.startsWith('D');
    const channelTurnCount = shouldCheckChannel
      ? await withTimeout(
          getHistoryTurnCount(userId, {
            convoStore: deps.convoStore,
            channelId,
            channelType: 'channel',
          }),
          redisTimeoutMs,
          'Channel memory turn count'
        )
      : 0;

    return {
      ...base,
      turnCount: dmTurnCount + channelTurnCount,
      dmTurnCount,
      channelTurnCount,
      redisStatus: 'ok',
      redisLatencyMs,
    };
  } catch (err) {
    logger.warn({ err, userId }, 'Redis connectivity check failed during status diagnostics');
    return {
      ...base,
      turnCount: null,
      dmTurnCount: null,
      channelTurnCount: null,
      redisStatus: 'degraded',
      redisLatencyMs: null,
      redisError: sanitizeErrorReason(err),
    };
  }
}

/**
 * Format collected diagnostics as an in-character LCARS Block Kit card with a
 * complete plain-text fallback. All dynamic values are scrubbed before display.
 * @param {StatusDiagnostics} diagnostics
 */
export function buildStatusResponse(diagnostics) {
  const botName = sanitizeDiagnosticText(diagnostics.botName || 'Data') || 'Data';
  const backend = sanitizeDiagnosticText(diagnostics.backend || 'unknown') || 'unknown';
  const model = sanitizeDiagnosticText(diagnostics.model || 'default') || 'default';
  const streamingLabel = diagnostics.streamReplies ? 'Enabled' : 'Disabled';
  const uptimeLabel = formatUptime(diagnostics.uptimeSeconds);
  const memoryLabel = formatMemoryTurns(diagnostics);
  const ttlLabel = formatMemoryTtl(diagnostics.memoryTtlHours);
  const isOk = diagnostics.redisStatus === 'ok';
  const safeReason = diagnostics.redisError ? sanitizeDiagnosticText(diagnostics.redisError) : '';

  const redisField = isOk
    ? diagnostics.redisLatencyMs !== null
      ? `:large_green_circle: Connected (${diagnostics.redisLatencyMs} ms)`
      : ':large_green_circle: Connected'
    : safeReason
      ? `:warning: Degraded (${safeReason})`
      : ':warning: Degraded';

  const redisFallback = isOk
    ? diagnostics.redisLatencyMs !== null
      ? `connected (${diagnostics.redisLatencyMs} ms)`
      : 'connected'
    : safeReason
      ? `degraded (${safeReason})`
      : 'degraded';

  const summary = isOk
    ? `All positronic subsystems are operating within normal Starfleet parameters. Current runtime telemetry for Lt. Commander ${botName} is displayed below.`
    : 'A degraded condition has been detected in long-term memory storage (Redis). Conversational processing remains available, though conversation memory persistence is currently impaired.';

  const fallbackText = isOk
    ? `Positronic diagnostics nominal — Backend: ${backend} (${model}) | Streaming: ${streamingLabel.toLowerCase()} | Memory: ${memoryLabel} (TTL: ${ttlLabel}) | Uptime: ${uptimeLabel} | Redis: ${redisFallback}`
    : `Positronic diagnostics degraded — Backend: ${backend} (${model}) | Streaming: ${streamingLabel.toLowerCase()} | Memory: ${memoryLabel} (TTL: ${ttlLabel}) | Uptime: ${uptimeLabel} | Redis: ${redisFallback}`;

  return buildLcarsCard({
    color: isOk ? LCARS_STATUS_COLORS.nominal : LCARS_STATUS_COLORS.degraded,
    fallbackText,
    header: isOk
      ? ':satellite: LCARS // POSITRONIC DIAGNOSTICS'
      : ':warning: LCARS // POSITRONIC DIAGNOSTICS (DEGRADED)',
    code: '`LCARS 47988.10` · `USS ENTERPRISE NCC-1701-D` · `DIAGNOSTICS`',
    summary,
    fields: [
      ['CHAT BACKEND', `\`${backend}\``],
      ['ACTIVE MODEL', `\`${model}\``],
      ['STREAMING REPLIES', streamingLabel],
      ['PROCESS UPTIME', uptimeLabel],
      ['YOUR MEMORY', memoryLabel],
      ['MEMORY TTL', ttlLabel],
      ['REDIS STORE', redisField],
      ['SUBSYSTEM STATUS', isOk ? ':large_green_circle: Nominal' : ':warning: Degraded'],
    ],
    footer: `\`DIAG-01\` · _Diagnostic telemetry verified by Lt. Cmdr. ${botName}._`,
  });
}

/**
 * Handle `@Data status` direct mentions by replying with the LCARS status card.
 * @param {{
 *   message: IncomingSlackMessage,
 *   say: SayFn,
 *   deps: Pick<AppDeps, 'botName' | 'chat' | 'convoStore' | 'streamReplies' | 'memoryTtlHours'>,
 * }} params
 * @returns {Promise<void>}
 */
export async function handleStatusMention({ message, say, deps }) {
  const diagnostics = await collectStatusDiagnostics({
    deps,
    userId: message.user,
    channelId: message.channel,
    channelType: message.channel_type,
  });
  await say(buildStatusResponse(diagnostics));
}

/**
 * Handle the ephemeral `/diag` slash command.
 * @param {{
 *   command: CommandHandlerArgs['command'],
 *   ack: CommandHandlerArgs['ack'],
 *   respond: CommandHandlerArgs['respond'],
 *   deps: Pick<AppDeps, 'botName' | 'chat' | 'convoStore' | 'streamReplies' | 'memoryTtlHours'>,
 * }} params
 * @returns {Promise<void>}
 */
export async function handleStatusCommand({ command, ack, respond, deps }) {
  try {
    await ack();
    const diagnostics = await collectStatusDiagnostics({
      deps,
      userId: command.user_id,
      channelId: command.channel_id,
    });
    await respond({
      ...buildStatusResponse(diagnostics),
      response_type: 'ephemeral',
    });
  } catch (error) {
    logger.error(
      { err: error, channelId: command.channel_id, userId: command.user_id },
      'Error in /diag command handling'
    );
    try {
      await respond({
        text: `❌ I was unable to complete my diagnostic scan: ${sanitizeErrorReason(error)}`,
        response_type: 'ephemeral',
      });
    } catch (respondError) {
      logger.error({ err: respondError }, 'Failed to send /diag error response');
    }
  }
}
