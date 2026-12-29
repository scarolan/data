// Zero-dependency in-process Prometheus metrics registry exposed via GET /metrics
// on the optional health probe server (lib/health.js).

const DEFAULT_DURATION_BUCKETS = [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30];

/**
 * Escape a Prometheus label value per the text exposition format spec.
 * @param {string} value
 * @returns {string}
 */
function escapeLabelValue(value) {
  return value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
}

/**
 * Build a deterministic label key and formatted `{k="v",...}` suffix.
 * @param {Record<string, string>} labels
 * @returns {{ key: string, formatted: string }}
 */
function serializeLabels(labels) {
  const entries = Object.entries(labels).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) return { key: '', formatted: '' };
  const inner = entries.map(([k, v]) => `${k}="${escapeLabelValue(String(v))}"`).join(',');
  return { key: inner, formatted: `{${inner}}` };
}

/**
 * Create an isolated Prometheus metrics registry.
 * @param {{ startedAt?: number, buckets?: number[] }} [options]
 */
export function createMetricsRegistry(options = {}) {
  const startedAt = options.startedAt ?? Date.now();
  const buckets = options.buckets ?? DEFAULT_DURATION_BUCKETS;

  /** @type {Map<string, { help: string, values: Map<string, { formatted: string, value: number }> }>} */
  const counters = new Map();
  /** @type {Map<string, { help: string, counts: number[], sum: number, count: number }>} */
  const histograms = new Map();

  /**
   * Increment a counter metric by `delta`.
   * @param {string} name
   * @param {Record<string, string>} [labels]
   * @param {number} [delta]
   * @param {string} [help]
   */
  function incCounter(name, labels = {}, delta = 1, help = '') {
    let metric = counters.get(name);
    if (!metric) {
      metric = { help: help || `Counter metric ${name}`, values: new Map() };
      counters.set(name, metric);
    } else if (help && !metric.help) {
      metric.help = help;
    }
    const { key, formatted } = serializeLabels(labels);
    const existing = metric.values.get(key);
    if (existing) {
      existing.value += delta;
    } else {
      metric.values.set(key, { formatted, value: delta });
    }
  }

  /**
   * Record a duration observation (in seconds) into a histogram metric.
   * @param {string} name
   * @param {number} seconds
   * @param {string} [help]
   */
  function observeDuration(name, seconds, help = '') {
    const safeSeconds = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
    let hist = histograms.get(name);
    if (!hist) {
      hist = {
        help: help || `Duration histogram ${name}`,
        counts: buckets.map(() => 0),
        sum: 0,
        count: 0,
      };
      histograms.set(name, hist);
    }
    for (let i = 0; i < buckets.length; i += 1) {
      if (safeSeconds <= buckets[i]) hist.counts[i] += 1;
    }
    hist.sum += safeSeconds;
    hist.count += 1;
  }

  /**
   * Render all registered counters, histograms, and process gauges in
   * Prometheus text exposition format (0.0.4).
   * @returns {string}
   */
  function formatPrometheus() {
    /** @type {string[]} */
    const lines = [];

    const uptimeSeconds = Math.max(0, (Date.now() - startedAt) / 1000);
    lines.push('# HELP process_uptime_seconds Process uptime in seconds.');
    lines.push('# TYPE process_uptime_seconds gauge');
    lines.push(`process_uptime_seconds ${uptimeSeconds.toFixed(3)}`);

    const rssBytes = process.memoryUsage().rss;
    lines.push('# HELP process_resident_memory_bytes Resident memory size in bytes.');
    lines.push('# TYPE process_resident_memory_bytes gauge');
    lines.push(`process_resident_memory_bytes ${rssBytes}`);

    for (const [name, metric] of counters.entries()) {
      lines.push(`# HELP ${name} ${metric.help}`);
      lines.push(`# TYPE ${name} counter`);
      for (const { formatted, value } of metric.values.values()) {
        lines.push(`${name}${formatted} ${value}`);
      }
    }

    for (const [name, hist] of histograms.entries()) {
      lines.push(`# HELP ${name} ${hist.help}`);
      lines.push(`# TYPE ${name} histogram`);
      for (let i = 0; i < buckets.length; i += 1) {
        lines.push(`${name}_bucket{le="${buckets[i]}"} ${hist.counts[i]}`);
      }
      lines.push(`${name}_bucket{le="+Inf"} ${hist.count}`);
      lines.push(`${name}_sum ${hist.sum.toFixed(6)}`);
      lines.push(`${name}_count ${hist.count}`);
    }

    return `${lines.join('\n')}\n`;
  }

  function reset() {
    counters.clear();
    histograms.clear();
  }

  return { incCounter, observeDuration, formatPrometheus, reset };
}

export const metrics = createMetricsRegistry();
