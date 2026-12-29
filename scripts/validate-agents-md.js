#!/usr/bin/env node
// Validates that AGENTS.md stays in sync with the repository:
//   1. Required guidance sections are present
//   2. Referenced repo files/directories exist on disk
//   3. Referenced `npm run <script>` commands exist in package.json
//   4. Key exported symbols named in AGENTS.md exist in their source modules

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const REQUIRED_HEADINGS = [
  'What this project is',
  'Testing conventions',
  'Testability conventions',
];

const PATH_PATTERN =
  /`((?:app\.js|lib\/[a-zA-Z0-9._/-]+|scripts\/[a-zA-Z0-9._/-]+|test\/[a-zA-Z0-9._/-]*|docs\/[a-zA-Z0-9._/-]+|CLAUDE\.md|README\.md|ARCHITECTURE\.md|package\.json|manifest\.yaml|\.env\.example))`/g;
const NPM_RUN_PATTERN = /`npm run ([a-zA-Z0-9:_-]+)`/g;

/**
 * Validate AGENTS.md against the repository at `rootDir`.
 * @param {string} [rootDir]
 * @returns {Promise<{ ok: boolean, errors: string[], checkedPaths: string[], checkedScripts: string[] }>}
 */
export async function validateAgentsMd(rootDir = process.cwd()) {
  /** @type {string[]} */
  const errors = [];
  const agentsPath = path.join(rootDir, 'AGENTS.md');
  const pkgPath = path.join(rootDir, 'package.json');

  if (!fs.existsSync(agentsPath)) {
    return {
      ok: false,
      errors: ['AGENTS.md not found at repository root'],
      checkedPaths: [],
      checkedScripts: [],
    };
  }

  const content = fs.readFileSync(agentsPath, 'utf8');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const scripts = pkg.scripts || {};

  for (const heading of REQUIRED_HEADINGS) {
    if (!new RegExp(`^##\\s+${heading}\\b`, 'm').test(content)) {
      errors.push(`Missing required section heading: "## ${heading}"`);
    }
  }

  /** @type {Set<string>} */
  const checkedPaths = new Set();
  for (const match of content.matchAll(PATH_PATTERN)) {
    const relPath = match[1];
    checkedPaths.add(relPath);
    const absPath = path.join(rootDir, relPath);
    if (!fs.existsSync(absPath)) {
      errors.push(`Referenced path does not exist: ${relPath}`);
    }
  }

  /** @type {Set<string>} */
  const checkedScripts = new Set();
  for (const match of content.matchAll(NPM_RUN_PATTERN)) {
    const scriptName = match[1];
    checkedScripts.add(scriptName);
    if (!(scriptName in scripts)) {
      errors.push(`Referenced npm script missing from package.json: "npm run ${scriptName}"`);
    }
  }

  // Verify core exported symbols referenced in AGENTS.md exist in their modules.
  /** @type {Array<[string, string[]]>} */
  const expectedExports = [
    ['lib/chat.js', ['handleMessage', 'clearHistory']],
    ['lib/chat-backends.js', ['makeOllamaChat', 'makeGeminiChat']],
    ['lib/image.js', ['generateImage']],
    ['lib/deps.js', ['buildDeps', 'validateRequiredEnv']],
  ];

  for (const [relModule, symbols] of expectedExports) {
    const modPath = path.join(rootDir, relModule);
    if (!fs.existsSync(modPath)) continue;
    const mod = await import(pathToFileURL(modPath).href);
    for (const sym of symbols) {
      if (content.includes(`\`${sym}`) && !(sym in mod)) {
        errors.push(`Export "${sym}" referenced in AGENTS.md is missing from ${relModule}`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    checkedPaths: [...checkedPaths],
    checkedScripts: [...checkedScripts],
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  validateAgentsMd().then((result) => {
    if (!result.ok) {
      for (const err of result.errors) {
        process.stderr.write(`AGENTS.md validation failed: ${err}\n`);
      }
      process.exitCode = 1;
      return;
    }
    process.stdout.write(
      `AGENTS.md valid (${result.checkedPaths.length} paths, ${result.checkedScripts.length} npm scripts verified)\n`
    );
  });
}
