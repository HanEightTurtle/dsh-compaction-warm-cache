/**
 * Pure alignment helpers for dsh-compaction-warm-cache.
 *
 * DSH 0.3's `dsh-compaction-basic` replays the conversation prefix for a
 * summarization call tagged `purpose: 'compaction'`, but its request envelope
 * carries only provider/model, the replayed messages/tools, its own output cap,
 * sessionId and purpose. It drops the routed request's `reasoningEffort` and
 * `temperature`, and always sets its own `maxTokens`. Providers whose prompt
 * cache is keyed by the request envelope (or gateways that rewrite a request
 * whose reasoning effort is absent) then miss the warm prefix.
 *
 * This module contains no I/O and imports no host package. The Host entry
 * mounts one `llm/stream` listener and passes the live session header here.
 */

/** Scalar request controls this plugin is allowed to mirror from the routed header. */
export const MIRRORABLE_KEYS = Object.freeze(['reasoningEffort', 'temperature'])

/** Default mirrored controls, in application order. */
export const DEFAULT_MIRROR = MIRRORABLE_KEYS

/** Documented defaults for the plugin config. */
export const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  log: true,
  mirror: DEFAULT_MIRROR,
  alignMaxTokens: false,
})

/** Whether a value is a usable non-null object. */
export function isObject(value) {
  return value !== null && typeof value === 'object'
}

/**
 * Whether the request identifies itself as the compaction summarizer's call.
 *
 * Only the producer's explicit tag counts. An ordinary turn that happens to
 * quote the compaction instruction is never matched, so its frozen prepared
 * options are never touched.
 *
 * @param options - request envelope observed at the `llm/stream` waterfall.
 * @returns whether the envelope carries the compaction purpose tag.
 */
export function isCompactionRequest(options) {
  return isObject(options) && options.purpose === 'compaction'
}

/**
 * Normalize user configuration over the documented defaults.
 *
 * Only MIRRORABLE_KEYS may be mirrored; unknown names are ignored so a config
 * can never copy provider, model, messages, tools or purpose onto the request.
 * An explicitly supplied mirror array (including an empty one) is honoured.
 *
 * @param config - raw plugin config, or nothing.
 * @returns normalized `{ enabled, log, mirror, alignMaxTokens }`.
 */
export function resolveConfig(config) {
  const source = isObject(config) ? config : {}
  const mirrorSource = Array.isArray(source.mirror) ? source.mirror : DEFAULT_MIRROR
  const mirror = []
  for (const item of mirrorSource) {
    if (typeof item !== 'string') continue
    const key = item.trim()
    if (!MIRRORABLE_KEYS.includes(key) || mirror.includes(key)) continue
    mirror.push(key)
  }
  return {
    enabled: source.enabled !== false,
    log: source.log !== false,
    mirror,
    alignMaxTokens: source.alignMaxTokens === true,
  }
}

/** Resolve the injected sessions service through either Cordis accessor. */
function sessionsOf(ctx) {
  if (!isObject(ctx)) return undefined
  let service
  try {
    service = ctx.sessions
  } catch {
    service = undefined
  }
  if (isObject(service)) return service
  if (typeof ctx.get === 'function') {
    try {
      service = ctx.get('sessions')
    } catch {
      service = undefined
    }
    if (isObject(service)) return service
  }
  return undefined
}

/**
 * Read the latest routed request header of a live session, never throwing.
 *
 * The header is the last request the session actually sent to its provider:
 * its `config` is the exact route plus controls that produced the warm prefix.
 *
 * @param ctx - plugin context carrying the sessions service.
 * @param sessionId - the outgoing request's session id.
 * @returns the session header, or undefined when unavailable.
 */
export function readRoutedHeader(ctx, sessionId) {
  if (typeof sessionId !== 'string' || sessionId.length === 0) return undefined
  const sessions = sessionsOf(ctx)
  if (!isObject(sessions) || typeof sessions.get !== 'function') return undefined
  let session
  try {
    session = sessions.get(sessionId)
  } catch {
    return undefined
  }
  if (!isObject(session) || typeof session.requestHeader !== 'function') return undefined
  try {
    const header = session.requestHeader()
    return isObject(header) ? header : undefined
  } catch {
    return undefined
  }
}

/**
 * Align a compaction summarization envelope with the routed request header.
 *
 * Rules:
 * - only when the compaction target route (`options.provider`/`options.model`)
 *   equals the latest routed conversation route; an explicit different
 *   summarization route keeps its own capability and stays untouched;
 * - mirrored controls are copied only when the summarizer left them unset and
 *   `header.adapterDefaults` does not mark them adapter-materialized (a normal
 *   turn lets the adapter fill those too, so both already agree);
 * - `maxTokens` alignment is opt-in (`alignMaxTokens`, default false). When
 *   enabled, `maxTokens` is overwritten with the routed positive safe integer
 *   value whenever present. It stays off by default because the summarizer
 *   forces its own compaction budget and a smaller routed cap can truncate the
 *   summary once hidden reasoning tokens count against it; provider prefix
 *   caches normally key on content rather than the output cap.
 *
 * The options object is mutated in place because Cordis's waterfall `next`
 * ignores arguments and continues with the original object. Nothing except
 * these scalar controls is touched; messages, tools, toolHistory, sessionId,
 * provider, model and purpose stay byte-identical.
 *
 * @param options - the summarizer envelope, mutated in place.
 * @param header - `session.requestHeader()` from the latest routed request.
 * @param config - raw or normalized plugin config.
 * @returns human-readable `key=value` notes for each change actually applied.
 */
export function alignCompactionOptions(options, header, config) {
  if (!isObject(options) || !isObject(header)) return []
  const routed = header.config
  if (!isObject(routed)) return []
  if (typeof routed.provider !== 'string' || routed.provider.length === 0) return []
  if (typeof routed.model !== 'string' || routed.model.length === 0) return []
  if (options.provider !== routed.provider || options.model !== routed.model) return []

  const resolved = resolveConfig(config)
  const adapterDefaults = isObject(header.adapterDefaults) ? header.adapterDefaults : {}
  const applied = []

  for (const key of resolved.mirror) {
    if (options[key] !== undefined) continue
    const value = routed[key]
    if (value === undefined || value === null) continue
    if (key === 'reasoningEffort' && (typeof value !== 'string' || value.length === 0)) continue
    if (key === 'temperature' && (typeof value !== 'number' || !Number.isFinite(value))) continue
    if (adapterDefaults[key] === true) continue
    options[key] = value
    applied.push(`${key}=${String(value)}`)
  }

  if (resolved.alignMaxTokens) {
    const routedMaxTokens = routed.maxTokens
    if (Number.isSafeInteger(routedMaxTokens) && routedMaxTokens > 0 && options.maxTokens !== routedMaxTokens) {
      const previous = options.maxTokens
      applied.push(previous === undefined
        ? `maxTokens=${routedMaxTokens}`
        : `maxTokens=${routedMaxTokens} (was ${String(previous)})`)
      options.maxTokens = routedMaxTokens
    }
  }

  return applied
}
