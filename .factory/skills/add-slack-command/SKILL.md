---
name: add-slack-command
description: Add a new canned trigger response or Slack slash command to Data following repo architecture, testability, manifest, and QA conventions.
---

# Add a Slack Command or Canned Trigger

Follow these steps whenever adding a new trigger-word matcher or slash command to `data-bolt-js-slack-chatbot`.

## 1. Keep Business Logic Pure in `lib/`

- **Canned trigger:** Add a pure matcher (`is<Trigger>(text)`) and response builder (`build<Trigger>Response(...)`) to `lib/responses.js` (or a new sibling module in `lib/`). Never instantiate external clients at module scope; accept `fetch` or API clients as parameters.
- **Slash command with external I/O:** Add a helper in `lib/` that receives injected clients via parameters, and wire any new client factory into `buildDeps()` in `lib/deps.js`.
- Use `logger` from `lib/logger.js` for structured logging — `console.*` is disallowed by ESLint (`no-console: error`).

## 2. Wire the Thin Handler in `app.js`

- Register canned triggers in `handleCannedTrigger()` (channel-wide) or inside the `app.message(directMention, ...)` handler in `registerHandlers(deps)`.
- Register slash commands with `app.command('/commandname', ...)` inside `registerHandlers(deps)`, calling `await ack()` first and sending ephemeral errors on failure.

## 3. Update `manifest.yaml` & Docs

- For any new slash command or required Slack scope, add it to `manifest.yaml`. Remind the operator to re-sync the manifest in `api.slack.com/apps` and reinstall the app to the workspace (see `docs/runbooks.md`).
- Update `buildHelpText()` in `lib/responses.js`, `CLAUDE.md`, and `README.md` if user-facing commands changed.

## 4. Add Tests & Run All Quality Gates

- Add unit tests in `test/responses.test.js` and handler tests in `test/app.test.js` with mocked external clients and zero env vars.
- Add or update local QA smoke coverage in `lib/qa-harness.js` if adding a major user workflow.
- Run all checks before committing:

```bash
npm run lint
npm run typecheck
npm run check:dead-code
npm run check:duplicates
npm run check:agents-md
npm run test:coverage
npm run qa:smoke
```
