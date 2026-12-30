import test from 'node:test';
import assert from 'node:assert';

import {
  ASIMOV_RULES,
  DANCE_PARTY_EMOJI,
  GENERIC_ERROR_TEXT,
  IMAGE_REQUEST_GUIDANCE,
  LORE_CHANCE,
  LORE_QUIPS,
  RED_ALERT_BLOCKS,
  TEA_EARL_GREY_BLOCKS,
  buildBridgeCommandBlocks,
  buildDancePartyMessage,
  buildHelpText,
  buildLcarsCard,
  buildOddsPrompt,
  buildPoemPrompt,
  extractPoemTopic,
  fetchDadJoke,
  formatDadJoke,
  formatPodBayResponse,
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
} from '../lib/responses.js';

test('isLoveYou matches phrases case-insensitively', () => {
  assert.ok(isLoveYou('i love you'));
  assert.ok(isLoveYou('Hey I LOVE YOU robot'));
  assert.ok(!isLoveYou('i loved you yesterday'));
  assert.ok(!isLoveYou(''));
  assert.ok(!isLoveYou(undefined));
});

test('isPodBayDoor matches the HAL line', () => {
  assert.ok(isPodBayDoor('open the pod bay door'));
  assert.ok(isPodBayDoor('Please OPEN THE POD BAY DOOR HAL'));
  assert.ok(!isPodBayDoor('open the door'));
});

test('formatPodBayResponse interpolates the display name', () => {
  assert.strictEqual(formatPodBayResponse('Dave'), "I'm sorry Dave, I'm afraid I can't do that.");
});

test('isDanceParty matches with or without a space', () => {
  assert.ok(isDanceParty('danceparty'));
  assert.ok(isDanceParty('time for a Dance Party'));
  assert.ok(!isDanceParty('partyfoul'));
});

test('buildDancePartyMessage picks 10-12 emoji using injected rng', () => {
  // Deterministic rng: always 0 → first emoji each time, count is floor(0*3)+10 = 10.
  const zero = () => 0;
  const result = buildDancePartyMessage(zero);
  assert.strictEqual(result, DANCE_PARTY_EMOJI[0].repeat(10));

  // rng → 0.999 → count is floor(0.999*3)+10 = 12, all from the last index.
  const high = () => 0.999;
  const highResult = buildDancePartyMessage(high);
  assert.strictEqual(highResult, DANCE_PARTY_EMOJI[DANCE_PARTY_EMOJI.length - 1].repeat(12));
});

test('isTikTok and isRickroll match their trigger phrases', () => {
  assert.ok(isTikTok('tiktok'));
  assert.ok(isTikTok('tik tok please'));
  assert.ok(!isTikTok('clock'));

  assert.ok(isRickroll('rickroll me'));
  assert.ok(isRickroll('rick roll'));
  assert.ok(isRickroll('Never gonna give you up'));
  assert.ok(!isRickroll('rocknroll'));
});

test('isImageRequest catches several phrasings', () => {
  assert.ok(isImageRequest('can you create an image of a cat'));
  assert.ok(isImageRequest('please draw me a picture'));
  assert.ok(isImageRequest('generate an illustration of a sunset'));
  assert.ok(!isImageRequest(`please make ${'draw '.repeat(250)}this eventually become an image`));
  assert.ok(!isImageRequest('what is an image'));
  assert.ok(!isImageRequest(''));
});

test('isHelpRequest fires only when help is the whole command, not mid-sentence', () => {
  // The command itself — with or without the mention token / punctuation.
  assert.ok(isHelpRequest('help'));
  assert.ok(isHelpRequest('  HELP '));
  assert.ok(isHelpRequest('help!'));
  assert.ok(isHelpRequest('<@U12345> help'));
  // Must NOT hijack ordinary conversation that merely contains "help".
  assert.ok(!isHelpRequest('<@U12345> can you help me debug this?'));
  assert.ok(!isHelpRequest('that was really helpful, thanks'));
  assert.ok(!isHelpRequest('helping hand'));
  assert.ok(!isHelpRequest(''));
  assert.ok(!isHelpRequest(undefined));
});

test('isTheRules matches the phrase as a word, mention-stripped', () => {
  assert.ok(isTheRules('the rules'));
  assert.ok(isTheRules('<@U12345> what are the rules?'));
  assert.ok(!isTheRules('therules'));
  assert.ok(!isTheRules('the ruleset is long'));
  assert.ok(!isTheRules(''));
  assert.ok(!isTheRules(undefined));
});

test('IMAGE_REQUEST_GUIDANCE points at the /image slash command', () => {
  assert.match(IMAGE_REQUEST_GUIDANCE, /\/image/);
});

test('isThreadSummaryRequest matches summary phrasings, mention-stripped', () => {
  assert.ok(isThreadSummaryRequest('<@U12345> summarize this thread'));
  assert.ok(isThreadSummaryRequest('please summarise the thread'));
  assert.ok(isThreadSummaryRequest('can I get a summary of this thread?'));
  assert.ok(isThreadSummaryRequest('give me a thread summary'));
  assert.ok(isThreadSummaryRequest('<@U12345> tl;dr'));
  assert.ok(isThreadSummaryRequest('TLDR'));
});

test('isBareSummaryRequest matches short summarize-shaped commands, typos included', () => {
  assert.ok(isBareSummaryRequest('summarize'));
  assert.ok(isBareSummaryRequest('Summarize this'));
  assert.ok(isBareSummaryRequest('summarize this thrad.')); // the typo that inspired this
  assert.ok(isBareSummaryRequest('<@U12345> summarise it please'));
  assert.ok(isBareSummaryRequest('summary please'));
});

test('isBareSummaryRequest leaves real analytical requests to the LLM', () => {
  assert.ok(!isBareSummaryRequest('summarize the pros and cons of Redis versus Memcached'));
  assert.ok(!isBareSummaryRequest('can you summarize this?')); // does not start with it
  assert.ok(!isBareSummaryRequest('summarily dismissed'));
  assert.ok(!isBareSummaryRequest(''));
  assert.ok(!isBareSummaryRequest(undefined));
});

test('THREAD_SUMMARY_GUIDANCE tells the user how to invoke a summary', () => {
  assert.match(THREAD_SUMMARY_GUIDANCE, /summarize this thread/);
  assert.match(THREAD_SUMMARY_GUIDANCE, /tl;dr/);
});

test('isThreadSummaryRequest ignores non-commands and unbounded input', () => {
  assert.ok(!isThreadSummaryRequest('summarize this article'));
  assert.ok(!isThreadSummaryRequest('that thread was wild'));
  assert.ok(!isThreadSummaryRequest('the tldr of the movie is'));
  assert.ok(!isThreadSummaryRequest(`summarize ${'x'.repeat(300)} thread`));
  assert.ok(!isThreadSummaryRequest(''));
  assert.ok(!isThreadSummaryRequest(undefined));
});

test('buildHelpText interpolates the bot name and lists key commands', () => {
  const help = buildHelpText('Data');
  assert.match(help, /@Data/);
  assert.match(help, /i love you/);
  assert.match(help, /open the pod bay door/);
  assert.match(help, /danceparty/);
  assert.match(help, /tiktok/);
  assert.match(help, /rickroll/);
  assert.match(help, /red alert/);
  assert.match(help, /tea, earl grey, hot/);
  assert.match(help, /make it so/);
  assert.match(help, /\/image/);
  assert.match(help, /\/forget/);
  assert.match(help, /the rules/);
  assert.match(help, /dad joke/);
  assert.match(help, /what are the odds/);
  assert.match(help, /ode to <topic>/);
  assert.match(help, /summarize this thread/);
});

test('isPoemRequest and extractPoemTopic match poem/ode requests and preserve teammate mentions', () => {
  /** @type {Array<[string, string]>} */
  const cases = [
    ['<@U1> poem about Kubernetes', 'Kubernetes'],
    ['<@U1> ode to Spot', 'Spot'],
    ['<@U1> ode to <@U_GEORDI>', '<@U_GEORDI>'],
    ['Hey <@U1>, write a poem about Friday deploys!', 'Friday deploys'],
    ['Please compose an ode to my broken CI pipeline.', 'my broken CI pipeline'],
    ['Can you write me a short poem about coffee?', 'coffee'],
    ['ode to Spot', 'Spot'],
    ['Data, recite an ode to Earl Grey tea', 'Earl Grey tea'],
    ['poem for Geordi', 'Geordi'],
    ['can you give us an ode to TypeScript?', 'TypeScript'],
  ];
  for (const [input, expectedTopic] of cases) {
    assert.ok(isPoemRequest(input), `expected match for: ${input}`);
    assert.strictEqual(extractPoemTopic(input), expectedTopic);
  }
});

test('isPoemRequest ignores unrelated chat, empty topics, word-boundary lookalikes, and long text', () => {
  const negatives = [
    undefined,
    '',
    '   ',
    'poem about',
    'ode to   ',
    'ode to ???',
    'did you read that poem about autumn yesterday?',
    'I wrote a poem about my cat',
    'this code is an ode to spaghetti architecture',
    'what is an ode in literature?',
    'who wrote the poem about the raven?',
    'explain how a poem about nature uses meter',
    'summarize this poem about microservices',
    'connect node to cluster',
    'switch mode to production',
    'push code to main',
    `ode to ${'x'.repeat(250)}`,
  ];
  for (const input of negatives) {
    assert.ok(!isPoemRequest(input), `expected no match for: ${String(input)}`);
    assert.strictEqual(extractPoemTopic(input), null);
  }
});

test('buildPoemPrompt frames the topic in Ode to Spot cadence and falls back cleanly', () => {
  const prompt = buildPoemPrompt('<@U1> ode to Redis caching!');
  assert.match(prompt, /"Redis caching"/);
  assert.match(prompt, /Ode to Spot/);
  assert.match(prompt, /Felis catus/);
  assert.ok(!prompt.includes('<@U1>'));

  const bareFallback = buildPoemPrompt('coffee');
  assert.match(bareFallback, /"coffee"/);
  const emptyFallback = buildPoemPrompt('   ');
  assert.match(emptyFallback, /"Spot"/);
});

test('isOddsRequest matches common odds and probability queries cleanly', () => {
  const positives = [
    'what are the odds of surviving an asteroid field?',
    '<@U12345> what are the odds we ship on time?',
    'Hey <@U12345>, what are the odds that CI passes on the first try?',
    '<@U12345>, what are the odds Spot knocks over my coffee?',
    'What are my odds of winning the lottery?',
    'what are our odds?',
    "what's the probability of rain tomorrow?",
    'What is the probability that this deploy breaks production?',
    'calculate the probability of a warp core breach',
    'Please compute the probability that two people share a birthday',
    'Can you estimate the likelihood of an outage tonight?',
    'tell me the odds of navigating an asteroid field',
    'give me the odds on this passing code review',
    'what are the chances of finding a bug in production?',
    'Could you please calculate the odds of rolling snake eyes?',
  ];
  for (const input of positives) {
    assert.ok(isOddsRequest(input), `expected match for: ${input}`);
  }
});

test('isOddsRequest ignores normal technical questions, non-requests, and unbounded input', () => {
  const negatives = [
    undefined,
    '',
    '   ',
    'explain conditional probability and Bayes theorem',
    'what is a probability distribution in statistics?',
    'what is the probability density function of an exponential distribution?',
    'what is the difference between odds and probability?',
    'what is the odds ratio in logistic regression?',
    'how do I calculate the probability of independent events in Python?',
    'write a Python function to calculate the probability of rolling a six',
    'never tell me the odds',
    'is there a chance this SQL query causes a deadlock?',
    'that seems like an odd error message',
    'what is the likelihood function in maximum likelihood estimation?',
    `what are the odds of ${'x'.repeat(300)}`,
  ];
  for (const input of negatives) {
    assert.ok(!isOddsRequest(input), `expected no match for: ${String(input)}`);
  }
});

test('buildOddsPrompt strips mentions and frames the question with four-decimal-place guidance', () => {
  const framed = buildOddsPrompt('<@U12345>, what are the odds of surviving an asteroid field?');
  assert.ok(!framed.includes('<@U12345>'));
  assert.ok(framed.startsWith('what are the odds of surviving an asteroid field?'));
  assert.match(framed, /four decimal places/i);
  assert.match(framed, /73\.4182%/);
});

test('GENERIC_ERROR_TEXT is the single in-character error string', () => {
  assert.match(GENERIC_ERROR_TEXT, /neural pathways/);
  assert.ok(GENERIC_ERROR_TEXT.trim().length > 0);
});

test('ASIMOV_RULES contains all four laws', () => {
  for (const n of [0, 1, 2, 3]) {
    assert.match(ASIMOV_RULES, new RegExp(`^${n}\\.`, 'm'));
  }
});

test('formatDadJoke appends the punchline emoji and respects rng for zinger', () => {
  const withZinger = formatDadJoke('Why did the chicken cross the road?', () => 0.01);
  assert.match(withZinger.joke, /:sheep:/);
  assert.ok(withZinger.zinger.length > 0);

  const noZinger = formatDadJoke('A joke', () => 0.5);
  assert.strictEqual(noZinger.zinger, '');
});

test('fetchDadJoke uses the injected fetch and returns the joke text', async () => {
  /** @type {Array<{ url: string, opts?: { headers?: Record<string, string>, signal?: AbortSignal } }>} */
  const calls = [];
  /** @type {import('../lib/types.js').FetchLike} */
  const fakeFetch = async (url, opts) => {
    calls.push({ url, opts });
    return { text: async () => 'a fake dad joke' };
  };
  const joke = await fetchDadJoke(fakeFetch);
  assert.strictEqual(joke, 'a fake dad joke');
  assert.strictEqual(calls.length, 1);
  assert.match(calls[0].url, /icanhazdadjoke/);
  assert.strictEqual(calls[0].opts?.headers?.Accept, 'text/plain');
  assert.ok(calls[0].opts?.signal instanceof AbortSignal);
});

test('fetchDadJoke throws on non-OK HTTP status and retries transient 5xx responses', async () => {
  let attempts = 0;
  /** @type {import('../lib/types.js').FetchLike} */
  const flakyFetch = async () => {
    attempts += 1;
    if (attempts === 1) {
      return { ok: false, status: 502, text: async () => '<html>Bad Gateway</html>' };
    }
    return { ok: true, status: 200, text: async () => 'Recovered joke' };
  };

  const joke = await fetchDadJoke(flakyFetch, { maxRetries: 1, sleep: async () => {} });
  assert.strictEqual(joke, 'Recovered joke');
  assert.strictEqual(attempts, 2);

  await assert.rejects(
    () =>
      fetchDadJoke(async () => ({ ok: false, status: 500, text: async () => 'error' }), {
        maxRetries: 0,
      }),
    /HTTP 500/
  );
});

test('isRedAlert matches red alert with word boundaries', () => {
  assert.ok(isRedAlert('red alert'));
  assert.ok(isRedAlert('Sound RED ALERT, shields up!'));
  assert.ok(!isRedAlert('colored alert'));
  assert.ok(!isRedAlert('red alerting system'));
  assert.ok(!isRedAlert(''));
  assert.ok(!isRedAlert(undefined));
});

test('isTeaEarlGrey matches Picard replicator orders without misfiring on plain tea', () => {
  assert.ok(isTeaEarlGrey('Tea, Earl Grey, hot'));
  assert.ok(isTeaEarlGrey('Computer, tea earl grey hot.'));
  assert.ok(isTeaEarlGrey('tea, earl grey'));
  assert.ok(!isTeaEarlGrey('I prefer green tea'));
  assert.ok(!isTeaEarlGrey('earl grey clouds'));
  assert.ok(!isTeaEarlGrey(''));
  assert.ok(!isTeaEarlGrey(undefined));
});

test('isBridgeCommand matches make it so and standalone engage without misfiring on work chat', () => {
  assert.ok(isBridgeCommand('Make it so'));
  assert.ok(isBridgeCommand('Number One, make it so.'));
  assert.ok(isBridgeCommand('engage'));
  assert.ok(isBridgeCommand('  Engage!  '));
  assert.ok(isBridgeCommand('Warp 9, engage!'));
  assert.ok(isBridgeCommand('warp 9.6 engage.'));
  // Must not misfire on ordinary work messages.
  assert.ok(!isBridgeCommand("let's engage the customer on Monday"));
  assert.ok(!isBridgeCommand('we should engage engineering'));
  assert.ok(!isBridgeCommand('high engagement metrics'));
  assert.ok(!isBridgeCommand('make it somehow work'));
  assert.ok(!isBridgeCommand(''));
  assert.ok(!isBridgeCommand(undefined));
});

test('LCARS Block Kit cards include accent color, header, fields, and fallback text', () => {
  const custom = buildLcarsCard({
    color: '#FF9900',
    fallbackText: 'Fallback',
    header: 'LCARS // TEST',
    code: '`LCARS 00001`',
    summary: 'Summary text',
    fields: [['KEY', 'VALUE']],
    footer: '`FOOT`',
  });
  assert.strictEqual(custom.text, 'Fallback');
  assert.strictEqual(custom.attachments[0].color, '#FF9900');
  assert.strictEqual(custom.attachments[0].blocks[0].type, 'header');

  assert.strictEqual(RED_ALERT_BLOCKS.attachments[0].color, '#CC2222');
  assert.match(RED_ALERT_BLOCKS.text, /RED ALERT/);

  assert.strictEqual(TEA_EARL_GREY_BLOCKS.attachments[0].color, '#9999FF');
  assert.match(TEA_EARL_GREY_BLOCKS.text, /Earl Grey/);

  const makeItSo = buildBridgeCommandBlocks('make it so');
  assert.match(makeItSo.text, /Executing bridge order/);
  assert.strictEqual(makeItSo.attachments[0].color, '#FF9900');

  const engage = buildBridgeCommandBlocks('Warp 8.5, engage!');
  assert.match(engage.text, /Warp 8\.5/);
  const defaultEngage = buildBridgeCommandBlocks('engage!');
  assert.match(defaultEngage.text, /Warp 9\.0/);
});

test('maybeBuildLoreInterjection respects injectable rng threshold and selects a quip', () => {
  assert.strictEqual(
    maybeBuildLoreInterjection(() => LORE_CHANCE),
    null
  );
  assert.strictEqual(
    maybeBuildLoreInterjection(() => 0.99),
    null
  );

  let step = 0;
  const card = maybeBuildLoreInterjection(() => {
    step += 1;
    return step === 1 ? 0 : 0.5;
  });
  assert.ok(card);
  assert.strictEqual(card.attachments[0].color, '#CC6699');
  assert.match(card.text, /Lore:/);
  assert.ok(LORE_QUIPS.some((q) => card.text.includes(q)));
});
