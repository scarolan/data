import test from 'node:test';
import assert from 'node:assert';

import {
  appendTextFilesToPrompt,
  extractMessageImages,
  extractMessageTextFiles,
  formatTextFilesForPrompt,
  isSupportedImageFile,
  isSupportedTextFile,
  looksLikeBinary,
  summarizeAttachedFiles,
} from '../lib/files.js';
import { logger } from '../lib/logger.js';

/**
 * Build a minimal fetch Response stub for Slack file downloads.
 * @param {{
 *   ok?: boolean,
 *   status?: number,
 *   body?: string | Buffer | Uint8Array,
 *   headers?: Record<string, string>,
 * }} [options]
 * @returns {Response}
 */
function fakeResponse({ ok = true, status = 200, body = '', headers = {} } = {}) {
  const buf = typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(body);
  return /** @type {Response} */ (
    /** @type {unknown} */ ({
      ok,
      status,
      headers: new Headers(headers),
      async arrayBuffer() {
        return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
      },
    })
  );
}

// --- isSupportedImageFile / isSupportedTextFile -----------------------------

test('isSupportedImageFile matches supported vision MIME types with or without params', () => {
  assert.strictEqual(isSupportedImageFile({ mimetype: 'image/png' }), true);
  assert.strictEqual(isSupportedImageFile({ mimetype: 'IMAGE/JPEG; charset=binary' }), true);
  assert.strictEqual(isSupportedImageFile({ mimetype: 'image/webp' }), true);
  assert.strictEqual(isSupportedImageFile({ mimetype: 'image/gif' }), true);
  assert.strictEqual(isSupportedImageFile({ mimetype: 'image/svg+xml' }), false);
  assert.strictEqual(isSupportedImageFile({ mimetype: 'text/plain' }), false);
  assert.strictEqual(isSupportedImageFile({}), false);
});

test('isSupportedTextFile accepts text, structured app MIME types, code extensions, and Slack filetypes', () => {
  const supported = [
    { mimetype: 'text/plain' },
    { mimetype: 'text/plain; charset=utf-8' },
    { mimetype: 'text/markdown', name: 'README.md' },
    { mimetype: 'text/x-python', name: 'script.py' },
    { mimetype: 'application/json', name: 'package.json' },
    { mimetype: 'application/problem+json', name: 'error.json' },
    { mimetype: 'application/xml', name: 'pom.xml' },
    { mimetype: 'application/atom+xml', name: 'feed.xml' },
    { mimetype: 'application/x-yaml', name: 'config.yaml' },
    { mimetype: 'application/javascript', name: 'index.js' },
    { mimetype: 'application/typescript', name: 'app.ts' },
    { mimetype: 'application/x-sh', name: 'deploy.sh' },
    { mimetype: 'application/sql', name: 'schema.sql' },
    { mimetype: 'application/toml', name: 'Cargo.toml' },
    // Extension fallback when MIME is missing or generic octet-stream
    { mimetype: 'application/octet-stream', name: 'server.log' },
    { mimetype: 'binary/octet-stream', name: 'changes.diff' },
    { mimetype: 'application/octet-stream', name: 'Dockerfile' },
    { mimetype: 'application/octet-stream', name: 'Makefile' },
    { mimetype: 'application/octet-stream', name: '.gitignore' },
    { mimetype: 'application/octet-stream', name: '.env' },
    { name: 'src/utils/helper.py' },
    { name: 'notes.md' },
    { title: 'config.yml' },
    // Slack snippet filetype fallback
    { mimetype: 'application/octet-stream', name: 'snippet', filetype: 'python' },
    { name: 'untitled', filetype: 'javascript' },
  ];

  for (const file of supported) {
    assert.strictEqual(
      isSupportedTextFile(file),
      true,
      `expected supported: ${JSON.stringify(file)}`
    );
  }
});

test('isSupportedTextFile rejects images, media, and binary MIME types even with text extensions', () => {
  const rejected = [
    { mimetype: 'image/png', name: 'photo.png' },
    { mimetype: 'image/svg+xml', name: 'icon.svg' },
    { mimetype: 'audio/mpeg', name: 'clip.mp3' },
    { mimetype: 'video/mp4', name: 'demo.mp4' },
    { mimetype: 'font/woff2', name: 'font.woff2' },
    { mimetype: 'application/pdf', name: 'report.pdf' },
    { mimetype: 'application/pdf', name: 'disguised.txt' },
    { mimetype: 'application/zip', name: 'bundle.zip' },
    { mimetype: 'application/gzip', name: 'logs.log.gz' },
    {
      mimetype: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      name: 'notes.docx',
    },
    { mimetype: 'application/octet-stream', name: 'firmware.bin' },
    { mimetype: 'application/octet-stream' },
    { name: 'noextension' },
    {},
  ];

  for (const file of rejected) {
    assert.strictEqual(
      isSupportedTextFile(file),
      false,
      `expected rejected: ${JSON.stringify(file)}`
    );
  }
});

// --- looksLikeBinary --------------------------------------------------------

test('looksLikeBinary detects NUL bytes and high control-char ratios without flagging UTF-8 text', () => {
  assert.strictEqual(looksLikeBinary(Buffer.alloc(0)), false);
  assert.strictEqual(looksLikeBinary(Buffer.from('Hello\tworld\r\nUTF-8 café 🚀\n')), false);
  assert.strictEqual(looksLikeBinary(Buffer.from([0x61, 0x62, 0x00, 0x63])), true);
  // 20% non-whitespace control bytes (0x01) exceeds the 10% threshold
  assert.strictEqual(
    looksLikeBinary(Buffer.from([0x01, 0x02, 0x61, 0x62, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68])),
    true
  );
});

// --- Prompt formatting helpers ----------------------------------------------

test('formatTextFilesForPrompt, appendTextFilesToPrompt, and summarizeAttachedFiles format cleanly', () => {
  assert.strictEqual(formatTextFilesForPrompt([]), '');
  assert.strictEqual(appendTextFilesToPrompt('hello', []), 'hello');
  assert.strictEqual(summarizeAttachedFiles([]), '');

  const files = [
    {
      name: 'README.md',
      mimeType: 'text/markdown',
      content: '```js\nconsole.log(1);\n```',
    },
    {
      name: 'app\nerror.log',
      mimeType: 'text/plain',
      content: 'ERROR: boom',
      truncated: true,
    },
  ];

  const formatted = formatTextFilesForPrompt(files);
  // Uses a 4-backtick fence because README.md contains triple backticks
  assert.match(formatted, /--- Attached file: README\.md ---\n````\n```js/);
  assert.match(formatted, /--- Attached file: app error\.log \(truncated\) ---\n```\nERROR: boom/);

  assert.match(appendTextFilesToPrompt('Please check', files), /^Please check\n\n--- Attached/);
  assert.match(appendTextFilesToPrompt('   ', files), /^--- Attached file: README\.md/);

  assert.strictEqual(summarizeAttachedFiles([files[0]]), '[Attached file: README.md]');
  assert.strictEqual(summarizeAttachedFiles(files), '[Attached files: README.md, app error.log]');
});

// --- extractMessageTextFiles ------------------------------------------------

test('extractMessageTextFiles fetches supported files with bearer auth, strips BOM, and normalizes CRLF', async (t) => {
  /** @type {Array<{ url: string, opts: RequestInit | undefined }>} */
  const fetchCalls = [];
  t.mock.method(
    globalThis,
    'fetch',
    /**
     * @param {string | URL | Request} url
     * @param {RequestInit} [opts]
     */
    async (url, opts) => {
      const urlStr = String(url);
      fetchCalls.push({ url: urlStr, opts });
      if (urlStr.endsWith('/app.js')) {
        return fakeResponse({ body: '\uFEFFconst x = 1;\r\nexport default x;\r\n' });
      }
      return fakeResponse({ body: '{"ok":true}' });
    }
  );

  const files = await extractMessageTextFiles(
    {
      files: [
        { id: 'FIMG', name: 'shot.png', mimetype: 'image/png', url_private: 'https://files/img' },
        {
          id: 'F1',
          name: 'app.js',
          mimetype: 'text/javascript',
          url_private: 'https://files/app.js',
        },
        {
          id: 'F2',
          name: 'config.json',
          mimetype: 'application/octet-stream',
          url_private: 'https://files/config.json',
        },
      ],
    },
    'xoxb-secret'
  );

  // Image file is ignored here (handled by extractMessageImages)
  assert.strictEqual(fetchCalls.length, 2);
  assert.deepStrictEqual(fetchCalls[0].opts?.headers, { Authorization: 'Bearer xoxb-secret' });
  assert.ok(fetchCalls[0].opts?.signal instanceof AbortSignal);

  assert.deepStrictEqual(files, [
    {
      name: 'app.js',
      mimeType: 'text/javascript',
      content: 'const x = 1;\nexport default x;\n',
    },
    {
      name: 'config.json',
      mimeType: 'application/octet-stream',
      content: '{"ok":true}',
    },
  ]);
});

test('extractMessageTextFiles skips unsupported, binary, and invalid UTF-8 files with warning logs', async (t) => {
  const warnMock = t.mock.method(logger, 'warn', () => {});
  const fetchMock = t.mock.method(
    globalThis,
    'fetch',
    /** @param {string | URL | Request} url */
    async (url) => {
      const urlStr = String(url);
      if (urlStr.endsWith('/nul.log')) {
        return fakeResponse({ body: Buffer.from([0x45, 0x52, 0x52, 0x00, 0x01]) });
      }
      if (urlStr.endsWith('/badutf8.txt')) {
        return fakeResponse({ body: Buffer.from([0xff, 0xfe, 0xfd]) });
      }
      return fakeResponse({ body: 'valid line' });
    }
  );

  const files = await extractMessageTextFiles(
    {
      files: [
        { id: 'F1', name: 'doc.pdf', mimetype: 'application/pdf', url_private: 'https://files/a' },
        { id: 'F2', name: 'nul.log', mimetype: 'text/plain', url_private: 'https://files/nul.log' },
        {
          id: 'F3',
          name: 'badutf8.txt',
          mimetype: 'text/plain',
          url_private: 'https://files/badutf8.txt',
        },
        { id: 'F4', name: 'good.log', mimetype: 'text/plain', url_private: 'https://files/good' },
      ],
    },
    'xoxb-test'
  );

  // PDF was never fetched; the 3 text-typed files were fetched
  assert.strictEqual(fetchMock.mock.callCount(), 3);
  assert.strictEqual(files.length, 1);
  assert.strictEqual(files[0].name, 'good.log');
  assert.strictEqual(files[0].content, 'valid line');
  // One warning each for unsupported PDF, binary NUL file, and invalid UTF-8 file
  assert.strictEqual(warnMock.mock.callCount(), 3);
});

test('extractMessageTextFiles enforces per-file byte limits (metadata, header, body) and total caps', async (t) => {
  const warnMock = t.mock.method(logger, 'warn', () => {});
  const fetchMock = t.mock.method(
    globalThis,
    'fetch',
    /** @param {string | URL | Request} url */
    async (url) => {
      const urlStr = String(url);
      if (urlStr.endsWith('/big-header')) {
        return fakeResponse({ body: 'tiny', headers: { 'content-length': '200' } });
      }
      if (urlStr.endsWith('/big-body')) {
        return fakeResponse({ body: 'x'.repeat(150) });
      }
      if (urlStr.endsWith('/first')) {
        return fakeResponse({ body: 'a'.repeat(30) });
      }
      if (urlStr.endsWith('/second')) {
        return fakeResponse({ body: 'b'.repeat(25) });
      }
      return fakeResponse({ body: 'c'.repeat(10) });
    }
  );

  const files = await extractMessageTextFiles(
    {
      files: [
        {
          id: 'F0',
          name: 'meta-big.log',
          mimetype: 'text/plain',
          size: 500,
          url_private: 'https://files/meta-big',
        },
        {
          id: 'F1',
          name: 'header-big.log',
          mimetype: 'text/plain',
          url_private: 'https://files/big-header',
        },
        {
          id: 'F2',
          name: 'body-big.log',
          mimetype: 'text/plain',
          url_private: 'https://files/big-body',
        },
        {
          id: 'F3',
          name: 'first.txt',
          mimetype: 'text/plain',
          url_private: 'https://files/first',
        },
        {
          id: 'F4',
          name: 'second.txt',
          mimetype: 'text/plain',
          url_private: 'https://files/second',
        },
        {
          id: 'F5',
          name: 'third.txt',
          mimetype: 'text/plain',
          url_private: 'https://files/third',
        },
      ],
    },
    'xoxb-test',
    {
      maxFileBytes: 100,
      maxTotalBytes: 200,
      maxFileChars: 20,
      maxTotalChars: 30,
      maxFiles: 5,
    }
  );

  // meta-big skipped pre-fetch; third skipped once total char budget (30) reached
  assert.strictEqual(fetchMock.mock.callCount(), 4);
  assert.deepStrictEqual(files, [
    { name: 'first.txt', mimeType: 'text/plain', content: 'a'.repeat(20), truncated: true },
    { name: 'second.txt', mimeType: 'text/plain', content: 'b'.repeat(10), truncated: true },
  ]);
  assert.ok(warnMock.mock.callCount() >= 5);
});

test('extractMessageTextFiles enforces maxFiles cap and survives HTTP errors, network failures, and missing URLs', async (t) => {
  const warnMock = t.mock.method(logger, 'warn', () => {});
  t.mock.method(
    globalThis,
    'fetch',
    /** @param {string | URL | Request} url */
    async (url) => {
      const urlStr = String(url);
      if (urlStr.endsWith('/forbidden')) return fakeResponse({ ok: false, status: 403 });
      if (urlStr.endsWith('/timeout')) throw new Error('AbortError: timed out');
      return fakeResponse({ body: `content:${urlStr.split('/').pop()}` });
    }
  );

  const files = await extractMessageTextFiles(
    {
      files: [
        { id: 'F0', name: 'nourl.txt', mimetype: 'text/plain' },
        {
          id: 'F1',
          name: 'bad.txt',
          mimetype: 'text/plain',
          url_private: 'https://files/forbidden',
        },
        { id: 'F2', name: 'err.txt', mimetype: 'text/plain', url_private: 'https://files/timeout' },
        { id: 'F3', name: 'ok1.txt', mimetype: 'text/plain', url_private: 'https://files/ok1' },
        { id: 'F4', name: 'ok2.txt', mimetype: 'text/plain', url_private: 'https://files/ok2' },
        { id: 'F5', name: 'extra.txt', mimetype: 'text/plain', url_private: 'https://files/extra' },
      ],
    },
    'xoxb-test',
    { maxFiles: 2 }
  );

  assert.deepStrictEqual(files, [
    { name: 'ok1.txt', mimeType: 'text/plain', content: 'content:ok1' },
    { name: 'ok2.txt', mimeType: 'text/plain', content: 'content:ok2' },
  ]);
  assert.strictEqual(warnMock.mock.callCount(), 3);
});

test('extractMessageImages returns empty for messages with no files or no images, and skips oversized metadata', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => fakeResponse({ body: 'img' }));

  assert.deepStrictEqual(await extractMessageImages({}, 'xoxb-test'), []);
  assert.deepStrictEqual(
    await extractMessageImages(
      { files: [{ id: 'F1', mimetype: 'text/plain', url_private: 'https://files/a' }] },
      'xoxb-test'
    ),
    []
  );
  assert.deepStrictEqual(
    await extractMessageImages(
      {
        files: [
          {
            id: 'F2',
            mimetype: 'image/png',
            size: 20 * 1024 * 1024,
            url_private: 'https://files/huge',
          },
        ],
      },
      'xoxb-test'
    ),
    []
  );
  assert.strictEqual(fetchMock.mock.callCount(), 0);
});
