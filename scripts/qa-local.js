#!/usr/bin/env node
// Interactive local QA CLI for exercising Data without Slack or Redis.
//
// Usage:
//   npm run qa:local                 Interactive REPL (or pipe commands via stdin)
//   npm run qa:smoke                 Run automated end-to-end smoke checks
//   node scripts/qa-local.js --no-stream --smoke

import readline from 'node:readline';
import { pathToFileURL } from 'node:url';

import { makeOllamaChat } from '../lib/chat-backends.js';
import { logger } from '../lib/logger.js';
import {
  createLocalQaSession,
  formatQaEvents,
  QA_HELP_TEXT,
  runSmokeSuite,
} from '../lib/qa-harness.js';

/**
 * @param {string[]} [argv]
 * @returns {Promise<number>}
 */
async function main(argv = process.argv.slice(2)) {
  // Keep interactive CLI output readable unless the caller explicitly sets LOG_LEVEL.
  if (!process.env.LOG_LEVEL) {
    logger.level = 'silent';
  }

  const smoke = argv.includes('--smoke');
  const streamReplies = !argv.includes('--no-stream');
  const liveOllama = argv.includes('--live-ollama');

  if (smoke) {
    const { passed, failed, results } = await runSmokeSuite({ streamReplies });
    for (const r of results) {
      const icon = r.ok ? 'PASS' : 'FAIL';
      process.stdout.write(`[${icon}] ${r.name}: ${r.detail}\n`);
    }
    process.stdout.write(`\nQA smoke complete: ${passed}/${results.length} passed\n`);
    return failed === 0 ? 0 : 1;
  }

  const chat = liveOllama
    ? makeOllamaChat({
        host: process.env.OLLAMA_HOST || 'http://localhost:11434',
        model: process.env.OLLAMA_MODEL || 'gemma4:26b-a4b-it-qat',
      })
    : undefined;

  const session = createLocalQaSession({ streamReplies, chat });
  const isTty = Boolean(process.stdin.isTTY);

  if (isTty) {
    process.stdout.write(`${QA_HELP_TEXT}\n\n`);
  }

  const rl = readline.createInterface({
    input: process.stdin,
    output: isTty ? process.stdout : undefined,
    prompt: isTty ? 'qa> ' : '',
  });

  if (isTty) rl.prompt();

  for await (const line of rl) {
    const res = await session.executeLine(line);
    if (res.quit) break;
    if (res.info) {
      process.stdout.write(`${res.info}\n`);
    } else if (line.trim()) {
      process.stdout.write(`${formatQaEvents(res.events)}\n`);
    }
    if (isTty) rl.prompt();
  }

  rl.close();
  return 0;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  main().then((code) => {
    process.exitCode = code;
  });
}
