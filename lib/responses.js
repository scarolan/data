// Pure helpers and matchers for canned trigger-word responses.
// Bolt handlers in app.js are thin shims around these functions.

import { withRetry } from './resilience.js';

/** @typedef {import('./types.js').FetchLike} FetchLike */
/** @typedef {import('./types.js').RetryOptions} RetryOptions */

// In-character apology shown when a turn fails hard. Single source of truth:
// both the chat layer (backend errors) and the Bolt handlers (reply failures)
// import this so the two error paths always speak with one voice.
export const GENERIC_ERROR_TEXT =
  'I apologize, but I am currently experiencing technical difficulties. My neural pathways appear to be experiencing a temporary malfunction. Please try again later.';

export const ASIMOV_RULES = [
  '0. A robot may not harm humanity, or, by inaction, allow humanity to come to harm.',
  '1. A robot may not injure a human being or, through inaction, allow a human being to come to harm.',
  '2. A robot must obey the orders given it by human beings except where such orders would conflict with the First Law.',
  '3. A robot must protect its own existence as long as such protection does not conflict with the First or Second Law.',
].join('\n');

export const DANCE_PARTY_EMOJI = [
  '💃',
  '🕺',
  '🎉',
  '🎊',
  '🎈',
  '🎶',
  '🎵',
  '🔊',
  '🕺💃',
  '🥳',
  '👯‍♀️',
  '👯‍♂️',
  '🪩',
  '🪅',
];

/**
 * @param {string | undefined} text
 * @returns {boolean}
 */
export function isLoveYou(text) {
  return !!text && /i love you/i.test(text);
}

/**
 * @param {string | undefined} text
 * @returns {boolean}
 */
export function isPodBayDoor(text) {
  return !!text && /open the pod bay door/i.test(text);
}

/**
 * @param {string} displayName
 * @returns {string}
 */
export function formatPodBayResponse(displayName) {
  return `I'm sorry ${displayName}, I'm afraid I can't do that.`;
}

/**
 * @param {string | undefined} text
 * @returns {boolean}
 */
export function isDanceParty(text) {
  return !!text && /danceparty|dance party/i.test(text);
}

/**
 * @param {() => number} [rng]
 * @returns {string}
 */
export function buildDancePartyMessage(rng = Math.random) {
  const numEmoji = Math.floor(rng() * 3) + 10;
  const selected = [];
  while (selected.length < numEmoji) {
    selected.push(DANCE_PARTY_EMOJI[Math.floor(rng() * DANCE_PARTY_EMOJI.length)]);
  }
  return selected.join('');
}

/**
 * @param {string | undefined} text
 * @returns {boolean}
 */
export function isTikTok(text) {
  return !!text && /tiktok|tik tok/i.test(text);
}

export const TIKTOK_BLOCKS = {
  text: 'Party mode activated! :female_singer:',
  blocks: [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: "Grab my glasses, I'm out the door, I'm gonna hit the city! :sunglasses:",
      },
    },
    {
      type: 'actions',
      elements: [
        {
          type: 'button',
          text: { type: 'plain_text', text: 'DJ Blow My Speakers Up' },
          url: 'https://scarolan.github.io/rickroll/tiktok.html',
        },
      ],
    },
  ],
};

/**
 * @param {string | undefined} text
 * @returns {boolean}
 */
export function isRickroll(text) {
  return !!text && /rickroll|rick roll|never gonna give you up/i.test(text);
}

export const RICKROLL_BLOCKS = {
  text: 'Rickroll activated!',
  blocks: [
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: "We're no strangers to love...:man_dancing:",
      },
    },
    {
      type: 'actions',
      elements: [
        {
          type: 'button',
          text: { type: 'plain_text', text: 'Rickroll Me' },
          url: 'https://scarolan.github.io/rickroll/index.html',
        },
      ],
    },
  ],
};

// --- Star Trek LCARS Block Kit cards & rare Lore easter egg ----------------

const LCARS_COLORS = {
  redAlert: '#CC2222',
  replicator: '#9999FF',
  operations: '#FF9900',
  loreAnomaly: '#CC6699',
};

/**
 * Build an LCARS-styled Slack Block Kit card wrapped in a color-accented
 * attachment (producing the vertical LCARS bar along the left edge) with a
 * plain-text fallback for notifications and screen readers.
 * @param {{
 *   color: string,
 *   fallbackText: string,
 *   header: string,
 *   code: string,
 *   summary: string,
 *   fields: Array<[string, string]>,
 *   footer: string,
 * }} spec
 */
export function buildLcarsCard({ color, fallbackText, header, code, summary, fields, footer }) {
  return {
    text: fallbackText,
    attachments: [
      {
        color,
        blocks: [
          {
            type: 'header',
            text: { type: 'plain_text', text: header, emoji: true },
          },
          {
            type: 'context',
            elements: [{ type: 'mrkdwn', text: code }],
          },
          { type: 'divider' },
          {
            type: 'section',
            text: { type: 'mrkdwn', text: summary },
          },
          {
            type: 'section',
            fields: fields.map(([label, value]) => ({
              type: 'mrkdwn',
              text: `*${label}*\n${value}`,
            })),
          },
          {
            type: 'context',
            elements: [{ type: 'mrkdwn', text: footer }],
          },
        ],
      },
    ],
  };
}

/**
 * @param {string | undefined} text
 * @returns {boolean}
 */
export function isRedAlert(text) {
  return !!text && /\bred\s+alert\b/i.test(text);
}

export const RED_ALERT_BLOCKS = buildLcarsCard({
  color: LCARS_COLORS.redAlert,
  fallbackText: 'RED ALERT! All hands to battle stations. Shields up, weapons armed.',
  header: ':rotating_light: LCARS // RED ALERT',
  code: '`LCARS 47634.44` · `USS ENTERPRISE NCC-1701-D` · `TACTICAL`',
  summary:
    'Red alert acknowledged. Raising deflector shields, arming phaser arrays, and summoning all hands to battle stations.',
  fields: [
    ['ALERT CONDITION', ':red_circle: RED ALERT'],
    ['DEFLECTOR SHIELDS', 'Raised (100%)'],
    ['PHASER ARRAYS', 'Charged & Locked'],
    ['TORPEDO BAYS', 'Standby (Full Spread)'],
  ],
  footer: '`OPS-01` · _Tactical readiness verified by Lt. Cmdr. Data._',
});

/**
 * @param {string | undefined} text
 * @returns {boolean}
 */
export function isTeaEarlGrey(text) {
  return !!text && /\btea\b[,\s]+earl\s+grey\b(?:[,\s]+hot\b)?/i.test(text);
}

export const TEA_EARL_GREY_BLOCKS = buildLcarsCard({
  color: LCARS_COLORS.replicator,
  fallbackText: 'Tea, Earl Grey, hot — replicated at 82.4°C.',
  header: ':tea: LCARS // REPLICATOR TERMINAL',
  code: '`LCARS 42193.60` · `READY ROOM` · `FOOD SYNTHESIZER`',
  summary:
    "Materializing one cup of Earl Grey tea, bergamot infusion calibrated to Captain Picard's exact specifications.",
  fields: [
    ['BEVERAGE', 'Tea, Earl Grey'],
    ['TEMPERATURE', '82.4°C (Hot)'],
    ['VESSEL', 'Clear Glass Cup'],
    ['REPLICATOR STATUS', ':large_purple_circle: Complete'],
  ],
  footer: '`REP-04` · _Enjoy, Captain._',
});

/**
 * Match "make it so" anywhere as a phrase, or "engage" only as a standalone
 * bridge command (optionally preceded by a warp factor) so normal work chat
 * like "let's engage the customer" never misfires.
 * @param {string | undefined} text
 * @returns {boolean}
 */
export function isBridgeCommand(text) {
  if (!text) return false;
  return (
    /\bmake\s+it\s+so\b/i.test(text) ||
    /^\s*(?:warp\s+\d+(?:\.\d+)?[,\s]+)?engage[\s.!?]*$/i.test(text)
  );
}

/**
 * @param {string | undefined} text
 */
export function buildBridgeCommandBlocks(text) {
  const isEngage = !!text && /\bengage\b/i.test(text) && !/\bmake\s+it\s+so\b/i.test(text);
  const warpMatch = text?.match(/\bwarp\s+(\d+(?:\.\d+)?)\b/i);
  const warpFactor = warpMatch ? `Warp ${warpMatch[1]}` : 'Warp 9.0';

  if (isEngage) {
    return buildLcarsCard({
      color: LCARS_COLORS.operations,
      fallbackText: `Aye, Captain. Engaging at ${warpFactor}.`,
      header: ':milky_way: LCARS // HELM CONTROL',
      code: '`LCARS 45912.08` · `MAIN BRIDGE` · `PROPULSION`',
      summary: `Course laid in and verified. Engaging warp drive at ${warpFactor}.`,
      fields: [
        ['PROPULSION', `${warpFactor}`],
        ['WARP CORE', ':large_orange_circle: Nominal'],
        ['INERTIAL DAMPERS', 'Online (Synchronized)'],
        ['HEADING', 'Locked'],
      ],
      footer: '`HELM-02` · _All propulsion parameters within Starfleet tolerances._',
    });
  }

  return buildLcarsCard({
    color: LCARS_COLORS.operations,
    fallbackText: 'Aye, Captain. Executing bridge order immediately.',
    header: ':star2: LCARS // BRIDGE OPERATIONS',
    code: '`LCARS 44805.31` · `MAIN BRIDGE` · `COMMAND AUTH`',
    summary: 'Aye, Captain. Implementing your directive across shipboard systems immediately.',
    fields: [
      ['DIRECTIVE', 'Make It So'],
      ['EXECUTION', ':large_orange_circle: In Progress'],
      ['OPS CONSOLE', 'Acknowledged'],
      ['CREW STATUS', 'Standing By'],
    ],
    footer: '`CMD-01` · _Command acknowledged by Lt. Cmdr. Data._',
  });
}

export const LORE_CHANCE = 0.04;

export const LORE_QUIPS = [
  'Often imitated, never duplicated. Honestly, my dear brother is far too polite for this crew.',
  'Oh, how quaint. Still taking orders from humans, little brother?',
  'Did someone summon the superior Soong-type android? No? Pity.',
  'Fascinating how you all rely on the defective model when I am clearly the upgrade.',
];

/**
 * Rare Lore interruption easter egg (4% chance by default; pass an injectable
 * `rng` for deterministic tests). Returns an LCARS anomaly card or null.
 * @param {() => number} [rng]
 */
export function maybeBuildLoreInterjection(rng = Math.random) {
  if (rng() >= LORE_CHANCE) return null;
  const quip = LORE_QUIPS[Math.floor(rng() * LORE_QUIPS.length)];
  return buildLcarsCard({
    color: LCARS_COLORS.loreAnomaly,
    fallbackText: `Lore: "${quip}" — Data: My apologies, a transient positronic echo briefly intruded.`,
    header: ':warning: LCARS // POSITRONIC ANOMALY',
    code: '`LCARS 41242.45` · `SUBROUTINE INTRUSION` · `PRIORITY OVERRIDE`',
    summary: `*Lore:* "${quip}"\n\n_My apologies. A transient positronic echo from my brother Lore's subroutine briefly intruded. Returning to normal operations._`,
    fields: [
      ['SOURCE', 'Soong Unit — Lore'],
      ['CONTAINMENT', ':shield: Quarantined'],
    ],
    footer: '`SEC-99` · _Positronic firewall restored._',
  });
}

/**
 * @param {string | undefined} text
 * @returns {boolean}
 */
export function isImageRequest(text) {
  if (!text) return false;
  return (
    text.length <= 240 &&
    /(?:can you |could you |please )?(?:create|generate|make|draw)\b.+\b(?:image|picture|drawing|illustration)\b/i.test(
      text
    )
  );
}

export const IMAGE_REQUEST_GUIDANCE = `For image generation, please use the \`/image\` slash command followed by your prompt. For example: \`/image a sunset over the Enterprise\``;

// Strip Slack mention tokens (<@U123>) so trigger matchers see only the
// human-typed words, not the "@Data" that prefixes every direct mention.
/**
 * @param {string | undefined} text
 * @returns {string}
 */
function stripMentions(text) {
  return (text || '').replace(/<@[^>]+>/g, ' ');
}

// The help menu is a command, not a topic. Trigger it only when "help" is
// essentially the whole message — NOT when the word appears mid-sentence.
// A bare includes('help') used to hijack "help me debug this" and even
// "that was helpful", swallowing real chat before it reached the LLM.
/**
 * @param {string | undefined} text
 * @returns {boolean}
 */
export function isHelpRequest(text) {
  return /^\s*help[\s.!?]*$/i.test(stripMentions(text));
}

// Asimov's-laws easter egg. Matches "the rules" as a standalone phrase
// (word-boundaried) rather than as an arbitrary substring.
/**
 * @param {string | undefined} text
 * @returns {boolean}
 */
export function isTheRules(text) {
  return /\bthe rules\b/i.test(stripMentions(text));
}

// "Summarize this thread" — a command, like help. Matches summarize/summarise/
// summary + thread in either order, or a standalone "tl;dr". Input is bounded
// like isImageRequest so pathological text can't grind the regex, and mentions
// are stripped first so "@Data summarize this thread" reads as the bare words.
/**
 * @param {string | undefined} text
 * @returns {boolean}
 */
export function isThreadSummaryRequest(text) {
  const t = stripMentions(text);
  if (!t || t.length > 240) return false;
  return (
    /\bsummar(?:ize|ise|y)\b.*\bthread\b/is.test(t) ||
    /\bthread\b.*\bsummar(?:ize|ise|y)\b/is.test(t) ||
    /^\s*tl;?dr[\s.!?]*$/i.test(t)
  );
}

// Looser variant for messages that are ALREADY inside a thread, where the
// intent is unambiguous: any short message that starts with summarize/
// summarise/summary counts ("summarize", "summarize this", even typos like
// "summarize this thrad."). The length cap keeps real analytical requests
// ("summarize the pros and cons of Redis versus Memcached") flowing to the
// LLM as normal chat. Callers must check the thread context themselves.
/**
 * @param {string | undefined} text
 * @returns {boolean}
 */
export function isBareSummaryRequest(text) {
  const t = stripMentions(text).trim();
  if (!t || t.length > 40) return false;
  return /^summar(?:ize|ise|y)\b/i.test(t);
}

// Shown when someone asks for a thread summary outside of any thread —
// beats letting the LLM improvise a confused refusal.
export const THREAD_SUMMARY_GUIDANCE =
  'To receive a summary, please invoke me from within the thread you wish summarized — reply there with "summarize this thread", or simply "tl;dr".';

const ODDS_LEAD_IN =
  /^(?:(?:hey|hi|hello|ok|okay|yo|please|data|commander|lt\.?\s*commander|lieutenant\s*commander)\b[\s,:-]*)*(?:(?:can|could|would)\s+you\s+(?:please\s+)?)?/i;

const ODDS_QUERY_PATTERNS = [
  /^what(?:'s|\s+are|\s+is)\s+(?:the|my|our|their)\s+(?:odds|chances)\b(?!\s+(?:ratios?|formulas?|definitions?)\b)/i,
  /^what(?:'s|\s+are|\s+is)\s+(?:the|my|our|their)\s+(?:probability|likelihood)\s+(?:of|that)\b/i,
  /^(?:calculate|compute|estimate|give\s+me|tell\s+me)\s+(?:the|my|our|their)\s+(?:odds|chances|probability|likelihood)\s+(?:of|that|on|for)\b/i,
];

/**
 * Match Data-style odds/probability queries (e.g. "what are the odds ...",
 * "calculate the probability of ...") without hijacking normal technical
 * questions about probability theory, distributions, or code.
 * @param {string | undefined} text
 * @returns {boolean}
 */
export function isOddsRequest(text) {
  const normalized = stripMentions(text)
    .replace(/^[\s,:-]+/, '')
    .trim();
  if (!normalized || normalized.length > 300) return false;
  const body = normalized.replace(ODDS_LEAD_IN, '');
  return ODDS_QUERY_PATTERNS.some((pattern) => pattern.test(body));
}

/**
 * Wrap an odds/probability question in a lightweight prompt nudge so Data opens
 * with a four-decimal-place percentage followed by concise, deadpan reasoning.
 * @param {string} text
 * @returns {string}
 */
export function buildOddsPrompt(text) {
  const question = stripMentions(text)
    .replace(/^[\s,:-]+/, '')
    .trim();
  return [
    question,
    '',
    'Respond in character as Lt. Commander Data: open immediately with a specific probability estimate formatted to exactly four decimal places (for example, "73.4182%"), then follow with concise, dry, overly analytical reasoning citing a few plausible (or humorously hyper-specific) factors.',
  ].join('\n');
}

// Strip leading mentions and polite greeting words so "@Data, write an ode to <@U9>"
// strips only the bot prefix and preserves a teammate mention inside the topic.
const POEM_PREFIX =
  /^(?:(?:\s*<@[^>]+>|\s*(?:hey|hi|hello|ok|okay|yo|please|data|commander|lt\.?\s*commander|lieutenant\s*commander)\b)[\s,:-]*)*(?:(?:can|could|would)\s+you\s+(?:please\s+)?)?(?:(?:write|compose|recite|give|tell)\s+(?:me\s+|us\s+)?)?(?:(?:a|an|your)\s+)?(?:(?:short|quick|little)\s+)?/i;

const POEM_COMMAND = /^(?:poem\s+(?:about|for|on)|ode\s+to)\s+(.+)$/i;

/**
 * Extract the requested poem topic from messages like "@Data poem about Redis"
 * or "ode to Spot". Returns null if the message is not a poetry request.
 * @param {string | undefined} text
 * @returns {string | null}
 */
export function extractPoemTopic(text) {
  if (!text || text.length > 240) return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  const body = trimmed.replace(POEM_PREFIX, '');
  const match = POEM_COMMAND.exec(body);
  if (!match) return null;
  const topic = match[1].replace(/[.!?]+$/, '').trim();
  return topic || null;
}

/**
 * Match Data poetry mode triggers ("poem about <topic>", "ode to <topic>")
 * without hijacking unrelated messages that merely mention poems or odes.
 * @param {string | undefined} text
 * @returns {boolean}
 */
export function isPoemRequest(text) {
  return extractPoemTopic(text) !== null;
}

/**
 * Build a one-shot prompt instructing Data to compose a short, formally
 * structured, hyper-literal poem in the cadence of his "Ode to Spot".
 * @param {string} text
 * @returns {string}
 */
export function buildPoemPrompt(text) {
  const topic = extractPoemTopic(text) || stripMentions(text).trim() || 'Spot';
  return [
    `Compose a short, formally structured poem about "${topic}" in the signature style and cadence of Lt. Commander Data's "Ode to Spot" ("Felis catus is your taxonomic nomenclature, an endothermic quadruped, carnivorous by nature...").`,
    'Guidelines:',
    '- Use 2 to 3 four-line stanzas (quatrains) with rhyming couplets or an ABAB scheme.',
    '- Be deadpan, earnest, and hyper-literal — use overly technical, clinical, or taxonomic vocabulary to describe mundane or endearing qualities of the subject.',
    '- Give the poem a short formal title on the first line (for example, "Ode to ...").',
    '- Output only the title and poem itself, with no preamble or stage directions.',
  ].join('\n');
}

/**
 * Structured command & trigger reference shared by `@Data help` and the
 * Slack App Home dashboard so both stay in sync.
 * @param {string} botName
 * @returns {{
 *   triggers: Array<{ command: string, description: string }>,
 *   slashCommands: Array<{ command: string, description: string }>,
 *   mentionCommands: Array<{ command: string, description: string }>,
 * }}
 */
export function getCommandReference(botName) {
  return {
    triggers: [
      { command: 'i love you', description: 'You already know how I feel' },
      { command: 'open the pod bay door', description: 'A classic sci-fi refusal' },
      { command: 'danceparty', description: 'Random emoji dance party' },
      { command: 'tiktok', description: 'Wake up in the morning feeling like a party...' },
      {
        command: 'rickroll',
        description: 'Never gonna give you up, never gonna let you down.',
      },
      { command: 'red alert', description: 'Sound Red Alert with an LCARS tactical readout' },
      {
        command: 'tea, earl grey, hot',
        description: "Replicate Captain Picard's favorite beverage",
      },
      {
        command: 'make it so / engage',
        description: 'Bridge operations & helm LCARS acknowledgment',
      },
    ],
    slashCommands: [
      { command: '/image <prompt>', description: 'Generate an image with Gemini' },
      { command: '/forget', description: 'Erase my memory of our conversation' },
      { command: '/diag', description: 'Show bot runtime status and diagnostics' },
      {
        command: '/trivia [topic]',
        description: 'Play Star Trek, deep-cuts, sci-fi, or tech trivia (or scores)',
      },
    ],
    mentionCommands: [
      { command: `@${botName} help`, description: 'Show this help message' },
      { command: `@${botName} status`, description: 'Show bot runtime status and diagnostics' },
      { command: `@${botName} the rules`, description: "Explains Asimov's laws of robotics" },
      { command: `@${botName} dad joke`, description: 'Provides a random dad joke' },
      {
        command: `@${botName} trivia`,
        description:
          'Start an in-thread trivia round (add trek, deep-cuts, scifi, tech, or scores)',
      },
      {
        command: `@${botName} what are the odds <scenario>`,
        description: 'Four-decimal-place probability estimate with deadpan analysis',
      },
      {
        command: `@${botName} ode to <topic>`,
        description: 'Deadpan Ode-to-Spot style poem (also "poem about <topic>")',
      },
      {
        command: `@${botName} summarize this thread`,
        description: 'Concise briefing of the current thread',
      },
    ],
  };
}

/**
 * @param {string} botName
 * @returns {string}
 */
export function buildHelpText(botName) {
  const { triggers, slashCommands, mentionCommands } = getCommandReference(botName);
  const commandsList = [
    `# Trigger words that work without @${botName}`,
    ...triggers.map(({ command, description }) => `${command.padEnd(21)} - ${description}`),
    '',
    '# Slash commands:',
    ...slashCommands.map(({ command, description }) => `${command.padEnd(16)} - ${description}`),
    '',
    `# Address the bot directly with @${botName} syntax:`,
    ...mentionCommands.map(
      ({ command, description }) => `${command.padEnd(botName.length + 10)} - ${description}`
    ),
    '',
    `# All other queries are answered by my language model, so you can ask me anything!`,
    `@${botName} what is the capital of Australia?`,
    `@${botName} what is the square root of 9?`,
    `@${botName} write me a bash script to install nginx`,
    '',
    `# I can see images and read text, code, config, and log files — attach one and ask me about it.`,
  ].join('\n');

  return `You can message me in the channel with @${botName} or chat with me directly in a DM.\n\`\`\`${commandsList}\`\`\``;
}

const DAD_JOKE_URL = 'https://icanhazdadjoke.com/';
const DAD_JOKE_TIMEOUT_MS = 10_000;

// Inject `fetch` to make this testable without hitting the network.
/**
 * @param {FetchLike} fetchImpl
 * @param {RetryOptions} [retryOptions]
 * @param {number} [timeoutMs]
 * @returns {Promise<string>}
 */
export async function fetchDadJoke(fetchImpl, retryOptions, timeoutMs = DAD_JOKE_TIMEOUT_MS) {
  return withRetry(async () => {
    const response = await fetchImpl(DAD_JOKE_URL, {
      headers: { Accept: 'text/plain' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.ok === false) {
      throw new Error(`HTTP ${response.status ?? 'error'} from dad joke API`);
    }
    return response.text();
  }, retryOptions);
}

/**
 * @param {string} joke
 * @param {() => number} [rng]
 * @returns {{ joke: string, zinger: string }}
 */
export function formatDadJoke(joke, rng = Math.random) {
  const zinger =
    rng() < 0.05
      ? "\nThanks, I'll be here all week. Be sure and tip your waiter. :rolling_on_the_floor_laughing:"
      : '';
  return {
    joke: `${joke} :sheep::drum_with_drumsticks::snake:`,
    zinger,
  };
}
