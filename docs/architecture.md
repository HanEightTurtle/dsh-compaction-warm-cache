# Architecture

## Plugin and DSH boundary

`index.js` exports `name = 'compaction-warm-cache'`, `inject = ['sessions']` and `apply(ctx, config)`. It creates no service, tool, command, UI or storage. `apply` normalizes config once and registers one listener:

```js
ctx.on('llm/stream', (options, next) => { /* align compaction only */ return next() }, { global: true })
```

The listener is global so it observes every LLM dispatch regardless of which agent or preset context issued it. It does not import any `@deepseek-ai/*` package; `lib/align.js` uses plain JavaScript and reads the sessions service through `ctx.sessions` (with a `ctx.get('sessions')` fallback) only when resolving a live session header. Plugin disposal drops the listener with the plugin context.

## DSH compaction request envelope

DSH 0.3's `dsh-compaction-basic` appends a checkpoint instruction as a final user message to the replayed conversation prefix and calls `ctx.llm.stream()` directly with:

```js
{
  provider, model,
  messages,                 // replayed system/tools/history prefix + instruction
  toolHistory,
  tools,                    // same active schemas as the routed request
  maxTokens: compactionConfig.maxTokens,
  sessionId,
  purpose: 'compaction',
  signal,
}
```

`provider` and `model` are read from the conversation route, but `reasoningEffort` and `temperature` are absent and `maxTokens` is forced to the compaction budget. The session's latest `request/header` event records the exact routed `config` (provider, model, reasoning effort, temperature, max tokens, ...) and `adapterDefaults` (which fields the adapter materialized, e.g. a model default effort).

Because providers partition prefix-cache entries by the request envelope (notably thinking strength), or because a gateway rewrites a request when the reasoning effort is absent (CLIProxyAPI's Codex executor injects `image_generation` into `tools` for `gpt-6*` Responses-Lite requests without `reasoning.effort`), the summary call can invalidate the entire replayed prefix even though its message prefix is byte-identical. Aligning the scalar envelope restores the match without changing the replayed content or adding model calls.

## Alignment rules

`lib/align.js` implements four layers:

1. **Tag gate** — `isCompactionRequest` matches only `purpose === 'compaction'`. This is the producer's own tag, not text matching on the final instruction.
2. **Route gate** — the routed header's `config.provider`/`config.model` must both be non-empty and equal `options.provider`/`options.model`. A configured different summarization route keeps its own capabilities.
3. **Mirror controls** — from the normalized `mirror` allowlist (`reasoningEffort`, `temperature`), copy a value only when `options[key] === undefined`, the routed value is valid (non-empty string for effort, finite number for temperature), and `header.adapterDefaults[key] !== true`. Adapter-defaulted effort is re-materialized by the adapter on both calls; explicitly copying it would freeze a default that DSH deliberately leaves to the adapter.
4. **Output cap alignment (opt-in)** — `alignMaxTokens` defaults to false. When explicitly true and routed `config.maxTokens` is a positive safe integer, set `options.maxTokens` to it if different, regardless of `adapterDefaults.maxTokens`. It stays off by default because the summarizer forces its own compaction budget and a smaller routed cap can truncate the summary once hidden reasoning tokens count against it; major provider prefix caches normally ignore the output cap. When the routed header lacks `maxTokens`, the summarizer keeps its own cap.

The plugin never edits `messages`, `tools`, `toolHistory`, `sessionId`, `provider`, `model`, `purpose` or `signal`. It never changes a normal request; DSH 0.3 dispatches normal turns through prepared calls whose options must equal the prepared config before adapter dispatch (`INVALID_PREPARED_CALL` otherwise), and only compaction constructs an unfrozen `purpose: 'compaction'` literal.

## In-place mutation and failure behavior

Cordis's waterfall `next()` takes no arguments: the next listener and the inner adapter dispatch keep using the original `options` reference. The plugin therefore mutates `options` in place before calling `next()` once. If `options` is frozen (for example a future DSH version freezes the summarizer envelope), the plugin cannot rewrite it and fails open, leaving it untouched.

The listener wraps all lookup and alignment in a `try/catch`; any failure in session lookup, header reading, config handling or logging is swallowed and `next()` still runs exactly once with the downstream result returned unchanged. The plugin never calls `next()` twice and never vetoes the stream. When `sessionId` is absent, the session is not live, the header is missing/malformed, or the routes differ, it degrades to stock DSH behavior.

## Cache and privacy effect

- Restored controls make the summary request envelope match the routed turn whose prefix is being replayed, so providers keying cache buckets by effort and gateways deriving tools/parameters from reasoning effort see the same request shape and can reuse the warm prefix.
- The remaining differences are the appended compaction instruction, the `purpose: 'compaction'` field (visible to custom `prepareHeaders` hooks), and `maxTokens` when the routed header omits it or alignment is left off; custom gateways that derive request shape from those fields may still miss. Explicit different summarization routes and summary routes that no longer match the latest live header (model-switch/overflow recovery) are skipped by design rather than scanning historical headers.
- No file, state, session event or network destination is touched. The only data read is the live session's latest request header; logs contain only field notes and session id, never prompt/tool/header content.
