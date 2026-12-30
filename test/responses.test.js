import test from 'node:test';
import assert from 'node:assert';

import {
  ASIMOV_RULES,
  DANCE_PARTY_EMOJI,
  GENERIC_ERROR_TEXT,
  IMAGE_REQUEST_GUIDANCE,
  buildDancePartyMessage,
  buildHelpText,
  fetchDadJoke,
  formatDadJoke,
  formatPodBayResponse,
  isDanceParty,
  isHelpRequest,
  isImageRequest,
  isLoveYou,
  isPodBayDoor,
  isRickroll,
  isTheRules,
  isBareSummaryRequest,
  isThreadSummaryRequest,
  isTikTok,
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
  assert.match(help, /\/image/);
  assert.match(help, /\/forget/);
  assert.match(help, /the rules/);
  assert.match(help, /dad joke/);
  assert.match(help, /summarize this thread/);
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
