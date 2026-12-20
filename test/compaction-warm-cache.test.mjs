import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply, inject, name } from '../index.js'
import {
  DEFAULT_CONFIG,
  DEFAULT_MIRROR,
  MIRRORABLE_KEYS,
  alignCompactionOptions,
  isCompactionRequest,
  readRoutedHeader,
  resolveConfig,
} from '../lib/align.js'

const SESSION_ID = '7234dee2-8a6b-4e58-9af1-561c7b9ec796'
const NEXT_RESULT = Symbol('downstream-stream')

function routedHeader(config = {}, adapterDefaults) {
  return {
    config: {
      provider: 'cpa',
      model: 'gpt-6.3-astra',
      ...config,
    },
    ...(adapterDefaults === undefined ? {} : { adapterDefaults }),
  }
}

/**
 * Build a DSH 0.3 compaction-basic summarizer envelope: provider/model,
 * replayed messages/tools/toolHistory, its own output cap, sessionId, purpose
 * and signal. reasoningEffort/temperature are absent, as shipped.
 */
function compactionOptions(overrides = {}) {
  return {
    provider: 'cpa',
    model: 'gpt-6.3-astra',
    messages: [
      { role: 'developer', content: 'You are a coding agent powered by the gpt-6.3-astra model.' },
      { role: 'user', content: [{ type: 'input_text', text: 'previous prompt' }] },
    ],
    tools: [{ name: 'bash', description: 'run a command' }],
    toolHistory: { tools: [] },
    maxTokens: 65536,
    sessionId: SESSION_ID,
    purpose: 'compaction',
    ...overrides,
  }
}

function fakeContext({ sessions, logger } = {}) {
  const registrations = []
  const ctx = {
    ...(sessions === undefined ? {} : { sessions }),
    ...(logger === undefined ? {} : { logger }),
    on(event, handler, options) {
      registrations.push({ event, handler, options })
      return () => {}
    },
  }
  return { ctx, registrations }
}

function mount(config, options = {}) {
  const { ctx, registrations } = fakeContext(options)
  apply(ctx, config)
  const entry = registrations.find((item) => item.event === 'llm/stream')
  return {
    ctx,
    registrations,
    entry,
    fire(request) {
      let nextCalls = 0
      let observedAtNext
      const result = entry.handler(request, () => {
        nextCalls += 1
        observedAtNext = request
        return NEXT_RESULT
      })
      return { result, nextCalls, observedAtNext }
    },
  }
}

function sessionWithHeader(header = routedHeader({ reasoningEffort: 'xhigh', maxTokens: 32768 })) {
  return { requestHeader: () => header }
}

test('exports the Host-only plugin contract', () => {
  assert.equal(name, 'compaction-warm-cache')
  assert.deepEqual(inject, ['sessions'])
  assert.equal(typeof apply, 'function')
})

test('isCompactionRequest only matches the explicit purpose tag', () => {
  assert.equal(isCompactionRequest(compactionOptions()), true)
  assert.equal(isCompactionRequest({ purpose: 'session-title' }), false)
  assert.equal(isCompactionRequest({ role: 'user', content: 'compaction' }), false)
  assert.equal(isCompactionRequest({}), false)
  assert.equal(isCompactionRequest(null), false)
  assert.equal(isCompactionRequest(undefined), false)
})

test('resolveConfig keeps defaults and filters unsafe mirror keys', () => {
  assert.deepEqual(resolveConfig(), {
    enabled: true,
    log: true,
    mirror: [...DEFAULT_MIRROR],
    alignMaxTokens: false,
  })
  assert.deepEqual(resolveConfig(null), {
    enabled: true,
    log: true,
    mirror: [...DEFAULT_MIRROR],
    alignMaxTokens: false,
  })
  assert.deepEqual(resolveConfig({
    enabled: false,
    log: false,
    mirror: [' reasoningEffort ', 'provider', 'model', 'messages', 'tools', 'maxTokens', 'temperature', 'reasoningEffort', 7],
    alignMaxTokens: false,
  }), {
    enabled: false,
    log: false,
    mirror: ['reasoningEffort', 'temperature'],
    alignMaxTokens: false,
  })
  assert.deepEqual(resolveConfig({ mirror: [] }).mirror, [])
  assert.deepEqual(MIRRORABLE_KEYS, ['reasoningEffort', 'temperature'])
  assert.deepEqual(DEFAULT_CONFIG.mirror, DEFAULT_MIRROR)
  assert.equal(DEFAULT_CONFIG.alignMaxTokens, false)
  assert.equal(resolveConfig({ alignMaxTokens: true }).alignMaxTokens, true)
})

test('readRoutedHeader reads a live session header and tolerates failures', () => {
  const header = routedHeader({ reasoningEffort: 'xhigh' })
  const sessions = { get: (id) => (id === SESSION_ID ? { requestHeader: () => header } : undefined) }
  assert.equal(readRoutedHeader({ sessions }, SESSION_ID), header)
  assert.equal(readRoutedHeader({ get: (key) => (key === 'sessions' ? sessions : undefined) }, SESSION_ID), header)
  assert.equal(readRoutedHeader({ sessions }, 'missing'), undefined)
  assert.equal(readRoutedHeader({ sessions }, ''), undefined)
  assert.equal(readRoutedHeader({ sessions }, undefined), undefined)
  assert.equal(readRoutedHeader({ sessions: { get: () => ({ requestHeader: () => null }) } }, SESSION_ID), undefined)
  assert.equal(readRoutedHeader({ sessions: { get: () => ({ requestHeader: () => 'bad' }) } }, SESSION_ID), undefined)
  assert.equal(readRoutedHeader({ sessions: { get: () => { throw new Error('gone') } } }, SESSION_ID), undefined)
  assert.equal(readRoutedHeader({ sessions: { get: () => ({ requestHeader: () => { throw new Error('closed') } }) } }, SESSION_ID), undefined)
  assert.equal(readRoutedHeader({ sessions: { get: 1 } }, SESSION_ID), undefined)
  assert.equal(readRoutedHeader({}, SESSION_ID), undefined)
  assert.equal(readRoutedHeader(null, SESSION_ID), undefined)
  const throwing = {}
  Object.defineProperty(throwing, 'sessions', { get() { throw new Error('no service') } })
  assert.equal(readRoutedHeader(throwing, SESSION_ID), undefined)
})

test('alignCompactionOptions mirrors unset controls by default without changing the summarizer cap', () => {
  const options = compactionOptions()
  const messages = options.messages
  const tools = options.tools
  const toolHistory = options.toolHistory
  const header = routedHeader({ reasoningEffort: 'xhigh', maxTokens: 32768 })
  const applied = alignCompactionOptions(options, header, {})
  assert.deepEqual(applied, ['reasoningEffort=xhigh'])
  assert.equal(options.reasoningEffort, 'xhigh')
  assert.equal(options.maxTokens, 65536)
  // Only scalar controls changed; the replayed prefix inputs stay untouched.
  assert.equal(options.messages, messages)
  assert.equal(options.tools, tools)
  assert.equal(options.toolHistory, toolHistory)
  assert.equal(options.provider, 'cpa')
  assert.equal(options.model, 'gpt-6.3-astra')
  assert.equal(options.sessionId, SESSION_ID)
  assert.equal(options.purpose, 'compaction')
})

test('alignCompactionOptions aligns maxTokens when explicitly enabled', () => {
  const options = compactionOptions()
  const messages = options.messages
  const tools = options.tools
  const toolHistory = options.toolHistory
  const header = routedHeader({ reasoningEffort: 'xhigh', maxTokens: 32768 })
  const applied = alignCompactionOptions(options, header, { alignMaxTokens: true })
  assert.deepEqual(applied, ['reasoningEffort=xhigh', 'maxTokens=32768 (was 65536)'])
  assert.equal(options.reasoningEffort, 'xhigh')
  assert.equal(options.maxTokens, 32768)
  // Only scalar controls changed; the replayed prefix inputs stay untouched.
  assert.equal(options.messages, messages)
  assert.equal(options.tools, tools)
  assert.equal(options.toolHistory, toolHistory)
  assert.equal(options.provider, 'cpa')
  assert.equal(options.model, 'gpt-6.3-astra')
  assert.equal(options.sessionId, SESSION_ID)
  assert.equal(options.purpose, 'compaction')
})

test('mirrors temperature only when the routed header carries a finite number', () => {
  const options = compactionOptions()
  const applied = alignCompactionOptions(options, routedHeader({ temperature: 0.7 }), {})
  assert.deepEqual(applied, ['temperature=0.7'])
  assert.equal(options.temperature, 0.7)
  assert.equal(options.reasoningEffort, undefined)

  for (const bad of [null, undefined, 'high', Number.NaN, Number.POSITIVE_INFINITY]) {
    const untouched = compactionOptions()
    assert.deepEqual(alignCompactionOptions(untouched, routedHeader({ temperature: bad }), {}), [])
    assert.equal('temperature' in untouched, false)
  }
})

test('does not overwrite controls the summarizer already set', () => {
  const options = compactionOptions({
    reasoningEffort: 'low',
    temperature: 0.2,
    maxTokens: 65536,
  })
  const applied = alignCompactionOptions(options, routedHeader({
    reasoningEffort: 'xhigh',
    temperature: 0.7,
    maxTokens: 32768,
  }), { alignMaxTokens: true })
  assert.deepEqual(applied, ['maxTokens=32768 (was 65536)'])
  assert.equal(options.reasoningEffort, 'low')
  assert.equal(options.temperature, 0.2)
  assert.equal(options.maxTokens, 32768)
})

test('skips controls marked adapter-materialized by the header', () => {
  const options = compactionOptions()
  const header = routedHeader(
    { reasoningEffort: 'medium', maxTokens: 128000 },
    { reasoningEffort: true, maxTokens: true },
  )
  const applied = alignCompactionOptions(options, header, { alignMaxTokens: true })
  // Adapter defaults re-materialize the same reasoning effort on every call;
  // maxTokens still aligns when explicitly opted in.
  assert.equal(options.reasoningEffort, undefined)
  assert.equal(options.maxTokens, 128000)
  assert.deepEqual(applied, ['maxTokens=128000 (was 65536)'])
})

test('skips when the summarization route differs from the routed header route', () => {
  const options = compactionOptions({ provider: 'other', model: 'gpt-6.3-astra' })
  const before = { ...options }
  assert.deepEqual(alignCompactionOptions(options, routedHeader({
    reasoningEffort: 'xhigh',
    maxTokens: 32768,
  }), { alignMaxTokens: true }), [])
  assert.deepEqual(options, before)

  const modelMismatch = compactionOptions({ model: 'other-model' })
  const beforeModel = { ...modelMismatch }
  assert.deepEqual(alignCompactionOptions(modelMismatch, routedHeader({
    reasoningEffort: 'xhigh',
    maxTokens: 32768,
  }), { alignMaxTokens: true }), [])
  assert.deepEqual(modelMismatch, beforeModel)
})

test('alignMaxTokens can be disabled and accepts only positive safe integers', () => {
  const disabled = compactionOptions()
  assert.deepEqual(alignCompactionOptions(disabled, routedHeader({
    reasoningEffort: 'xhigh',
    maxTokens: 32768,
  }), { alignMaxTokens: false }), ['reasoningEffort=xhigh'])
  assert.equal(disabled.maxTokens, 65536)

  for (const bad of [0, -1, 1.5, '128000', null, undefined, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
    const options = compactionOptions()
    assert.deepEqual(alignCompactionOptions(options, routedHeader({ maxTokens: bad }), { alignMaxTokens: true }), [])
    assert.equal(options.maxTokens, 65536)
  }

  const alreadyAligned = compactionOptions({ maxTokens: 32768 })
  assert.deepEqual(alignCompactionOptions(alreadyAligned, routedHeader({ maxTokens: 32768 }), { alignMaxTokens: true }), [])
  assert.equal(alreadyAligned.maxTokens, 32768)
})

test('mirror config controls which fields are copied and blocks unsafe keys', () => {
  const options = compactionOptions()
  const header = routedHeader({
    reasoningEffort: 'high',
    temperature: 0.4,
    maxTokens: 32768,
  })
  const applied = alignCompactionOptions(options, header, {
    mirror: ['provider', 'model', 'messages', 'tools', 'sessionId', 'purpose', 'reasoningEffort'],
    alignMaxTokens: true,
  })
  assert.deepEqual(applied, ['reasoningEffort=high', 'maxTokens=32768 (was 65536)'])
  assert.equal(options.reasoningEffort, 'high')
  assert.equal(options.temperature, undefined)
  assert.equal(options.provider, 'cpa')
  assert.equal(options.model, 'gpt-6.3-astra')
  assert.equal(options.sessionId, SESSION_ID)
  assert.equal(options.purpose, 'compaction')

  const none = compactionOptions()
  assert.deepEqual(alignCompactionOptions(none, header, { mirror: [], alignMaxTokens: false }), [])
  assert.equal(none.reasoningEffort, undefined)
  assert.equal(none.temperature, undefined)
  assert.equal(none.maxTokens, 65536)
})

test('apply mounts one global llm/stream listener and mutates before calling next once', () => {
  const header = routedHeader({ reasoningEffort: 'xhigh', maxTokens: 32768 })
  const logs = []
  const mounted = mount(undefined, {
    sessions: { get: (id) => (id === SESSION_ID ? sessionWithHeader(header) : undefined) },
    logger: { info: (line) => logs.push(line) },
  })
  assert.equal(mounted.registrations.length, 1)
  assert.equal(mounted.entry.event, 'llm/stream')
  assert.deepEqual(mounted.entry.options, { global: true })

  const options = compactionOptions()
  const { result, nextCalls, observedAtNext } = mounted.fire(options)
  assert.equal(result, NEXT_RESULT)
  assert.equal(nextCalls, 1)
  assert.equal(observedAtNext, options)
  assert.equal(observedAtNext.reasoningEffort, 'xhigh')
  assert.equal(observedAtNext.maxTokens, 65536)
  assert.equal(logs.length, 1)
  assert.match(logs[0], /reasoningEffort=xhigh/)
  assert.doesNotMatch(logs[0], /maxTokens=/)
  assert.match(logs[0], new RegExp(SESSION_ID))
})

test('apply leaves normal and frozen requests untouched', () => {
  const header = routedHeader({ reasoningEffort: 'xhigh', maxTokens: 32768 })
  const mounted = mount(undefined, {
    sessions: { get: () => sessionWithHeader(header) },
  })

  const normal = {
    provider: 'cpa',
    model: 'gpt-6.3-astra',
    messages: [],
    maxTokens: 32768,
    sessionId: SESSION_ID,
  }
  const frozenNormal = Object.freeze({ ...normal, reasoningEffort: 'xhigh' })
  const first = mounted.fire(normal)
  const second = mounted.fire(frozenNormal)
  assert.equal(first.nextCalls, 1)
  assert.equal(second.nextCalls, 1)
  assert.equal('reasoningEffort' in normal, false)
  assert.equal(normal.maxTokens, 32768)
  assert.equal(frozenNormal.reasoningEffort, 'xhigh')
  assert.equal(frozenNormal.maxTokens, 32768)

  // A frozen compaction envelope cannot be rewritten in place; fail open.
  const frozenCompaction = Object.freeze(compactionOptions())
  const third = mounted.fire(frozenCompaction)
  assert.equal(third.nextCalls, 1)
  assert.equal(frozenCompaction.reasoningEffort, undefined)
  assert.equal(frozenCompaction.maxTokens, 65536)
})

test('apply fails open on missing header, session errors and logger errors', () => {
  const sessions = {
    get() {
      return { requestHeader: () => routedHeader({ reasoningEffort: 'xhigh', maxTokens: 32768 }) }
    },
  }
  const brokenLogger = { info() { throw new Error('logger down') } }
  const mounted = mount({}, { sessions, logger: brokenLogger })
  const options = compactionOptions()
  const { result, nextCalls } = mounted.fire(options)
  assert.equal(result, NEXT_RESULT)
  assert.equal(nextCalls, 1)
  // Alignment still happened before the logger threw.
  assert.equal(options.reasoningEffort, 'xhigh')
  assert.equal(options.maxTokens, 65536)

  const missingSession = mount({}, { sessions: { get: () => undefined } })
  const untouched = compactionOptions()
  const miss = missingSession.fire(untouched)
  assert.equal(miss.nextCalls, 1)
  assert.equal(untouched.reasoningEffort, undefined)
  assert.equal(untouched.maxTokens, 65536)

  const throwingService = mount({}, {
    sessions: { get() { throw new Error('store unavailable') } },
  })
  const untouched2 = compactionOptions()
  assert.equal(throwingService.fire(untouched2).nextCalls, 1)
  assert.equal(untouched2.reasoningEffort, undefined)
})

test('apply honours enabled, log and config overrides', () => {
  const header = routedHeader({ reasoningEffort: 'xhigh', temperature: 0.5, maxTokens: 32768 })
  const disabled = mount({ enabled: false }, { sessions: { get: () => sessionWithHeader(header) } })
  assert.equal(disabled.registrations.length, 0)

  const logs = []
  const silent = mount({ log: false }, {
    sessions: { get: () => sessionWithHeader(header) },
    logger: { info: (line) => logs.push(line) },
  })
  const silentOptions = compactionOptions()
  silent.fire(silentOptions)
  assert.equal(logs.length, 0)
  assert.equal(silentOptions.reasoningEffort, 'xhigh')
  assert.equal(silentOptions.temperature, 0.5)
  assert.equal(silentOptions.maxTokens, 65536)

  const effortOnly = mount({ mirror: ['reasoningEffort'], alignMaxTokens: false }, {
    sessions: { get: () => sessionWithHeader(header) },
  })
  const restricted = compactionOptions()
  effortOnly.fire(restricted)
  assert.equal(restricted.reasoningEffort, 'xhigh')
  assert.equal(restricted.temperature, undefined)
  assert.equal(restricted.maxTokens, 65536)

  const capped = mount({ alignMaxTokens: true }, {
    sessions: { get: () => sessionWithHeader(header) },
  })
  const cappedOptions = compactionOptions()
  capped.fire(cappedOptions)
  assert.equal(cappedOptions.reasoningEffort, 'xhigh')
  assert.equal(cappedOptions.temperature, 0.5)
  assert.equal(cappedOptions.maxTokens, 32768)
})

test('apply falls back to ctx.get("sessions") when ctx.sessions is absent', () => {
  const header = routedHeader({ reasoningEffort: 'max', maxTokens: 32768 })
  const sessions = { get: () => sessionWithHeader(header) }
  const { ctx, registrations } = fakeContext()
  ctx.get = (key) => (key === 'sessions' ? sessions : undefined)
  apply(ctx, {})
  const entry = registrations[0]
  const options = compactionOptions()
  entry.handler(options, () => NEXT_RESULT)
  assert.equal(options.reasoningEffort, 'max')
  assert.equal(options.maxTokens, 65536)
})
