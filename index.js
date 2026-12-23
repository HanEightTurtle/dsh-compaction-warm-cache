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

function routedHeader(session, options) {
  if (typeof options.provider !== 'string' || options.provider.length === 0
    || typeof options.model !== 'string' || options.model.length === 0) return undefined
  const latest = session.requestHeader()
  if (latest?.config?.provider === options.provider && latest.config.model === options.model) {
    return latest
  }
  // A failed model switch can leave a newer header while compaction still
  // summarizes on the route that answered. Find that route's latest header.
  for (let seq = session.seq - 1; seq >= 0; seq -= 1) {
    const event = session.eventAt(seq)
    if (event?.type !== 'request/header') continue
    const header = event.data.header
    if (header?.config?.provider === options.provider && header.config.model === options.model) {
      return header
    }
  }
  return undefined
}

export function apply(ctx) {
  ctx.on('llm/stream', (options, next) => {
    try {
      if (options?.purpose === 'compaction') {
        const header = routedHeader(ctx.sessions.get(options.sessionId), options)
        if (header !== undefined) {
          const routed = header.config
          const defaults = header.adapterDefaults
          if (
            options.reasoningEffort === undefined
            && routed.reasoningEffort !== undefined
            && defaults?.reasoningEffort !== true
          ) {
            options.reasoningEffort = routed.reasoningEffort
          }
          if (
            options.temperature === undefined
            && routed.temperature !== undefined
          ) {
            options.temperature = routed.temperature
          }
        }
      }
    } catch {
      // Fail open: a broken lookup or alignment must never block a model call.
    }
    return next()
  }, { global: true })
}
