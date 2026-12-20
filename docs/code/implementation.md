# Code-level implementation and invariants

## Source map

| File | Role |
| --- | --- |
| `index.js` | Host entry: exports `name`, `inject = ['sessions']`, `apply`; normalizes config, mounts the global `llm/stream` listener, logs alignment safely and always returns `next()` once. |
| `lib/align.js` | Pure helpers: `MIRRORABLE_KEYS`, `DEFAULT_MIRROR`, `DEFAULT_CONFIG`, `isCompactionRequest`, `resolveConfig`, `readRoutedHeader`, `alignCompactionOptions`. No I/O, no host imports. |
| `test/compaction-warm-cache.test.mjs` | Offline tests for tag/route/field gates, config allowlist, adapterDefault rules, maxTokens validation, in-place mutation, frozen/normal requests, listener registration, logging and fail-open paths. |
| `scripts/check-manifest.mjs` | Dependency-free manifest, exports/files, locale metadata, icon/raster checks, awesome entry, bundle patch, docs presence and syntax check. |
| `cordis.patch.yml`, `locale/`, `icon.svg`, `assets/icon-180.png`, `contrib/` | Bundle patch, display metadata, icons and storefront listing entry. |

## Invariants

1. **Compaction only** — only `options.purpose === 'compaction'` may be mutated. Normal requests are frozen/prepared calls and must stay byte-identical.
2. **Same route only** — alignment requires routed `config.provider` / `config.model` to equal `options.provider` / `options.model`; a different explicit summarization route is never touched.
3. **Scalar allowlist** — only `reasoningEffort` and `temperature` can be mirrored, and only when the summarizer left them unset and `header.adapterDefaults[key] !== true`; `maxTokens` alignment is opt-in (`alignMaxTokens`, default false) and accepts only a positive safe integer routed value. Messages, tools, toolHistory, sessionId, provider, model, purpose and signal are never modified.
4. **In-place mutation** — Cordis waterfall `next()` ignores arguments; the original options object must be mutated before `next()`. A frozen object is skipped, not cloned or replaced.
5. **Fail-open, next exactly once** — every lookup/alignment/logging failure degrades to stock DSH behavior; the handler returns the downstream `next()` result once and never vetoes or retries.
6. **Host-only, no state** — no `client.js`, no `dsh.client`, no dependencies, no direct `@deepseek-ai/*` imports, no files/network/session writes; only `session.requestHeader()` and the outgoing options are read.
7. **No concurrent host mutation** — the handler is synchronous and does not await, so it cannot interleave with another `llm/stream` listener or alter a request after dispatch.

## Test touchpoints

- `test/compaction-warm-cache.test.mjs` — plugin export contract; `isCompactionRequest` tag gate; `resolveConfig` defaults/allowlist/empty mirror/enabled/log/alignMaxTokens; `readRoutedHeader` success/`ctx.get` fallback/missing/throwing; `alignCompactionOptions` mirror/default-off maxTokens/opt-in maxTokens/invalid values/adapterDefaults/route mismatch/pre-set controls/reference preservation; `apply` global listener registration, mutate-before-next-once, normal/frozen isolation, logger failure, missing session/service errors, config overrides and fallback service lookup.

`npm run check` verifies manifest, exports/files, locale metadata, icons, awesome entry, patch insertion, docs presence and syntax; `npm test` runs the offline `node --test test/*.test.mjs` suite.
