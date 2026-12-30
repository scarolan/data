// Chat backend adapters. Each factory returns an object with a uniform
// `chat({ messages }) → { text }` method plus a streaming variant
// `chatStream({ messages, onDelta }) → { text }` that awaits `onDelta(delta)`
// for each text chunk as the model produces it and resolves with the full
// reply. Awaiting onDelta means a slow consumer (e.g. Slack appendStream)
// naturally backpressures the provider stream.
//
// Canonical message shape: { role: 'system'|'user'|'assistant', content, images? }
// where images is an optional `[{ mimeType, data: base64 }]` for vision turns.
//
// Adapters translate to/from each provider's native wire format internally so
// handleMessage stays backend-agnostic.

import { Ollama } from 'ollama';
import { logger } from './logger.js';
import { CircuitBreaker, withRetry, withTimeout } from './resilience.js';

const DEFAULT_LLM_TIMEOUT_MS = 60_000;

/** @typedef {import('./types.js').CircuitBreakerLike} CircuitBreakerLike */
/** @typedef {import('./types.js').RetryOptions} RetryOptions */
/** @typedef {import('./types.js').StreamingChatAdapter} StreamingChatAdapter */
/** @typedef {import('./types.js').ChatMessage} ChatMessage */
/** @typedef {import('./types.js').DeltaHandler} DeltaHandler */
/** @typedef {import('./types.js').GeminiClientLike} GeminiClientLike */
/** @typedef {import('./types.js').GeminiContent} GeminiContent */
/** @typedef {import('./types.js').GeminiContentPart} GeminiContentPart */
/** @typedef {import('./types.js').GeminiGenerateContentRequest} GeminiGenerateContentRequest */
/** @typedef {import('./types.js').OllamaClientLike} OllamaClientLike */

// Llama-family tokenizers sometimes leak special tokens into the response.
// Strip them at the adapter boundary so they never reach history or Slack.
const LLAMA_TOKEN_REGEX =
  /<\|(?:eot_id|end_of_text|begin_of_text|start_header_id|end_header_id|eos|bos|pad)\|>/g;

/**
 * @param {string} text
 * @returns {string}
 */
function stripLlamaTokens(text) {
  if (!text) return text;
  return text.replace(LLAMA_TOKEN_REGEX, '').trim();
}

// --- Ollama (default) -----------------------------------------------------

/**
 * @typedef {{ role: string, content: string, images?: string[] }} OllamaWireMessage
 */

/**
 * @param {ChatMessage} m
 * @returns {OllamaWireMessage}
 */
function toOllamaMessage(m) {
  /** @type {OllamaWireMessage} */
  const out = { role: m.role, content: m.content };
  if (m.images?.length) {
    // Ollama takes base64 strings (or Uint8Arrays) and ignores mimeType.
    out.images = m.images.map((img) => img.data);
  }
  return out;
}

/**
 * @param {{
 *   host?: string,
 *   model: string,
 *   systemMessage?: string,
 *   client?: OllamaClientLike,
 *   breaker?: CircuitBreakerLike,
 *   retryOptions?: RetryOptions,
 *   timeoutMs?: number,
 * }} options
 * @returns {StreamingChatAdapter}
 */
export function makeOllamaChat({
  host,
  model,
  systemMessage,
  client,
  breaker,
  retryOptions,
  timeoutMs = DEFAULT_LLM_TIMEOUT_MS,
}) {
  /** @type {OllamaClientLike} */
  const ollama = client || new Ollama({ host });
  const circuitBreaker = breaker || new CircuitBreaker({ name: 'ollama' });

  /**
   * @param {ChatMessage[]} messages
   * @returns {OllamaWireMessage[]}
   */
  function toWire(messages) {
    const wire = systemMessage
      ? [{ role: 'system', content: systemMessage }, ...messages.map(toOllamaMessage)]
      : messages.map(toOllamaMessage);
    const imageCount = wire.reduce((n, m) => n + (m.images?.length || 0), 0);
    if (imageCount) {
      logger.info(
        { backend: 'ollama', model, imageCount },
        `Ollama chat -> ${model} with ${imageCount} image(s) attached`
      );
    }
    return wire;
  }

  return {
    backend: 'ollama',
    model,
    /**
     * @param {{ messages: ChatMessage[] }} params
     */
    async chat({ messages }) {
      const wireMessages = toWire(messages);
      const response = await circuitBreaker.execute(() =>
        withRetry(
          () =>
            withTimeout(
              ollama.chat({
                model,
                messages: wireMessages,
                stream: false,
                // gemma4 defaults thinking ON and emits a (discarded) reasoning trace,
                // adding latency + tokens for no benefit since we only render content.
                // Explicitly disable it. See CLAUDE.md model-selection notes.
                think: false,
              }),
              timeoutMs,
              'Ollama chat'
            ),
          retryOptions
        )
      );
      const text = stripLlamaTokens(response?.message?.content || '');
      return { text };
    },
    /**
     * @param {{ messages: ChatMessage[], onDelta: DeltaHandler }} params
     */
    async chatStream({ messages, onDelta }) {
      const wireMessages = toWire(messages);
      // Wrap both stream creation and iteration inside circuitBreaker so
      // mid-stream provider drops count as breaker failures.
      return circuitBreaker.execute(() =>
        withTimeout(
          (async () => {
            const stream = await withRetry(
              () =>
                ollama.chat({
                  model,
                  messages: wireMessages,
                  stream: true,
                  think: false, // see chat() above
                }),
              retryOptions
            );
            let full = '';
            for await (const part of stream) {
              const raw = part?.message?.content || '';
              if (!raw) continue;
              full += raw;
              // Strip leaked special tokens per-delta without trimming, so legitimate
              // whitespace between chunks survives. A token split across two chunks
              // would slip through, but that has never been observed in practice; the
              // returned full text gets the strict strip either way.
              const delta = raw.replace(LLAMA_TOKEN_REGEX, '');
              if (delta) await onDelta(delta);
            }
            return { text: stripLlamaTokens(full) };
          })(),
          timeoutMs,
          'Ollama chatStream'
        )
      );
    },
  };
}

// --- Gemini ---------------------------------------------------------------

/**
 * @param {ChatMessage} m
 * @returns {GeminiContent}
 */
function toGeminiContent(m) {
  /** @type {GeminiContentPart[]} */
  const parts = [];
  if (m.content) parts.push({ text: m.content });
  if (m.images?.length) {
    for (const img of m.images) {
      parts.push({ inlineData: { mimeType: img.mimeType || 'image/png', data: img.data } });
    }
  }
  if (!parts.length) parts.push({ text: '' });
  return {
    role: m.role === 'assistant' ? 'model' : 'user',
    parts,
  };
}

/**
 * @param {{
 *   client: GeminiClientLike | null | undefined,
 *   model: string,
 *   systemMessage?: string,
 *   breaker?: CircuitBreakerLike,
 *   retryOptions?: RetryOptions,
 *   timeoutMs?: number,
 * }} options
 * @returns {StreamingChatAdapter}
 */
export function makeGeminiChat({
  client,
  model,
  systemMessage,
  breaker,
  retryOptions,
  timeoutMs = DEFAULT_LLM_TIMEOUT_MS,
}) {
  if (!client) {
    throw new Error('Gemini chat backend requires GEMINI_API_KEY to be configured');
  }
  const geminiClient = client;
  const circuitBreaker = breaker || new CircuitBreaker({ name: 'gemini-chat' });

  /**
   * @param {ChatMessage[]} messages
   * @returns {GeminiGenerateContentRequest}
   */
  function buildRequest(messages) {
    const contents = messages.map(toGeminiContent);
    /** @type {{ systemInstruction?: string }} */
    const config = {};
    if (systemMessage) config.systemInstruction = systemMessage;
    return { model, contents, ...(Object.keys(config).length ? { config } : {}) };
  }

  return {
    backend: 'gemini',
    model,
    /**
     * @param {{ messages: ChatMessage[] }} params
     */
    async chat({ messages }) {
      const req = buildRequest(messages);
      const response = await circuitBreaker.execute(() =>
        withRetry(
          () => withTimeout(geminiClient.models.generateContent(req), timeoutMs, 'Gemini chat'),
          retryOptions
        )
      );
      const text = response?.text || '';
      return { text };
    },
    /**
     * @param {{ messages: ChatMessage[], onDelta: DeltaHandler }} params
     */
    async chatStream({ messages, onDelta }) {
      if (!geminiClient.models.generateContentStream) {
        throw new Error('Gemini client does not support streaming');
      }
      const generateStream = geminiClient.models.generateContentStream.bind(geminiClient.models);
      const req = buildRequest(messages);
      return circuitBreaker.execute(() =>
        withTimeout(
          (async () => {
            const stream = await withRetry(() => generateStream(req), retryOptions);
            let full = '';
            for await (const chunk of stream) {
              const delta = chunk?.text || '';
              if (!delta) continue;
              full += delta;
              await onDelta(delta);
            }
            return { text: full };
          })(),
          timeoutMs,
          'Gemini chatStream'
        )
      );
    },
  };
}
