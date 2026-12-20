# Project-level description

## Purpose

`dsh-compaction-warm-cache` is a DeepSeek Harness (DSH) Host-only plugin that keeps context-compaction summary requests on the same key provider request envelope as the routed conversation request that produced the warm prefix. It mounts one `llm/stream` waterfall listener, matches only requests tagged `purpose: 'compaction'`, and copies the routed header's unset scalar controls (`reasoningEffort`, `temperature`); output-cap (`maxTokens`) alignment is an explicit opt-in. Providers that bucket prefix caches by reasoning effort (and gateways that rewrite requests whose effort is absent) then keep hitting instead of re-billing the replayed context.

The plugin has no UI, no tools, no commands, no storage and no runtime dependencies. It never modifies `messages`, `tools`, `toolHistory`, `sessionId`, `provider`, `model` or `purpose`, and never changes a normal conversation request.

## Current state and host baseline

- Package version `0.1.0` (`package.json`); runtime code exports no version.
- Host baseline DSH `>=0.3.0-rc.3 <0.4.0-0` (`engines.dsh`), Node.js `>=22.0.0`; optional peer `@deepseek-ai/dsh`. Runtime modules import only Node built-ins and sibling `lib/*.js`; no host package is imported directly.
- Verified against the installed DSH `0.3.0-rc.3` source layout: compaction-basic builds the summary request from `provider/model/messages/toolHistory/tools/maxTokens/sessionId/purpose`, and the `llm/stream` waterfall runs on the same mutable options object before adapter dispatch.
- Host-only bundle: `dsh.bundle.patch` inserts one `compaction-warm-cache` row; no `dsh.client` half, no locale UI, no config file writes. `locale/en.json` and `locale/zh.json` supply Plugin Manager title/description metadata; no `meta.detail` is declared, so the package README is the detail fallback.
- The repository uses `main` as its default branch. Publishing is designed for tag-triggered npm trusted publishing (OIDC + provenance) through `.github/workflows/publish.yml` once the public GitHub repository and npm package exist; the `vX.Y.Z` tag must match `package.json`.

## Scope and constraints

### Behavior

- The listener matches only `options.purpose === 'compaction'`. Ordinary turns carry no `purpose` (or another purpose) and are never touched; on DSH 0.3 they are dispatched through prepared calls whose options config must remain equal to the prepared config, so mutating them would fail dispatch with `INVALID_PREPARED_CALL`.
- Alignment runs only when the outgoing `options.provider` and `options.model` equal the latest routed header's `config.provider` and `config.model`. An explicitly configured summarization provider/model is left alone because another route may not accept the conversation route's effort or cap.
- Mirrored keys are limited to `reasoningEffort` and `temperature`. A key is copied only when `options[key] === undefined`, the routed header carries a usable value (non-empty string / finite number), and `header.adapterDefaults[key] !== true`. Adapter-materialized reasoning effort is left for the adapter to re-materialize identically on the summary call.
- `alignMaxTokens` defaults to false: prefix caches normally key on content rather than the output cap, while overwriting the summarizer's compaction budget with a smaller routed cap can truncate the summary once reasoning tokens count against it. When explicitly enabled, it overwrites `options.maxTokens` with the routed header's positive safe integer `maxTokens` even when `adapterDefaults.maxTokens === true`; invalid routed caps are ignored. When the routed header carries no `maxTokens` or alignment is off, the summarizer keeps its own cap.
- The options object is mutated in place; it is never replaced. Cordis's waterfall `next()` accepts no replacement arguments and the downstream chain continues with the original object. A frozen options object is skipped (fail-open), as is any missing session/header, route mismatch, malformed config or thrown error.
- The handler always calls `next()` exactly once and returns its downstream value; failures in session lookup, alignment or logging are swallowed so a broken plugin degrades to stock DSH behavior.
- No files are written, no session events are appended, no network requests are made and no secrets/prompts are logged. Tools and messages remain byte-identical to the summarizer's replay.

### Data and safety

- No plugin-owned persistent state exists. The only reads are `session.requestHeader()` from the live session service and the summarizer request itself; nothing is stored or sent elsewhere.
- Logs (when `log` is true) contain only the applied scalar field notes and the session id; no message content, tool schemas or headers are logged.
- Never commit real `$DSH_HOME` state, credentials or profile files. Offline tests use in-memory fake contexts and sessions and do not touch real state.
- The plugin is a workaround for current DSH compaction behavior. If upstream later forwards `reasoningEffort`/`temperature`/`maxTokens` in the summarizer envelope, the matching checks make this plugin a no-op without code changes.

### Repository and documentation conventions

- `docs/` records only current landed behavior and knowledge; entry and level rules are in [docs/README.md](README.md). Lower levels link to upper constraints instead of repeating them.
- Temporary scripts, probes and drafts go in the ignored `temp/<session ID or title>/`; builds, tests and runtime do not depend on `temp/`.
- Local profile details and cross-project maintenance belong in `AGENTS.md` and `.local/`, both ignored by Git.
- Changing code, defaults, alignment rules or release metadata updates the owning documentation level and regression tests.

## Flows and issue bucket

Project flows are split into the main flow (trunk), special cases (branches) and an issue bucket. The main flow covers the vast majority of changes; a special case states its trigger, the added/removed/replaced steps relative to the main flow, where it rejoins the main flow and how it is verified; anything neither covers goes to the issue bucket for periodic agent review.

### Main flow

1. **Change and verify.** Confirm the owning documentation level and the DSH `llm/stream` / session-header seam. Update `test/compaction-warm-cache.test.mjs` alongside the change. Run `npm run check` and `npm test` (offline, no real state). Installing into a linked profile requires a DSH restart to load the new module generation.
2. **Version and publish.** After user acceptance, bump `package.json` version, update README release notes/metadata/locale/awesome entry, commit/push `main`, create annotated tag `vX.Y.Z` and push branch + tag. CI verifies tag/package agreement and publishes through npm trusted publishing (OIDC, provenance). Tag/package disagreement fails the workflow; a published version cannot be re-tagged.
3. **Problem handling.** Existing flows handle known failures by their module rules. Anything neither the main flow nor a special case explains: preserve the request/header evidence (de-identified), record an entry in the issue bucket without retrying uncertain mutations, and fix the owning level plus regression tests before closing the entry.

### Special cases

| Trigger | Steps relative to the main flow | Rejoin and verification |
| --- | --- | --- |
| Explicit summarization route differs from conversation route | Skip alignment when `provider` or `model` differs from the routed header; the summary call keeps its own controls and adapter defaults | Return to the main request path; verify `test/compaction-warm-cache.test.mjs` route-mismatch cases |
| Latest routed header names a different route than the summary target (e.g. model-switch overflow recovery) | Skip alignment because only the live session's latest `requestHeader()` is consulted; historical headers are not scanned | Return to the main request path; verify route-mismatch cases in `test/compaction-warm-cache.test.mjs` |
| `header.adapterDefaults` marks a mirrored control | Do not inject that control explicitly; the adapter re-materializes the same default on both normal and summary calls. When `alignMaxTokens` is explicitly enabled, `maxTokens` still aligns because the summarizer always forces its own cap | Return to the main request path; verify adapter-defaults cases in `test/compaction-warm-cache.test.mjs` |
| Routed header omits `maxTokens` or carries a smaller cap | Default (`alignMaxTokens: false`) leaves the summarizer compaction budget unchanged; explicit opt-in aligns to the routed positive integer, and a smaller routed cap may truncate the summary | Return to the main request path; verify default/opt-in `maxTokens` cases in `test/compaction-warm-cache.test.mjs` |
| Missing `sessionId`, unloaded session, missing/throwing `requestHeader` or sessions service | Leave the compaction options untouched and call `next()` once (fail-open) | Return to the main request path; verify missing/error cases in `test/compaction-warm-cache.test.mjs` |
| Frozen request options or existing explicit summary controls | Skip mutation (or only set fields that are still unset); never replace the object or call `next` with replacement args | Return to the main request path; verify frozen/pre-set cases in `test/compaction-warm-cache.test.mjs` |
| Upstream DSH fix already forwards these controls | Alignment finds nothing to change and logs nothing; the plugin remains mounted harmlessly and can be removed | Confirm upstream envelope fields then uninstall; verify no-op cases in `test/compaction-warm-cache.test.mjs` |
| Config supplies unknown mirror keys or non-object config | Keep defaults for malformed config; filter mirror keys to the `reasoningEffort`/`temperature` allowlist | Return to the main request path; verify config normalization in `test/compaction-warm-cache.test.mjs` |
| Logger throws while reporting alignment | Swallow the logger failure after alignment; still call `next()` once with aligned options | Return to the main request path; verify logger-failure case in `test/compaction-warm-cache.test.mjs` |

### Issue bucket and review

The issue bucket records unknown scenarios outside the main flow and known special cases, plus items awaiting a decision because evidence is missing. The machine issue bucket is `.local/issues.md`, ignored by Git.

1. Merge duplicates; record first/last date, known occurrence count, impact, de-identified evidence, status, next review date and conclusion. Mark unknown counts as unknown and never double-count one event.
2. Before a write-capable maintenance task starts, check the review date per `AGENTS.md`; review all open items on the first maintenance after 7 days since the last review, and earlier when the same issue recurs or affects usability. Read-only tasks only report findings and do not edit records or widen authorization.
3. Answer both questions below for each open item and record the trade-off. Fix reproducible common defects in the main flow; add a special case with a clear trigger and regression tests; keep observing with the next evidence to collect when evidence is insufficient; record the closure basis when resolved or no longer applicable.
4. Update the review date and conclusion after a full review; never mark unreviewed items handled. There is no background scheduled job.

### The two questions

Maintain every main-flow step, special case and issue-bucket item by asking the same two questions:

1. If the exception did not happen this time, what did the ordinary user pay extra for it?
2. Would this work still be timely if done only after signs appear?

If the extra cost and timing trade-off cannot be stated, do not add the step or branch; keep observing or record it in the issue bucket.

## Repository layout

| Path | Content |
| --- | --- |
| `index.js` | Host entry: exports name/inject/apply, mounts the `llm/stream` waterfall listener and safe logging |
| `lib/align.js` | Pure config normalization, route-header lookup and scalar/envelope alignment helpers |
| `test/compaction-warm-cache.test.mjs` | Offline unit and fake-context listener tests |
| `scripts/check-manifest.mjs` | Dependency-free manifest/locale/icon/patch/docs/syntax check |
| `cordis.patch.yml`, `locale/*.json`, `icon.svg`, `assets/icon-180.png` | Bundle patch, metadata and icons |
| `contrib/awesome-dsh-plugin/` | Storefront listing entry |
| `docs/` | Current state and knowledge docs, entry in [docs/README.md](README.md) |
| `temp/`, `AGENTS.md`, `.local/` | Ignored temporary work, local maintenance and issue bucket |
