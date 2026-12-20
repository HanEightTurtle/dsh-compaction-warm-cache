# Configuration, logging and failure behavior

## Configuration

Every key is optional. Defaults match `DEFAULT_CONFIG` in `lib/align.js` and the example in `cordis.patch.yml`.

| Field | Default | Meaning |
| --- | --- | --- |
| `enabled` | `true` | Master switch; only a literal `false` disables the listener mount |
| `log` | `true` | Write one info line per aligned compaction request; only a literal `false` silences it |
| `mirror` | `['reasoningEffort', 'temperature']` | Scalar controls copied from the routed header when unset and not marked by `adapterDefaults`; unknown/unsafe names are ignored |
| `alignMaxTokens` | `false` | Optional: overwrite `options.maxTokens` with the routed positive integer `maxTokens` when present and different; off by default to protect the summarizer's compaction budget |

Examples:

```yaml
# Only effort, keep the summarizer's own output cap
config:
  mirror: [reasoningEffort]
  alignMaxTokens: false

# Also align the output cap when a gateway includes it in its request envelope
# Caution: a smaller routed cap can truncate the summary.
config:
  alignMaxTokens: true

# Disable all alignment without uninstalling the bundle
config:
  enabled: false
```

## Field behavior details

- `reasoningEffort` must be a non-empty string in the routed `config`; `adapterDefaults.reasoningEffort === true` skips explicit copying.
- `temperature` must be a finite number; `adapterDefaults.temperature === true` (if a future adapter marks it) also skips explicit copying.
- `maxTokens` alignment is off by default. When enabled, it accepts only positive safe integers from the routed header; `0`, negative numbers, floats, numeric strings, `null`, `undefined`, `NaN` and unsafe integers leave the summarizer cap unchanged. If the summarizer already has the same value, nothing is recorded/applied. Prefer leaving it off unless a gateway's cache or request validation depends on the output cap.
- Pre-existing `options.reasoningEffort` / `options.temperature` values are never overwritten.
- The applied note order is the normalized `mirror` order followed by `maxTokens` (only when `alignMaxTokens: true`). Log format:

  ```text
  [compaction-warm-cache] aligned compaction request (reasoningEffort=xhigh maxTokens=32768 (was 65536)) session=<sessionId>
  ```

## Failure and special-case matrix

| Situation | Behavior |
| --- | --- |
| `purpose` is absent or another value | No-op, `next()` once |
| `options` is frozen | No-op (cannot mutate in place), `next()` once |
| `sessionId` empty/missing | No-op, `next()` once |
| Sessions service or session missing, `get`/`requestHeader` throws | No-op, `next()` once |
| Header has no valid provider/model or route differs from `options` | No-op, `next()` once |
| Routed config lacks the mirrored field or carries invalid value | Leave that field untouched |
| Routed config omits `maxTokens`, or `alignMaxTokens` is false | Leave the summarizer's own `maxTokens` untouched |
| Summary route differs from the latest live header (explicit target or model-switch recovery) | No-op, `next()` once; historical headers are not scanned |
| Logger throws while logging | Alignment stays applied; log error swallowed; `next()` once |
| Plugin `enabled: false` | No listener registered |
| Future DSH already supplies the controls | Alignment computes no applied notes and logs nothing; plugin becomes a no-op |
| Normal conversation request | Never touched (prepared-call semantics must stay unchanged) |
