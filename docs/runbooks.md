# Operational Runbooks

Production runbooks for operating and troubleshooting **Data** (`data-bolt-js-slack-chatbot`), a Node.js 22+ Slack Socket Mode chatbot.

## 1. Service Lifecycle (`systemd`)

The reference deployment runs as a `systemd` service (`bot-data.service`) invoking `npm start`.

```bash
# Check service status and recent structured JSON logs
sudo systemctl status bot-data.service
journalctl -u bot-data.service -n 100 --no-pager

# Follow live logs filtered by error/warn level (with jq)
journalctl -u bot-data.service -f -o cat | jq 'select(.level == "error" or .level == "warn" or .level == "fatal")'

# Graceful restart (sends SIGTERM -> app.stop() -> health server close)
sudo systemctl restart bot-data.service
```

If startup exits immediately with code `1`, inspect the log for `Missing required environment variables` (`SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN`, `SLACK_BOT_USER_NAME`, and `GEMINI_API_KEY` when `CHAT_BACKEND=gemini`).

## 2. Health, Readiness & Prometheus Metrics

When `HEALTH_PORT` is set (for example `HEALTH_PORT=8080`), the bot exposes lightweight HTTP endpoints via `lib/health.js` and `lib/metrics.js`:

- `GET /healthz` — Liveness probe. Returns `200 OK` with `{ "status": "ok", "service": "data-slackbot", "uptimeSeconds": ... }`.
- `GET /readyz` — Readiness probe. Checks that the Bolt app is started and `convoStore` is reachable; returns `200 OK` (`{ "status": "ready" }`) or `503 Service Unavailable` (`{ "status": "not_ready", "reason": "..." }`).
- `GET /metrics` — Prometheus text exposition (`0.0.4`) with `data_chat_turns_total`, `data_chat_duration_seconds`, `data_circuit_breaker_trips_total`, `data_retries_total`, `data_http_probe_requests_total`, `process_uptime_seconds`, and `process_resident_memory_bytes`.

```bash
curl -fsS http://127.0.0.1:${HEALTH_PORT:-8080}/healthz
curl -fsS http://127.0.0.1:${HEALTH_PORT:-8080}/readyz
curl -fsS http://127.0.0.1:${HEALTH_PORT:-8080}/metrics
```

## 3. Slack App Manifest & Scope Updates

Whenever `manifest.yaml` changes (new slash command, event subscription, or OAuth scope such as `reactions:read` / `reactions:write`):

1. Open [api.slack.com/apps](https://api.slack.com/apps) and select **Data**.
2. Go to **App Manifest**, paste the updated `manifest.yaml`, and click **Save Changes**.
3. Go to **Install App** and click **Reinstall to Workspace** (saving the manifest alone does not grant new scopes).
4. Restart `bot-data.service` if tokens were rotated.

**Symptom:** Bot replies work, but `:brain:` thinking reactions never appear and logs show `missing_scope`.
**Fix:** Re-sync `manifest.yaml` and reinstall the app so `reactions:read` and `reactions:write` are active.

## 4. Redis / Conversation Memory Recovery

Conversation history lives in Redis via Keyv (`convo:<userId>`, TTL controlled by `MEMORY_TTL_HOURS`, default 24h).

```bash
# Verify Redis connectivity
redis-cli -u "${REDIS_URL:-redis://localhost:6379}" ping

# Restart local Redis if down
sudo systemctl restart redis-server
```

- **Corrupted or stale user context:** Ask the user to run `/forget` in Slack (calls `clearHistory`), or delete the single key `data-slackbot:convo:<userId>` in Redis.
- **Credential safety:** Never echo raw `REDIS_URL` with embedded passwords into tickets or chat; `lib/logger.js` automatically scrubs URL credentials in structured logs.

## 5. LLM Backend Outage & Circuit Breaker Triage

External LLM and image requests are wrapped by `CircuitBreaker` and retry helpers in `lib/resilience.js`. If an upstream provider fails repeatedly (`failureThreshold`, default 5 consecutive failures), the breaker opens for `resetTimeoutMs` (default 30s) so requests fail fast instead of piling up.

### Ollama (`CHAT_BACKEND=ollama`, default)

```bash
# Verify Ollama endpoint and pulled models
curl -fsS "${OLLAMA_HOST:-http://localhost:11434}/api/tags" | jq '.models[].name'

# Fallback to dense vision model if MoE default misbehaves
# Set OLLAMA_MODEL=gemma4:31b in .env and restart bot-data.service
```

### Failover to Gemini

If the self-hosted Ollama host is unreachable and `GEMINI_API_KEY` is configured:

1. Set `CHAT_BACKEND=gemini` in `.env`.
2. Restart `bot-data.service`.
3. Verify replies in Slack or run `npm run qa:smoke` locally before redeploying.

### Gemini `/image` Failures

- Confirm `GEMINI_API_KEY` is valid and has quota for `GEMINI_IMAGE_MODEL` (default `gemini-3.1-flash-image`).
- Inspect structured logs for `No image data in Gemini response` (usually a model safety refusal surfaced directly to the user).

## 6. Diagnostics & Log Level Changes

Structured JSON logs are controlled by `LOG_LEVEL` (`fatal`, `error`, `warn`, `info`, `debug`, `trace`, `silent`).

- Temporarily set `LOG_LEVEL=debug` in `.env` and restart `bot-data.service` to diagnose issues, then return to `LOG_LEVEL=info`.
- Every Slack message, mention, and slash-command turn runs inside a correlated `traceId` / `spanId` context (`lib/trace.js`) automatically injected into every `pino` JSON log line; filter logs for one turn via `jq 'select(.traceId == "<id>")'`.
- `lib/logger.js` automatically redacts sensitive fields (`token`, `apiKey`, `password`, `authorization`, `cookie`) and scrubs Slack tokens (`xox*`/`xapp-*`), Gemini API keys (`AIza*`), Bearer tokens, and URL credentials from messages and error stacks.

## 7. Pre-Deploy Verification

Run the full local quality and zero-secret QA suite before deploying changes:

```bash
npm run lint
npm run typecheck
npm run check:dead-code
npm run check:duplicates
npm run check:agents-md
npm run test:coverage
npm run qa:smoke
```
