# Changelog

## [2.9.0](https://github.com/scarolan/data/compare/data-bolt-js-slack-chatbot-v2.8.1...data-bolt-js-slack-chatbot-v2.9.0) (2026-12-31)


### Features

* support text/code/log file attachments and multi-user thread context ([e00131b](https://github.com/scarolan/data/commit/e00131ba07f99a7edb7b347b756bb9e2e4d0acc0)), closes [#66](https://github.com/scarolan/data/issues/66)

## [2.8.1](https://github.com/scarolan/data/compare/data-bolt-js-slack-chatbot-v2.8.0...data-bolt-js-slack-chatbot-v2.8.1) (2026-12-31)


### Documentation

* replace README hero image with Gemini-generated Data and Spot ([16a8830](https://github.com/scarolan/data/commit/16a8830fbf7d61955f0c71819aeb439ea36048c2))

## [2.8.0](https://github.com/scarolan/data/compare/data-bolt-js-slack-chatbot-v2.7.0...data-bolt-js-slack-chatbot-v2.8.0) (2026-12-31)


### Features

* add bot status and diagnostics command (/status and @Data status) ([ed8dddd](https://github.com/scarolan/data/commit/ed8dddd8ff732890200f0a5c4b8a5b76a88ac87f)), closes [#71](https://github.com/scarolan/data/issues/71)


### Bug Fixes

* rename /status slash command to /diag ([f703bb6](https://github.com/scarolan/data/commit/f703bb668285ba847ee75cae7b676cc58a86d459))

## [2.7.0](https://github.com/scarolan/data/compare/data-bolt-js-slack-chatbot-v2.6.0...data-bolt-js-slack-chatbot-v2.7.0) (2026-12-30)


### Features

* stream top-level 1:1 DMs flat via chat.update ([15a18e5](https://github.com/scarolan/data/commit/15a18e503c35d110494279f8411c4de624c4e639))

## [2.6.0](https://github.com/scarolan/data/compare/data-bolt-js-slack-chatbot-v2.5.0...data-bolt-js-slack-chatbot-v2.6.0) (2026-12-30)


### Features

* add Ode to Spot poetry mode for poem and ode requests ([890d3fb](https://github.com/scarolan/data/commit/890d3fbeec4de3c26c75c759fd6ae10b520c2716)), closes [#73](https://github.com/scarolan/data/issues/73)

## [2.5.0](https://github.com/scarolan/data/compare/data-bolt-js-slack-chatbot-v2.4.0...data-bolt-js-slack-chatbot-v2.5.0) (2026-12-30)


### Features

* add precision probability estimator for odds queries ([b0a499f](https://github.com/scarolan/data/commit/b0a499f399289f016e98d5bf10536ae12eb551b9)), closes [#75](https://github.com/scarolan/data/issues/75)
* enable Slack App Home tab dashboard ([0a5b880](https://github.com/scarolan/data/commit/0a5b8805b0d2b06852142daeb87359cd43cacec1)), closes [#68](https://github.com/scarolan/data/issues/68)

## [2.4.0](https://github.com/scarolan/data/compare/data-bolt-js-slack-chatbot-v2.3.0...data-bolt-js-slack-chatbot-v2.4.0) (2026-12-30)


### Features

* add interactive LCARS Star Trek & tech trivia game (/trivia) ([#79](https://github.com/scarolan/data/issues/79)) ([51b32d0](https://github.com/scarolan/data/commit/51b32d0b60d6bfbbc8fac091a8af91d5a57625f9)), closes [#77](https://github.com/scarolan/data/issues/77)
* add Star Trek LCARS Block Kit triggers and rare Lore easter egg ([9e36955](https://github.com/scarolan/data/commit/9e36955addd645dd67e9ae54a46c421467a76841)), closes [#76](https://github.com/scarolan/data/issues/76)


### Bug Fixes

* harden chat, streaming, mentions, summarization, and shutdown resilience ([ab5762c](https://github.com/scarolan/data/commit/ab5762c234100d08154df61581763190c9b936ca))

## [2.3.0](https://github.com/scarolan/data/compare/data-bolt-js-slack-chatbot-v2.2.0...data-bolt-js-slack-chatbot-v2.3.0) (2026-12-29)


### Features

* add Prometheus /metrics, AsyncLocalStorage trace correlation, and live Redis integration tests ([#63](https://github.com/scarolan/data/issues/63)) ([024f2b8](https://github.com/scarolan/data/commit/024f2b88f3a5bc2a18c94a956ede429d571006b7))

## [2.2.0](https://github.com/scarolan/data/compare/data-bolt-js-slack-chatbot-v2.1.0...data-bolt-js-slack-chatbot-v2.2.0) (2026-12-29)


### Features

* add local interactive QA harness and Node 22 devcontainer ([818fe34](https://github.com/scarolan/data/commit/818fe349b02219bb7a4083bab112d7f2cb170e55))
* add local interactive QA harness and Node 22 devcontainer ([023b544](https://github.com/scarolan/data/commit/023b544053202fd72acaba6bf5c97fd1c147c0c9))
* add runbooks, AGENTS.md checks, health probes, circuit breakers, jscpd, and release-please ([#60](https://github.com/scarolan/data/issues/60)) ([325a2f7](https://github.com/scarolan/data/commit/325a2f7e3d11c450ba63bc7fbb950ed5ae9e657f))
* add structured JSON logging with redaction and secret scrubbing ([0dd6815](https://github.com/scarolan/data/commit/0dd6815210894c80000722501cf9e5a8fc9023b5))
* add structured JSON logging with redaction and secret scrubbing ([54beff6](https://github.com/scarolan/data/commit/54beff62e39d54e4af9f967202729e718b66ceb6))


### Bug Fixes

* bound image request matcher input ([7e1a748](https://github.com/scarolan/data/commit/7e1a7487786db8564763f4d2f65a437ceb558146))
* remove duplicate API call ([71b37e4](https://github.com/scarolan/data/commit/71b37e4afcd3f0674b39b2792f02da6f6c0015d0))
* remove trailing comma in lib/health.js and update sanitized readyz test ([#61](https://github.com/scarolan/data/issues/61)) ([f3aef65](https://github.com/scarolan/data/commit/f3aef651d5d5318c8e47a39d1603f85893e9928e))
