// Slack attachment extraction for chat turns (images for vision, plus UTF-8
// text/code/config/log files appended to the current user prompt only).
//
// Enforces strict per-file and total byte/character caps plus request timeouts
// so large or binary uploads cannot stall a turn or blow up context. File
// contents are never logged.

import path from 'node:path';

import { logger } from './logger.js';

/** @typedef {import('./types.js').ImageAttachment} ImageAttachment */
/** @typedef {import('./types.js').IncomingSlackMessage} IncomingSlackMessage */
/** @typedef {import('./types.js').SlackFile} SlackFile */
/** @typedef {import('./types.js').TextFileAttachment} TextFileAttachment */

const VISION_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

const FILE_FETCH_TIMEOUT_MS = 15_000;
const MAX_VISION_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_TEXT_FILE_BYTES = 256 * 1024;
const MAX_TOTAL_TEXT_BYTES = 512 * 1024;
const MAX_TEXT_FILE_CHARS = 12_000;
const MAX_TOTAL_TEXT_CHARS = 24_000;
const MAX_TEXT_FILES = 5;

const BINARY_SAMPLE_BYTES = 8192;
const MAX_CONTROL_CHAR_RATIO = 0.1;
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

const NON_TEXT_MIME_PREFIXES = ['image/', 'audio/', 'video/', 'font/'];

const KNOWN_BINARY_MIME_TYPES = new Set([
  'application/pdf',
  'application/zip',
  'application/x-zip-compressed',
  'application/gzip',
  'application/x-gzip',
  'application/x-tar',
  'application/x-7z-compressed',
  'application/x-rar-compressed',
  'application/x-bzip2',
  'application/x-xz',
  'application/wasm',
  'application/msword',
  'application/vnd.ms-excel',
  'application/vnd.ms-powerpoint',
  'application/x-executable',
  'application/x-dosexec',
  'application/x-mach-binary',
  'application/x-sharedlib',
  'application/java-archive',
]);

const SUPPORTED_APP_MIME_TYPES = new Set([
  'application/json',
  'application/ld+json',
  'application/x-ndjson',
  'application/jsonl',
  'application/xml',
  'application/xhtml+xml',
  'application/javascript',
  'application/x-javascript',
  'application/ecmascript',
  'application/typescript',
  'application/yaml',
  'application/x-yaml',
  'application/toml',
  'application/x-toml',
  'application/x-sh',
  'application/x-shellscript',
  'application/x-bash',
  'application/sql',
  'application/x-sql',
  'application/graphql',
  'application/x-httpd-php',
  'application/csv',
]);

const GENERIC_BINARY_MIME_TYPES = new Set(['application/octet-stream', 'binary/octet-stream']);

const SUPPORTED_TEXT_EXTENSIONS = new Set([
  '.txt',
  '.md',
  '.markdown',
  '.rst',
  '.log',
  '.out',
  '.csv',
  '.tsv',
  '.diff',
  '.patch',
  '.json',
  '.jsonc',
  '.jsonl',
  '.ndjson',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.cfg',
  '.conf',
  '.properties',
  '.xml',
  '.env',
  '.js',
  '.mjs',
  '.cjs',
  '.jsx',
  '.ts',
  '.mts',
  '.cts',
  '.tsx',
  '.py',
  '.pyi',
  '.rb',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.kts',
  '.scala',
  '.c',
  '.h',
  '.cc',
  '.cpp',
  '.cxx',
  '.hpp',
  '.cs',
  '.php',
  '.swift',
  '.sh',
  '.bash',
  '.zsh',
  '.fish',
  '.ps1',
  '.bat',
  '.cmd',
  '.sql',
  '.graphql',
  '.gql',
  '.html',
  '.htm',
  '.css',
  '.scss',
  '.sass',
  '.less',
  '.vue',
  '.svelte',
  '.lua',
  '.pl',
  '.r',
  '.ex',
  '.exs',
  '.erl',
  '.hs',
  '.ml',
  '.clj',
  '.tf',
  '.tfvars',
  '.hcl',
  '.proto',
  '.mk',
  '.cmake',
  '.gradle',
  '.nix',
]);

const SUPPORTED_TEXT_FILENAMES = new Set([
  'dockerfile',
  'makefile',
  'procfile',
  'gemfile',
  'rakefile',
  'jenkinsfile',
  'vagrantfile',
  'readme',
  'license',
  'changelog',
  '.env',
  '.gitignore',
  '.dockerignore',
  '.editorconfig',
  '.npmrc',
  '.prettierrc',
  '.eslintrc',
]);

const SUPPORTED_SLACK_FILETYPES = new Set([
  'text',
  'markdown',
  'javascript',
  'typescript',
  'python',
  'json',
  'yaml',
  'shell',
  'diff',
  'sql',
  'go',
  'rust',
  'ruby',
  'java',
  'c',
  'cpp',
  'csharp',
  'php',
  'html',
  'css',
  'xml',
  'csv',
  'tsv',
  'ini',
  'toml',
  'dockerfile',
  'makefile',
  'powershell',
  'kotlin',
  'swift',
  'scala',
  'lua',
  'perl',
  'r',
  'hcl',
  'terraform',
  'graphql',
  'protobuf',
]);

/**
 * Normalize a MIME type header/field by stripping parameters such as charset.
 * @param {string | undefined} raw
 * @returns {string}
 */
function normalizeMimeType(raw) {
  if (typeof raw !== 'string') return '';
  return raw.split(';')[0].trim().toLowerCase();
}

/**
 * Best human-readable filename for a Slack file attachment.
 * @param {SlackFile} file
 * @returns {string}
 */
function resolveFileName(file) {
  const raw = file.name || file.title || file.id || 'attachment.txt';
  return raw.replace(/[\r\n]/g, ' ').trim() || 'attachment.txt';
}

/**
 * @param {SlackFile} file
 * @returns {boolean}
 */
export function isSupportedImageFile(file) {
  const mime = normalizeMimeType(file.mimetype);
  return Boolean(mime && VISION_MIME_TYPES.includes(mime));
}

/**
 * Determine whether a Slack file metadata entry represents a supported UTF-8
 * text, code, config, or log attachment. Explicit binary/media MIME types are
 * rejected before extension fallback so disguised binaries are not fetched.
 * @param {SlackFile} file
 * @returns {boolean}
 */
export function isSupportedTextFile(file) {
  const mime = normalizeMimeType(file.mimetype);
  if (mime) {
    if (NON_TEXT_MIME_PREFIXES.some((prefix) => mime.startsWith(prefix))) return false;
    if (KNOWN_BINARY_MIME_TYPES.has(mime)) return false;
    if (mime.startsWith('text/')) return true;
    if (SUPPORTED_APP_MIME_TYPES.has(mime)) return true;
    if (mime.endsWith('+json') || mime.endsWith('+xml')) return true;
    if (!GENERIC_BINARY_MIME_TYPES.has(mime)) return false;
  }

  const candidateName = (file.name || file.title || '').trim();
  if (candidateName) {
    const base = path.posix.basename(candidateName.replace(/\\/g, '/')).toLowerCase();
    if (SUPPORTED_TEXT_FILENAMES.has(base)) return true;
    const ext = path.posix.extname(base);
    if (ext && SUPPORTED_TEXT_EXTENSIONS.has(ext)) return true;
  }

  const filetype = typeof file.filetype === 'string' ? file.filetype.trim().toLowerCase() : '';
  return Boolean(filetype && SUPPORTED_SLACK_FILETYPES.has(filetype));
}

/**
 * Detect binary content by scanning the leading sample for NUL bytes or a high
 * proportion of non-whitespace ASCII control bytes.
 * @param {Buffer} buf
 * @returns {boolean}
 */
export function looksLikeBinary(buf) {
  const sampleLen = Math.min(buf.length, BINARY_SAMPLE_BYTES);
  if (sampleLen === 0) return false;
  let controlCount = 0;
  for (let i = 0; i < sampleLen; i += 1) {
    const byte = buf[i];
    if (byte === 0) return true;
    if (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d && byte !== 0x0c) {
      controlCount += 1;
    }
  }
  return controlCount / sampleLen > MAX_CONTROL_CHAR_RATIO;
}

/**
 * Pick a Markdown backtick fence longer than any backtick run in `content` so
 * attached Markdown files cannot prematurely terminate their fenced block.
 * @param {string} content
 * @returns {string}
 */
function pickCodeFence(content) {
  let maxRun = 0;
  for (const match of content.matchAll(/`+/g)) {
    if (match[0].length > maxRun) maxRun = match[0].length;
  }
  return '`'.repeat(Math.max(3, maxRun + 1));
}

/**
 * Format extracted text file attachments with clear filename headers for the
 * current LLM turn.
 * @param {TextFileAttachment[]} textFiles
 * @returns {string}
 */
export function formatTextFilesForPrompt(textFiles) {
  if (!textFiles.length) return '';
  return textFiles
    .map((file) => {
      const safeName = file.name.replace(/[\r\n]/g, ' ').trim() || 'attachment.txt';
      const note = file.truncated ? ' (truncated)' : '';
      const fence = pickCodeFence(file.content);
      return `--- Attached file: ${safeName}${note} ---\n${fence}\n${file.content}\n${fence}`;
    })
    .join('\n\n');
}

/**
 * Append formatted text attachments to a base prompt string.
 * @param {string} baseText
 * @param {TextFileAttachment[]} textFiles
 * @returns {string}
 */
export function appendTextFilesToPrompt(baseText, textFiles) {
  const formatted = formatTextFilesForPrompt(textFiles);
  if (!formatted) return baseText;
  const trimmed = baseText.trim();
  return trimmed ? `${baseText}\n\n${formatted}` : formatted;
}

/**
 * Produce a compact filename-only summary for history persistence when a user
 * sends text file attachments without accompanying message text.
 * @param {TextFileAttachment[]} textFiles
 * @returns {string}
 */
export function summarizeAttachedFiles(textFiles) {
  if (!textFiles.length) return '';
  const names = textFiles.map((f) => f.name.replace(/[\r\n]/g, ' ').trim() || 'attachment.txt');
  const label = names.length === 1 ? 'Attached file' : 'Attached files';
  return `[${label}: ${names.join(', ')}]`;
}

/**
 * Download a single Slack file attachment with bearer auth, timeout, and strict
 * byte size checks (metadata, Content-Length, and downloaded buffer length).
 * Returns null if the file is skipped or fails to fetch.
 * @param {SlackFile} file
 * @param {string | undefined} botToken
 * @param {{ maxBytes: number, timeoutMs: number, kind: 'image' | 'text' }} limits
 * @returns {Promise<Buffer | null>}
 */
async function fetchSlackFileBuffer(file, botToken, { maxBytes, timeoutMs, kind }) {
  if (!file.url_private) return null;
  const fileName = resolveFileName(file);
  if (typeof file.size === 'number' && Number.isFinite(file.size) && file.size > maxBytes) {
    logger.warn(
      { fileId: file.id, fileName, size: file.size, maxBytes },
      `Skipping oversized Slack ${kind} attachment`
    );
    return null;
  }

  try {
    const res = await fetch(file.url_private, {
      headers: { Authorization: `Bearer ${botToken}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      logger.warn(
        { fileId: file.id, fileName, status: res.status },
        'Slack file fetch returned non-OK HTTP status'
      );
      return null;
    }
    const contentLength = Number(res.headers?.get?.('content-length'));
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      logger.warn(
        { fileId: file.id, fileName, contentLength, maxBytes },
        `Skipping oversized Slack ${kind} attachment`
      );
      return null;
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) {
      logger.warn(
        { fileId: file.id, fileName, bytes: buf.length, maxBytes },
        `Skipping oversized Slack ${kind} attachment`
      );
      return null;
    }
    return buf;
  } catch (err) {
    logger.warn({ err, fileId: file.id, fileName }, 'Slack file fetch failed');
    return null;
  }
}

/**
 * Pull any supported image attachments off a Slack message, fetch them with the
 * bot token, and return `[{ mimeType, data: base64 }]` for the chat layer.
 * Non-image files or failed fetches are skipped.
 * @param {IncomingSlackMessage} message
 * @param {string | undefined} botToken
 * @param {{ maxBytes?: number, timeoutMs?: number }} [options]
 * @returns {Promise<ImageAttachment[]>}
 */
export async function extractMessageImages(
  message,
  botToken,
  { maxBytes = MAX_VISION_IMAGE_BYTES, timeoutMs = FILE_FETCH_TIMEOUT_MS } = {}
) {
  if (!message.files?.length) return [];
  const imageFiles = message.files.filter(isSupportedImageFile);
  if (!imageFiles.length) return [];

  /** @type {ImageAttachment[]} */
  const out = [];
  for (const file of imageFiles) {
    const mimeType = normalizeMimeType(file.mimetype);
    if (!mimeType) continue;
    const buf = await fetchSlackFileBuffer(file, botToken, {
      maxBytes,
      timeoutMs,
      kind: 'image',
    });
    if (!buf) continue;
    out.push({ mimeType, data: buf.toString('base64') });
    const sizeKB = (buf.length / 1024).toFixed(1);
    logger.info(
      { fileId: file.id, mimeType, sizeKB },
      `Vision: extracted ${mimeType} (${sizeKB}KB) from Slack file ${file.id}`
    );
  }
  return out;
}

/**
 * Decode a downloaded buffer as strict UTF-8 text after screening out binary
 * payloads. Returns null when the content looks binary or is not valid UTF-8.
 * @param {Buffer} buf
 * @param {{ fileId: string | undefined, fileName: string, mimeType: string }} meta
 * @returns {string | null}
 */
function decodeUtf8Text(buf, { fileId, fileName, mimeType }) {
  if (looksLikeBinary(buf)) {
    logger.warn(
      { fileId, fileName, mimeType, bytes: buf.length },
      'Skipping binary Slack file attachment'
    );
    return null;
  }
  try {
    const decoded = UTF8_DECODER.decode(buf);
    return decoded.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  } catch (err) {
    logger.warn(
      { err, fileId, fileName, mimeType, bytes: buf.length },
      'Skipping non-UTF-8 Slack file attachment'
    );
    return null;
  }
}

/**
 * Build a capped TextFileAttachment from decoded UTF-8 text and log truncation
 * and extraction metadata.
 * @param {{
 *   fileId: string | undefined,
 *   fileName: string,
 *   mimeType: string,
 *   bytes: number,
 *   decoded: string,
 *   charLimit: number,
 * }} params
 * @returns {TextFileAttachment}
 */
function buildCappedTextAttachment({ fileId, fileName, mimeType, bytes, decoded, charLimit }) {
  const truncated = decoded.length > charLimit;
  const content = truncated ? decoded.slice(0, charLimit) : decoded;
  if (truncated) {
    logger.warn(
      { fileId, fileName, originalChars: decoded.length, keptChars: content.length },
      'Truncated Slack text attachment to character limit'
    );
  }
  logger.info(
    { fileId, fileName, mimeType, bytes, chars: content.length, truncated },
    `Files: extracted ${fileName} (${content.length} chars) from Slack file ${fileId}`
  );
  return { name: fileName, mimeType, content, ...(truncated ? { truncated: true } : {}) };
}

/**
 * Pull supported UTF-8 text, code, config, and log attachments off a Slack
 * message using the bot token. Enforces per-file and total byte/character caps
 * and skips binary, unsupported, or oversized files with structured warnings.
 * @param {IncomingSlackMessage} message
 * @param {string | undefined} botToken
 * @param {{
 *   maxFiles?: number,
 *   maxFileBytes?: number,
 *   maxTotalBytes?: number,
 *   maxFileChars?: number,
 *   maxTotalChars?: number,
 *   timeoutMs?: number,
 * }} [options]
 * @returns {Promise<TextFileAttachment[]>}
 */
export async function extractMessageTextFiles(
  message,
  botToken,
  {
    maxFiles = MAX_TEXT_FILES,
    maxFileBytes = MAX_TEXT_FILE_BYTES,
    maxTotalBytes = MAX_TOTAL_TEXT_BYTES,
    maxFileChars = MAX_TEXT_FILE_CHARS,
    maxTotalChars = MAX_TOTAL_TEXT_CHARS,
    timeoutMs = FILE_FETCH_TIMEOUT_MS,
  } = {}
) {
  if (!message.files?.length) return [];

  /** @type {TextFileAttachment[]} */
  const out = [];
  let totalBytes = 0;
  let totalChars = 0;

  for (const file of message.files) {
    // Vision images are handled by extractMessageImages.
    if (isSupportedImageFile(file)) continue;

    const fileName = resolveFileName(file);
    const mimeType = normalizeMimeType(file.mimetype) || 'text/plain';

    if (!isSupportedTextFile(file)) {
      logger.warn(
        { fileId: file.id, fileName, mimeType: file.mimetype },
        'Skipping unsupported or binary Slack file attachment'
      );
      continue;
    }

    if (out.length >= maxFiles) {
      logger.warn(
        { fileId: file.id, fileName, maxFiles },
        'Skipping Slack text attachment because per-message file limit was reached'
      );
      continue;
    }

    const remainingBytes = maxTotalBytes - totalBytes;
    const remainingChars = maxTotalChars - totalChars;
    if (remainingBytes <= 0 || remainingChars <= 0) {
      logger.warn(
        { fileId: file.id, fileName, maxTotalBytes, maxTotalChars },
        'Skipping Slack text attachment because total attachment budget was reached'
      );
      continue;
    }

    const buf = await fetchSlackFileBuffer(file, botToken, {
      maxBytes: Math.min(maxFileBytes, remainingBytes),
      timeoutMs,
      kind: 'text',
    });
    if (!buf) continue;

    const decoded = decodeUtf8Text(buf, { fileId: file.id, fileName, mimeType });
    if (decoded === null) continue;

    totalBytes += buf.length;
    const attachment = buildCappedTextAttachment({
      fileId: file.id,
      fileName,
      mimeType,
      bytes: buf.length,
      decoded,
      charLimit: Math.min(maxFileChars, remainingChars),
    });
    totalChars += attachment.content.length;
    out.push(attachment);
  }

  return out;
}
