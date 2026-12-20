# Project documentation

`docs/` records the current landed state of the plugin and knowledge that moves with the repository. It does not hold machine profile paths, credentials, temporary investigations or release history. Each constraint is written once at the level that owns it; lower levels link rather than repeat.

| Level | Document | Records | Does not repeat |
| --- | --- | --- | --- |
| Project | [project.md](project.md) | Purpose, current version and host baseline, scope/non-goals, data and repository conventions, flows and issue-bucket review | Module fields, function-level flow |
| Architecture | [architecture.md](architecture.md) | Plugin/DSH boundary, compaction request envelope, alignment rules, in-place mutation and fail-open behavior, cache effect | Single config field, source-line walkthrough |
| Module | [modules/compaction-cache.md](modules/compaction-cache.md) | Configuration defaults, per-field behavior, logging, special cases and failure behavior | Request-envelope or waterfall internals already stated above |
| Code | [code/implementation.md](code/implementation.md) | Source map, invariants, and test touchpoints | Restatement of upper-level rules |

Machine profile details, local deployment and cross-project maintenance stay in the ignored `AGENTS.md` and `.local/`. Session scripts and drafts go in the ignored `temp/<session ID or title>/`. The user-facing reference remains [README.md](../README.md).

## Topic index

| Topic | Entry |
| --- | --- |
| Purpose, version baseline, scope, data rules, documentation rules | [project.md](project.md) |
| Main flow, special cases, issue bucket and the two questions | [Flows and issue bucket](project.md#flows-and-issue-bucket) |
| Plugin boundary, compaction envelope, alignment rules, in-place mutation, cache effect | [architecture.md](architecture.md) |
| Config fields, logging and failure behavior | [modules/compaction-cache.md](modules/compaction-cache.md) |
| Source map, invariants and tests | [code/implementation.md](code/implementation.md) |
| Install, usage and development | [README.md](../README.md) |

## Documentation checks

- Changing the host baseline, package version or publish metadata updates [project.md](project.md#current-state-and-host-baseline), [README.md](../README.md), `package.json`, locale metadata and the awesome entry; `scripts/check-manifest.mjs` verifies the manifest, locale metadata, icons, patch, docs presence and syntax.
- Changing request-envelope inheritance or alignment rules updates [architecture.md](architecture.md), [modules/compaction-cache.md](modules/compaction-cache.md) and `test/compaction-warm-cache.test.mjs`.
- Changing `llm/stream` registration, session lookup or fail-open boundaries updates [architecture.md](architecture.md), [code/implementation.md](code/implementation.md) and `test/compaction-warm-cache.test.mjs`.
- Verification is offline: `npm run check`, `npm test`; tests use plain in-memory fakes and never touch real sessions or profile state.
