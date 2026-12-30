// Image generation via Gemini (Nano Banana). Client and model are injected
// so the unit tests can substitute a fake without making API calls.

import { logger } from './logger.js';
import { metrics } from './metrics.js';
import { withRetry, withTimeout } from './resilience.js';

/** @typedef {import('./types.js').CircuitBreakerLike} CircuitBreakerLike */
/** @typedef {import('./types.js').GeminiClientLike} GeminiClientLike */
/** @typedef {import('./types.js').RetryOptions} RetryOptions */

export const SLACK_FILE_SIZE_WARN_BYTES = 5 * 1024 * 1024;
const DEFAULT_IMAGE_TIMEOUT_MS = 60_000;

/**
 * @param {string} prompt
 * @param {{
 *   client: GeminiClientLike | null | undefined,
 *   model: string,
 *   breaker?: CircuitBreakerLike,
 *   retryOptions?: RetryOptions,
 *   timeoutMs?: number,
 * }} options
 * @returns {Promise<Buffer>}
 */
export async function generateImage(
  prompt,
  { client, model, breaker, retryOptions, timeoutMs = DEFAULT_IMAGE_TIMEOUT_MS }
) {
  if (!prompt || prompt.trim() === '') {
    throw new Error('Empty prompt provided for image generation');
  }
  if (!client) {
    throw new Error('GEMINI_API_KEY is not configured');
  }

  const startedAt = Date.now();
  let status = 'ok';
  logger.info({ model, promptLength: prompt.length }, 'Generating Gemini image');

  try {
    const callApi = () =>
      withRetry(
        () =>
          withTimeout(
            client.models.generateContent({ model, contents: prompt }),
            timeoutMs,
            'Gemini image generation'
          ),
        retryOptions
      );
    const response = breaker ? await breaker.execute(callApi) : await callApi();

    const parts = response?.candidates?.[0]?.content?.parts;
    const imagePart = parts?.find((p) => p.inlineData?.data);
    const base64Data = imagePart?.inlineData?.data;

    if (!base64Data) {
      const textPart = parts?.find((p) => p.text)?.text;
      logger.error({ model, textPart }, 'No image data in Gemini response');
      throw new Error(textPart || 'Received invalid response from image generation API');
    }

    const imageBuffer = Buffer.from(base64Data, 'base64');
    const fileSizeKB = (imageBuffer.length / 1024).toFixed(2);
    logger.info({ model, fileSizeKB }, 'Image generated successfully');

    if (imageBuffer.length > SLACK_FILE_SIZE_WARN_BYTES) {
      logger.warn(
        { model, fileSizeKB },
        `Generated image is very large (${fileSizeKB}KB), may exceed Slack limits`
      );
    }

    return imageBuffer;
  } catch (err) {
    status = 'error';
    throw err;
  } finally {
    metrics.incCounter(
      'data_image_generations_total',
      { status },
      1,
      'Total Gemini image generation requests by status.'
    );
    metrics.observeDuration(
      'data_image_generation_duration_seconds',
      (Date.now() - startedAt) / 1000,
      'End-to-end duration of Gemini image generation requests in seconds.'
    );
  }
}
