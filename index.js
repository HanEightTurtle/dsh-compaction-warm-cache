/**
 * compaction-warm-cache: keep DSH compaction summary requests on the same
 * provider request envelope as the routed conversation request.
 *
 * `dsh-compaction-basic` replays the conversation prefix for a summarization
 * call so the provider's warm prefix cache can be reused, but in DSH 0.3 its
 * envelope drops the routed `reasoningEffort`/`temperature` and forces its own
 * `maxTokens`. A provider whose prefix cache is bucketed by reasoning effort
 * then misses the whole replayed context; a gateway such as CLIProxyAPI's
 * Codex executor may even rewrite the request when effort is absent (for
 * example injecting the hosted image_generation tool), changing the tools
 * block and invalidating the cache from that point on.
 *
 * This Host-only plugin mounts one `llm/stream` waterfall listener for requests
 * its own caller tagged `purpose: 'compaction'`. It copies only unset scalar
 * controls from the session's latest routed request header (skipping values the
 * header marks as adapter defaults) and can optionally align the output cap
 * with the routed value. Every other request, every message/tool, and every
 * error path falls through to `next()` unchanged.
 */
import {
  alignCompactionOptions,
  isCompactionRequest,
  readRoutedHeader,
  resolveConfig,
} from './lib/align.js'

export const name = 'compaction-warm-cache'
export const inject = ['sessions']

/** Log through the host logger when present; logging must never break a call. */
function logLine(ctx, level, message) {
  try {
    const logger = ctx?.logger
    if (logger !== undefined && typeof logger[level] === 'function') logger[level](message)
  } catch {
    // A logger that throws is the logger's problem, not the turn's.
  }
}

export function apply(ctx, config = {}) {
  const resolved = resolveConfig(config)
  if (!resolved.enabled) return
  ctx.on('llm/stream', (options, next) => {
    try {
      // Compaction-basic builds an unfrozen literal; a frozen object cannot be
      // rewritten in place and must be left to the downstream adapter.
      if (isCompactionRequest(options) && !Object.isFrozen(options)) {
        const header = readRoutedHeader(ctx, options.sessionId)
        if (header !== undefined) {
          const applied = alignCompactionOptions(options, header, resolved)
          if (applied.length > 0 && resolved.log) {
            logLine(
              ctx,
              'info',
              `[compaction-warm-cache] aligned compaction request (${applied.join(' ')}) session=${String(options.sessionId)}`,
            )
          }
        }
      }
    } catch {
      // Fail open: a broken lookup or alignment must never block a model call.
    }
    return next()
  }, { global: true })
}
