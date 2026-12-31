import test from 'node:test';
import assert from 'node:assert';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import {
  createLocalQaSession,
  createMockChatAdapter,
  createMockGeminiClient,
  formatQaEvents,
  QA_HELP_TEXT,
  runSmokeSuite,
} from '../lib/qa-harness.js';

const execFileAsync = promisify(execFile);

test('runSmokeSuite passes all end-to-end QA scenarios in streaming and non-streaming modes', async () => {
  const streamed = await runSmokeSuite({ streamReplies: true });
  assert.strictEqual(streamed.failed, 0);
  assert.strictEqual(streamed.passed, 6);

  const whole = await runSmokeSuite({ streamReplies: false });
  assert.strictEqual(whole.failed, 0);
  assert.strictEqual(whole.passed, 6);
});

test('createMockChatAdapter supports both chat and chatStream', async () => {
  const chat = createMockChatAdapter();
  const res = await chat.chat({ messages: [{ role: 'user', content: 'status report' }] });
  assert.match(res.text, /status report/);

  /** @type {string[]} */
  const deltas = [];
  const streamed = await chat.chatStream({
    messages: [{ role: 'user', content: 'stream check' }],
    onDelta(delta) {
      deltas.push(delta);
    },
  });
  assert.strictEqual(deltas.join(''), streamed.text);
  assert.match(streamed.text, /stream check/);
});

test('createMockGeminiClient returns a valid base64 PNG inlineData part', async () => {
  const client = createMockGeminiClient();
  const res = await client.models.generateContent({ model: 'mock', contents: 'spot the cat' });
  const data = res.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data || '';
  const buf = Buffer.from(data, 'base64');
  assert.deepStrictEqual(buf.subarray(0, 4), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
});

test('createLocalQaSession executeLine handles all interactive commands', async () => {
  const session = createLocalQaSession({ streamReplies: true });

  assert.deepStrictEqual(await session.executeLine('   '), { events: [] });
  assert.deepStrictEqual(await session.executeLine('quit'), { quit: true, events: [] });
  assert.deepStrictEqual(await session.executeLine('exit'), { quit: true, events: [] });

  const help = await session.executeLine('help');
  assert.strictEqual(help.info, QA_HELP_TEXT);

  const chan = await session.executeLine('channel open the pod bay door');
  assert.ok(chan.events.some((e) => e.kind === 'say' && e.text?.includes("I'm sorry QA")));

  const dmExplicit = await session.executeLine('dm greetings');
  assert.ok(
    dmExplicit.events.some(
      (e) => e.kind === 'stream' && e.threadTs === undefined && e.text?.includes('greetings')
    )
  );

  const dmBare = await session.executeLine('follow up');
  assert.ok(
    dmBare.events.some(
      (e) =>
        e.kind === 'stream' &&
        e.threadTs === undefined &&
        e.text?.includes('prior turns in memory: 1')
    )
  );

  const mention = await session.executeLine('mention the rules');
  assert.ok(mention.events.some((e) => e.kind === 'say' && e.text?.includes('robot')));

  const thread = await session.executeLine('thread');
  assert.ok(thread.events.some((e) => e.kind === 'stream' && e.text?.includes('Redis')));

  const threadChat = await session.executeLine('thread what do you think about the TTL?');
  assert.ok(
    threadChat.events.some((e) => e.kind === 'stream' && e.text?.includes('Alice and Bob on Redis'))
  );

  const img = await session.executeLine('/image Enterprise');
  assert.ok(img.events.some((e) => e.kind === 'ephemeral'));
  assert.ok(img.events.some((e) => e.kind === 'file_upload' && e.filename === 'gemini-image.png'));

  const statusCmd = await session.executeLine('/diag');
  assert.ok(
    statusCmd.events.some(
      (e) => e.kind === 'ephemeral' && e.text?.includes('Positronic diagnostics nominal')
    )
  );

  const statusMention = await session.executeLine('mention status');
  assert.ok(
    statusMention.events.some(
      (e) => e.kind === 'say' && e.text?.includes('Positronic diagnostics nominal')
    )
  );

  const forget = await session.executeLine('/forget');
  assert.ok(forget.events.some((e) => e.kind === 'ephemeral' && e.text?.includes('erased')));
});

test('formatQaEvents formats every event type and empty output cleanly', () => {
  assert.strictEqual(formatQaEvents([]), '  (no response)');
  const formatted = formatQaEvents([
    { kind: 'reaction_add', reaction: 'brain' },
    { kind: 'reaction_remove', reaction: 'brain' },
    { kind: 'stream', text: 'hello flat' },
    { kind: 'stream', threadTs: '1.0', text: 'hello' },
    { kind: 'say', text: 'flat' },
    { kind: 'say', threadTs: '2.0', text: 'threaded' },
    { kind: 'ephemeral', text: 'secret' },
    { kind: 'file_upload', filename: 'img.png', bytes: 70, text: 'done' },
  ]);
  assert.match(formatted, /\[reaction \+:brain:\]/);
  assert.match(formatted, /\[reaction -:brain:\]/);
  assert.match(formatted, /\[stream\] hello flat/);
  assert.match(formatted, /\[stream thread=1\.0\] hello/);
  assert.match(formatted, /\[say\] flat/);
  assert.match(formatted, /\[say thread=2\.0\] threaded/);
  assert.match(formatted, /\[ephemeral\] secret/);
  assert.match(formatted, /\[upload img\.png \(70B\)\] done/);
});

test('scripts/qa-local.js CLI runs --smoke end-to-end with zero env vars', async () => {
  const { stdout } = await execFileAsync(process.execPath, ['scripts/qa-local.js', '--smoke'], {
    env: { PATH: process.env.PATH },
  });
  assert.match(stdout, /QA smoke complete: 6\/6 passed/);
  assert.ok(!stdout.includes('"level":"info"'), 'default CLI smoke run should silence JSON logs');
});

test('scripts/qa-local.js CLI processes piped interactive commands over stdin', async () => {
  const { spawn } = await import('node:child_process');
  const output = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['scripts/qa-local.js'], {
      env: { PATH: process.env.PATH },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) reject(new Error(`Exited ${code}: ${stderr}`));
      else resolve(stdout);
    });
    child.stdin.end('channel i love you\ndm hello local qa\n/forget\nquit\n');
  });

  assert.match(String(output), /\[say\] I know\./);
  assert.match(String(output), /hello local qa/);
  assert.match(
    String(output),
    /\[ephemeral\] My memory of our previous conversation has been erased/
  );
});
