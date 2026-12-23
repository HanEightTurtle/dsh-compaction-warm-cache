# Project-level description

## Purpose

`dsh-compaction-warm-cache` is a DeepSeek Harness (DSH) Host-only plugin that keeps context-compaction summary calls on the same key request parameters as the routed conversation whose prefix they replay. It mounts one `llm/stream` waterfall listener, matches only requests tagged `purpose: 'compaction'`, and copies the routed header's unset `reasoningEffort` and `temperature` when the summary target provider/model matches the route. This reduces prefix-cache misses caused by request-parameter mismatch; it does not guarantee a cache hit, because providers and gateways decide caching and may still differ in other fields.

The plugin has no configuration, UI, tools, commands, storage, logging or runtime dependencies. It never modifies `messages`, `tools`, `toolHistory`, `maxTokens`, `sessionId`, `provider`, `model` or `purpose`, and never changes a normal conversation request.

## Current state and host baseline

- Package version `0.1.1` (`package.json`); runtime code exports no version.
- Host baseline DSH `>=0.3.0-rc.3 <0.4.0-0` (`engines.dsh`), Node.js `>=22.0.0`; optional peer `@deepseek-ai/dsh`. The runtime is a single `index.js` with no host package import.
- Verified against the installed DSH `0.3.0-rc.3` source: `dsh-compaction-basic` builds the summary request from `provider/model/messages/toolHistory/tools/maxTokens/sessionId/purpose` (omitting `reasoningEffort`/`temperature` and forcing its own `maxTokens`), and the `llm/stream` waterfall runs on the same mutable options object before adapter dispatch. The summarizer records its configured `maxTokens` in `compaction/summary`, so this plugin leaves `maxTokens` to the host (`dsh-compaction-basic` `maxTokens` / `modelPolicies[].maxTokens`) instead of rewriting only the outgoing request.
- Host-only bundle: `dsh.bundle.patch` inserts one config-free `compaction-warm-cache` row; no `dsh.client` half, no `client.js`. `locale/en.json` and `locale/zh.json` supply Plugin Manager title/description metadata; no `meta.detail` is declared, so the package README is the detail fallback.
- Internal docs (`README.md` user-facing, this file for maintenance) are not shipped in the npm package.
- The repository uses `main` as its default branch. Publishing is designed for tag-triggered npm trusted publishing (OIDC + provenance) through `.github/workflows/publish.yml`; the `vX.Y.Z` tag must match `package.json`.

## Host contract and behavior

- `inject = ['sessions']`; the listener reads the live session through `ctx.sessions.get(options.sessionId)`.
- Only the producer's `purpose: 'compaction'` tag counts; ordinary turns carry no `purpose` (or another purpose) and are never touched. On DSH 0.3 they are prepared calls whose config must equal the prepared config (`INVALID_PREPARED_CALL` otherwise).
- The routed header is the latest `requestHeader()` when its `config.provider` / `config.model` match the summary request. When they differ (for example, a failed model switch leaves a newer header while summary still targets the route that answered), the plugin scans session `request/header` events backwards for the latest matching route. A summary route never used by a request keeps its own controls.
- Mirrored keys are limited to `reasoningEffort` and `temperature`. A key is copied only when `options[key] === undefined` and the routed header carries a value. `adapterDefaults.reasoningEffort === true` is skipped because the adapter re-materializes the same default on both normal and summary calls; DSH's `adapterDefaults` only defines `reasoningEffort` and `maxTokens`.
- The options object is mutated in place before calling `next()` once, because Cordis's waterfall `next()` takes no replacement arguments and the downstream chain continues with the original object. Missing/malformed session or header, unmatched route and any thrown error (including a frozen options object) are skipped (fail-open) while `next()` still runs exactly once and returns its downstream value. No plugin error can veto a model call.
- Design rationale: providers may partition prefix-cache entries by request parameters such as reasoning effort, and some gateways rewrite requests when effort is absent (for example CLIProxyAPI's Codex executor injecting an `image_generation` tool for `gpt-6*` requests without `reasoning.effort`, changing the `tools` block). Aligning these scalar controls restores the matching prefix shape without touching replayed content or issuing extra calls. If upstream DSH later forwards these controls itself, the listener becomes a no-op and can be removed.
- No files are written, no session events are appended, no network requests are made and no prompt/tool/header content is logged. The only reads are session state/header history and the outgoing options.

## Development flow

1. **Confirm the behavior.** Check the running DSH summarizer and header contract, or reproduce with an offline test or de-identified request/header evidence.
2. **Modify.** Update `index.js`, its regression tests and any affected user metadata.
3. **Verify.** Run `npm run check` and `npm test`. After runtime changes, restart DSH at a safe time and verify a real compaction request; restarting DSH ends the current process and sessions.
4. **User acceptance.** Report changed files, check/test results and DSH verification to the user. Commit, push, tag or publish only after the user accepts and explicitly asks.

Unknown cases can be recorded in `.local/issues.md` (ignored by Git) with de-identified evidence; there is no mandatory review schedule or gate.

## Repository layout

| Path | Content |
| --- | --- |
| `index.js` | Single runtime file: exports name/inject/apply and aligns compaction requests |
| `test/compaction-warm-cache.test.mjs` | Offline behavior tests with in-memory fake contexts/sessions |
| `scripts/check-manifest.mjs` | Minimal release check: package boundaries, packed files and syntax |
| `cordis.patch.yml`, `locale/*.json`, `icon.svg`, `assets/icon-180.png` | Bundle patch, metadata and icons |
| `contrib/awesome-dsh-plugin/` | Storefront listing entry |
| `docs/project.md` | This project/host/maintenance reference; not shipped in the npm package |
| `temp/`, `AGENTS.md`, `.local/` | Ignored temporary work, local maintenance notes and optional issue notes |
