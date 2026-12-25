/**
 * compaction-warm-cache: keep DSH compaction summary calls on the same key
 * request parameters as the routed conversation whose prefix they replay.
 *
 * DSH 0.3's `dsh-compaction-basic` replays the conversation prefix for a
 * `purpose: 'compaction'` summary call but omits the routed request's
 * `reasoningEffort` and `temperature`. Providers keying prefix caches by those
 * controls, or gateways that rewrite a request when effort is absent, then miss
 * the warm prefix. This Host-only plugin mounts one `llm/stream` waterfall
 * listener and fills only those unset scalar controls from the latest routed
 * request header matching the summary route. Everything else falls through to
 * `next()` unchanged.
 */
export const name = 'compaction-warm-cache'
export const inject = ['sessions']

function sameRoute(header, options) {
  return header?.config?.provider === options.provider
    && header.config.model === options.model
}

function applyHeader(ctx, options, { config, adapterDefaults }) {
  try {
    if (options.reasoningEffort === undefined && config.reasoningEffort !== undefined
      && adapterDefaults?.reasoningEffort !== true) {
      options.reasoningEffort = config.reasoningEffort
    }
    if (options.temperature === undefined && config.temperature !== undefined) {
      options.temperature = config.temperature
    }
  } catch (error) {
    warnSkipped(ctx, 'header-write', error)
  }
}

function warnSkipped(ctx, stage, error) {
  try {
    const type = error instanceof TypeError ? 'TypeError' : error instanceof Error ? 'Error' : 'non-Error'
    ctx.logger?.warn?.(`[compaction-warm-cache] alignment skipped: ${stage} (${type})`)
  } catch {
    // Logging must never break a model call.
  }
}

async function* scanHistory(ctx, session, options, next) {
  try {
    const events = await session.readEvents()
    const match = events.findLast(event => event?.type === 'request/header' && sameRoute(event.data?.header, options))
    if (match) applyHeader(ctx, options, match.data.header)
  } catch (error) {
    warnSkipped(ctx, 'history-read', error)
  }
  yield* next()
}

export function apply(ctx) {
  ctx.on('llm/stream', (options, next) => {
    if (options?.purpose !== 'compaction') return next()
    if (options.reasoningEffort !== undefined && options.temperature !== undefined) return next()
    if (typeof options.provider !== 'string' || options.provider.length === 0
      || typeof options.model !== 'string' || options.model.length === 0) return next()
    try {
      const session = ctx.sessions.get(options.sessionId)
      if (session !== undefined) {
        const latest = session.requestHeader()
        // A failed model switch can leave a newer header than the route that answered.
        if (!sameRoute(latest, options)) return scanHistory(ctx, session, options, next)
        applyHeader(ctx, options, latest)
      }
    } catch (error) {
      warnSkipped(ctx, 'session-read', error)
    }
    return next()
  }, { global: true })
}
