import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { validateAgentsMd } from '../scripts/validate-agents-md.js';

test('validateAgentsMd passes on the current repository', async () => {
  const result = await validateAgentsMd(process.cwd());
  assert.strictEqual(result.ok, true, `Expected valid AGENTS.md, got: ${result.errors.join('; ')}`);
  assert.ok(result.checkedPaths.length >= 5);
  assert.ok(result.checkedScripts.includes('qa:smoke'));
});

test('validateAgentsMd reports missing file, broken path, missing heading, and missing script', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-md-test-'));
  try {
    const missing = await validateAgentsMd(tmpDir);
    assert.strictEqual(missing.ok, false);
    assert.match(missing.errors[0], /not found/);

    fs.writeFileSync(
      path.join(tmpDir, 'package.json'),
      JSON.stringify({ name: 'tmp', scripts: { test: 'node --test' } })
    );
    fs.writeFileSync(
      path.join(tmpDir, 'AGENTS.md'),
      '# AGENTS\n\nSee `lib/nonexistent.js` and run `npm run bogus`.\n'
    );

    const broken = await validateAgentsMd(tmpDir);
    assert.strictEqual(broken.ok, false);
    assert.ok(broken.errors.some((e) => e.includes('Missing required section heading')));
    assert.ok(broken.errors.some((e) => e.includes('lib/nonexistent.js')));
    assert.ok(broken.errors.some((e) => e.includes('npm run bogus')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
