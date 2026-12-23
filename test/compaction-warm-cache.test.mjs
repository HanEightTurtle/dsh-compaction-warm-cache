import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply, inject, name } from '../index.js'

const SESSION_ID = '7234dee2-8a6b-4e58-9af1-561c7b9ec796'
const NEXT_RESULT = Symbol('downstream-stream')

function routedHeader(config = {}, adapterDefaults) {
  return {
    config: { provider: 'cpa', model: 'gpt-6.3-astra', ...config },
    ...(adapterDefaults === undefined ? {} : { adapterDefaults }),
  }
}

/** Build a DSH 0.3 compaction-basic summarizer envelope. */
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

function mount(sessions) {
  const registrations = []
  const ctx = {
    sessions,
    on(event, handler, options) {
      registrations.push({ event, handler, options })
      return () => {}
    },
  }
  apply(ctx)
  assert.equal(registrations.length, 1)
  const { event, handler, options } = registrations[0]
  assert.equal(event, 'llm/stream')
  assert.deepEqual(options, { global: true })

  return function fire(request, observeNext) {
    let nextCalls = 0
    const result = handler(request, () => {
      nextCalls += 1
      observeNext?.(request)
      return NEXT_RESULT
    })
    return { result, nextCalls }
  }
}

function sessionWithHeader(header) {
  return { requestHeader: () => header }
}

test('exports the Host-only plugin contract', () => {
  assert.equal(name, 'compaction-warm-cache')
  assert.deepEqual(inject, ['sessions'])
  assert.equal(typeof apply, 'function')
})

test('same-route compaction inherits unset effort and temperature before next()', () => {
  const lookups = []
  const header = routedHeader({ reasoningEffort: 'xhigh', temperature: 0, maxTokens: 32768 })
  const fire = mount({
    get(id) {
      lookups.push(id)
      return id === SESSION_ID ? sessionWithHeader(header) : undefined
    },
  })
  const request = compactionOptions()
  const { messages, tools, toolHistory } = request
  const observed = []
  const { result, nextCalls } = fire(request, (seen) => observed.push(seen))

  assert.equal(result, NEXT_RESULT)
  assert.equal(nextCalls, 1)
  assert.deepEqual(lookups, [SESSION_ID])
  assert.equal(observed.length, 1)
  const seen = observed[0]
  assert.equal(seen.reasoningEffort, 'xhigh')
  assert.equal(seen.temperature, 0)
  assert.equal(seen.provider, 'cpa')
  assert.equal(seen.model, 'gpt-6.3-astra')
  assert.equal(seen.maxTokens, 65536)
  assert.equal(seen.sessionId, SESSION_ID)
  assert.equal(seen.purpose, 'compaction')
  assert.equal(seen.messages, messages)
  assert.equal(seen.tools, tools)
  assert.equal(seen.toolHistory, toolHistory)
})

test('non-compaction requests do not read sessions and stay untouched', () => {
  let getCalls = 0
  const fire = mount({
    get() {
      getCalls += 1
      return sessionWithHeader(routedHeader({ reasoningEffort: 'xhigh', temperature: 0.5 }))
    },
  })
  for (const purpose of [undefined, 'session-title']) {
    const request = {
      provider: 'cpa',
      model: 'gpt-6.3-astra',
      messages: [],
      maxTokens: 32768,
      sessionId: SESSION_ID,
      ...(purpose === undefined ? {} : { purpose }),
    }
    const before = { ...request }
    const { result, nextCalls } = fire(request)
    assert.equal(result, NEXT_RESULT)
    assert.equal(nextCalls, 1)
    assert.deepEqual(request, before)
  }
  assert.equal(getCalls, 0)
})

test('route mismatch skips inheritance', () => {
  const header = routedHeader({ reasoningEffort: 'xhigh', temperature: 0.4 })
  const fire = mount({ get: () => sessionWithHeader(header) })
  for (const overrides of [{ provider: 'other' }, { model: 'other-model' }]) {
    const request = compactionOptions(overrides)
    const before = { ...request }
    const { result, nextCalls } = fire(request)
    assert.equal(result, NEXT_RESULT)
    assert.equal(nextCalls, 1)
    assert.deepEqual(request, before)
  }
})

test('falls back to the latest historical header for the summary route', () => {
  const answered = routedHeader({ reasoningEffort: 'xhigh', temperature: 0.3 })
  const failedSwitch = {
    config: { provider: 'other', model: 'other-model', reasoningEffort: 'low', temperature: 0.9 },
  }
  const latest = failedSwitch
  const events = [
    { type: 'request/header', data: { header: answered } },
    { type: 'request/header', data: { header: failedSwitch } },
  ]
  const session = {
    requestHeader: () => latest,
    seq: events.length,
    eventAt: (seq) => events[seq],
  }
  const request = compactionOptions()
  const { result, nextCalls } = mount({ get: () => session })(request)
  assert.equal(result, NEXT_RESULT)
  assert.equal(nextCalls, 1)
  assert.equal(request.reasoningEffort, 'xhigh')
  assert.equal(request.temperature, 0.3)
})

test('keeps pre-set fields and adapter-materialized reasoning default', () => {
  const preset = compactionOptions({ reasoningEffort: 'low', temperature: 0.2 })
  mount({ get: () => sessionWithHeader(routedHeader({ reasoningEffort: 'xhigh', temperature: 0.7 })) })(preset)
  assert.equal(preset.reasoningEffort, 'low')
  assert.equal(preset.temperature, 0.2)

  const effortDefaulted = compactionOptions()
  mount({
    get: () => sessionWithHeader(routedHeader(
      { reasoningEffort: 'medium', temperature: 0.4 },
      { reasoningEffort: true },
    )),
  })(effortDefaulted)
  assert.equal(effortDefaulted.reasoningEffort, undefined)
  assert.equal(effortDefaulted.temperature, 0.4)
})

test('frozen, missing and failing sessions fail open with next() once', () => {
  const header = routedHeader({ reasoningEffort: 'xhigh', temperature: 0.5 })
  const cases = [
    { sessions: { get: () => sessionWithHeader(header) }, options: Object.freeze(compactionOptions()) },
    { sessions: { get: () => undefined }, options: compactionOptions() },
    { sessions: { get: () => ({ requestHeader: () => undefined }) }, options: compactionOptions() },
    { sessions: { get: () => ({ requestHeader: () => null }) }, options: compactionOptions() },
    { sessions: { get: () => ({ requestHeader: () => { throw new Error('closed') } }) }, options: compactionOptions() },
    { sessions: { get: () => { throw new Error('store unavailable') } }, options: compactionOptions() },
    { sessions: undefined, options: compactionOptions() },
  ]
  for (const { sessions, options } of cases) {
    const { result, nextCalls } = mount(sessions)(options)
    assert.equal(result, NEXT_RESULT)
    assert.equal(nextCalls, 1)
    assert.equal(options.reasoningEffort, undefined)
    assert.equal(options.temperature, undefined)
    assert.equal(options.maxTokens, 65536)
  }
})
