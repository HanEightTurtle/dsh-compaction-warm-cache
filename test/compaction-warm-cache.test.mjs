import { test } from 'node:test'
import assert from 'node:assert/strict'
import { apply, inject, name } from '../index.js'

const SESSION_ID = '7234dee2-8a6b-4e58-9af1-561c7b9ec796'
const STREAM_CHUNK = { type: 'text', text: 'chunk' }
const NEXT_RESULT = {
  async *[Symbol.asyncIterator]() {
    yield STREAM_CHUNK
  },
}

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

function mount(sessions, extra = {}) {
  const registrations = []
  const ctx = {
    ...extra,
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
    return { result, get nextCalls() { return nextCalls } }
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
  const { result, nextCalls } = fire(request, (seen) => observed.push({ ...seen }))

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

test('custom effort passes through unchanged without overwriting a preset temperature', () => {
  const route = { provider: 'local', model: 'custom' }
  const header = routedHeader({ ...route, reasoningEffort: 'custom-effort', temperature: 0.7 })
  const request = compactionOptions({ ...route, temperature: 0 })
  mount({ get: () => sessionWithHeader(header) })(request)
  assert.equal(request.reasoningEffort, 'custom-effort')
  assert.equal(request.temperature, 0)
})

test('non-compaction and fully configured requests skip session lookups', () => {
  let getCalls = 0
  const fire = mount({ get() { getCalls += 1 } })
  for (const request of [
    compactionOptions({ purpose: undefined }),
    compactionOptions({ purpose: 'session-title' }),
    compactionOptions({ reasoningEffort: 'off', temperature: 0 }),
  ]) {
    const before = { ...request }
    const { result, nextCalls } = fire(request)
    assert.equal(result, NEXT_RESULT)
    assert.equal(nextCalls, 1)
    assert.deepEqual(request, before)
  }
  assert.equal(getCalls, 0)
})

test('route mismatch skips inheritance', async () => {
  const header = routedHeader({ reasoningEffort: 'xhigh', temperature: 0.4 })
  const session = {
    requestHeader: () => header,
    readEvents: () => Promise.resolve([{ type: 'request/header', data: { header } }]),
  }
  const fire = mount({ get: () => session })
  for (const overrides of [{ provider: 'other' }, { model: 'other-model' }]) {
    const request = compactionOptions(overrides)
    const before = { ...request }
    const fired = fire(request)
    assert.deepEqual(await Array.fromAsync(fired.result), [STREAM_CHUNK])
    assert.equal(fired.nextCalls, 1)
    assert.deepEqual(request, before)
  }
})

test('falls back to the latest historical header for the summary route', async () => {
  const answered = routedHeader({ reasoningEffort: 'xhigh', temperature: 0.3 })
  const failedSwitch = {
    config: { provider: 'other', model: 'other-model', reasoningEffort: 'low', temperature: 0.9 },
  }
  const events = [
    { type: 'request/header', data: { header: routedHeader({ reasoningEffort: 'low' }) } },
    { type: 'request/header', data: { header: answered } },
    { type: 'user/message', data: {} },
    { type: 'request/header', data: { header: failedSwitch } },
  ]
  const session = {
    requestHeader: () => failedSwitch,
    readEvents: () => Promise.resolve(events),
  }
  const request = compactionOptions()
  const fired = mount({ get: () => session })(request)
  assert.deepEqual(await Array.fromAsync(fired.result), [STREAM_CHUNK])
  assert.equal(fired.nextCalls, 1)
  assert.equal(request.reasoningEffort, 'xhigh')
  assert.equal(request.temperature, 0.3)
})

test('falls back to history when no latest header exists', async () => {
  const answered = routedHeader({ reasoningEffort: 'high', temperature: 0 })
  const session = {
    requestHeader: () => undefined,
    readEvents: () => Promise.resolve([{ type: 'request/header', data: { header: answered } }]),
  }
  const request = compactionOptions()
  const fired = mount({ get: () => session })(request)
  assert.deepEqual(await Array.fromAsync(fired.result), [STREAM_CHUNK])
  assert.equal(fired.nextCalls, 1)
  assert.equal(request.reasoningEffort, 'high')
  assert.equal(request.temperature, 0)
})

test('history without a matching route leaves the request untouched', async () => {
  const other = {
    config: { provider: 'other', model: 'other-model', reasoningEffort: 'low', temperature: 0.9 },
  }
  const events = [
    { type: 'user/message', data: {} },
    { type: 'request/header', data: { header: other } },
  ]
  const session = {
    requestHeader: () => undefined,
    readEvents: () => Promise.resolve(events),
  }
  const request = compactionOptions()
  const before = { ...request }
  const fired = mount({ get: () => session })(request)
  assert.deepEqual(await Array.fromAsync(fired.result), [STREAM_CHUNK])
  assert.equal(fired.nextCalls, 1)
  assert.deepEqual(request, before)
})

test('keeps pre-set fields and adapter-materialized reasoning default', () => {
  const preset = compactionOptions({ reasoningEffort: 'low' })
  mount({ get: () => sessionWithHeader(routedHeader({ reasoningEffort: 'xhigh', temperature: 0.7 })) })(preset)
  assert.equal(preset.reasoningEffort, 'low')
  assert.equal(preset.temperature, 0.7)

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

test('frozen, missing and failing sessions fail open with next() once', async () => {
  const header = routedHeader({ reasoningEffort: 'xhigh', temperature: 0.5 })
  const cases = [
    { sessions: { get: () => sessionWithHeader(header) }, options: Object.freeze(compactionOptions()) },
    { sessions: { get: () => undefined }, options: compactionOptions() },
    { sessions: { get: () => ({ requestHeader: () => undefined }) }, options: compactionOptions() },
    { sessions: { get: () => ({ requestHeader: () => null }) }, options: compactionOptions() },
    { sessions: { get: () => ({ requestHeader: () => undefined, readEvents: () => Promise.reject(new Error('read failed')) }) }, options: compactionOptions() },
    { sessions: { get: () => ({ requestHeader: () => { throw new Error('closed') } }) }, options: compactionOptions() },
    { sessions: { get: () => { throw new Error('store unavailable') } }, options: compactionOptions() },
    { sessions: undefined, options: compactionOptions() },
  ]
  for (const { sessions, options } of cases) {
    const fired = mount(sessions)(options)
    assert.deepEqual(await Array.fromAsync(fired.result), [STREAM_CHUNK])
    assert.equal(fired.nextCalls, 1)
    assert.equal(options.reasoningEffort, undefined)
    assert.equal(options.temperature, undefined)
    assert.equal(options.maxTokens, 65536)
  }
})

test('synchronous downstream failures propagate once without an alignment warning', () => {
  const failure = new Error('downstream failed')
  for (const session of [undefined, sessionWithHeader(routedHeader({ temperature: 0 }))]) {
    const warnings = []
    const fire = mount({ get: () => session }, { logger: { warn: (message) => warnings.push(message) } })
    let calls = 0
    assert.throws(() => fire(compactionOptions(), () => {
      calls += 1
      throw failure
    }), (error) => error === failure)
    assert.equal(calls, 1)
    assert.deepEqual(warnings, [])
  }
})

test('alignment failures warn once with only the stage and a safe error type', async () => {
  const warnings = []
  const logger = { warn: (message) => warnings.push(message) }
  const failure = new Error('private message')
  failure.name = 'private name'
  const cases = [
    { requestHeader() { throw failure } },
    { requestHeader: () => undefined, readEvents: () => Promise.reject('private detail') },
    sessionWithHeader(routedHeader({ reasoningEffort: 'high' })),
  ]
  for (const session of cases) {
    const request = Object.freeze(compactionOptions())
    const fired = mount({ get: () => session }, { logger })(request)
    assert.deepEqual(await Array.fromAsync(fired.result), [STREAM_CHUNK])
    assert.equal(fired.nextCalls, 1)
    assert.equal(request.reasoningEffort, undefined)
  }

  assert.deepEqual(warnings, [
    '[compaction-warm-cache] alignment skipped: session-read (Error)',
    '[compaction-warm-cache] alignment skipped: history-read (non-Error)',
    '[compaction-warm-cache] alignment skipped: header-write (TypeError)',
  ])
})
