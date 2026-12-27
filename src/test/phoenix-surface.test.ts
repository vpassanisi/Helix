import { test } from 'node:test'
import assert from 'node:assert/strict'
import { surfaceOf } from '../shared/phoenix-surface.js'
import { spanRecord, type ConversationMessage, type PhoenixSpanRecord } from '../shared/phoenix-reconstruct.js'

/** A chat span as Phoenix stores one, with the fields the surface walk reads. */
function span(spanId: string, extra: {
  input?: string[]
  inputTruncated?: boolean
  output?: string[]
  checkpoint?: boolean
  reason?: string
  entries?: Record<string, { role: string; text: string; toolCallId?: string }>
}): PhoenixSpanRecord {
  return spanRecord('trace1', {
    spanId,
    name: `chat ${spanId}`,
    spanKind: 'llm',
    startTime: `2026-01-01T00:00:${String(spanId.length)}Z`,
    attributes: JSON.stringify({
      dsh: {
        turn: 1,
        step: 0,
        refs: {
          algorithm: 'sha256-12',
          input: { ...(extra.input === undefined ? {} : { list: extra.input }), ...(extra.inputTruncated === true ? { truncated: true } : {}) },
          output: { list: extra.output ?? [] },
        },
        resync: { checkpoint: extra.checkpoint === true, reason: extra.reason ?? '' },
        ...(extra.entries === undefined ? {} : { messages: { entries: JSON.stringify(extra.entries) } }),
      },
    }),
  })
}

/** A pool that answers every ref named, with the call ids a trim pairing needs. */
function poolOf(spans: readonly PhoenixSpanRecord[]): Map<string, ConversationMessage> {
  const pool = new Map<string, ConversationMessage>()
  for (const span of spans) {
    for (const entry of span.entries) pool.set(entry.ref, entry.message)
    for (const ref of [...span.inputRefs, ...span.outputRefs]) {
      if (pool.has(ref)) continue
      pool.set(ref, { ref, role: 'user', content: [{ type: 'text', text: ref }], truncated: false })
    }
  }
  return pool
}

function withCall(ref: string, call: string): ConversationMessage {
  return { ref, role: 'tool', content: [{ type: 'text', text: ref }], truncated: false, toolCallId: call }
}

test('a session opens by adopting the checkpoint list and grows by the deltas after it', () => {
  const spans = [
    span('open', { checkpoint: true, reason: 'session_start', input: ['m1'], output: ['m2'] }),
    span('d1', { input: ['m3'], output: ['m4'] }),
    span('d2', { input: ['m5'] }),
  ]

  const surface = surfaceOf(spans, poolOf(spans))

  assert.deepEqual(surface.refs, ['m1', 'm2', 'm3', 'm4', 'm5'], 'the output of one call is the head of the next input')
  assert.equal(surface.compactions, 0)
  assert.equal(surface.trims, 0)
})

test('a checkpoint whose list is shorter with an unexplained drop is a compaction', () => {
  const spans = [
    span('open', { checkpoint: true, reason: 'session_start', input: ['m1', 'm2', 'm3'], output: [] }),
    // The summary stands in for m1..m3, so the drops have nothing answering them.
    span('cp', { checkpoint: true, reason: 'prefix_broken,compaction', input: ['summary', 'm3'], output: [] }),
  ]

  const surface = surfaceOf(spans, poolOf(spans))

  assert.equal(surface.compactions, 1)
  assert.deepEqual(surface.points.at(-1)?.dropped, ['m1', 'm2'])
  assert.deepEqual(surface.points.at(-1)?.added, ['summary'])
  assert.deepEqual(surface.refs, ['summary', 'm3'])
})

test('a compaction that comes back the same length is still a compaction', () => {
  const spans = [
    span('open', { checkpoint: true, reason: 'session_start', input: ['m1', 'm2'], output: [] }),
    // Two summaries in place of two messages: the length is a tie, the drops are not paired.
    span('cp', { checkpoint: true, reason: 'prefix_broken,compaction', input: ['s1', 's2'], output: [] }),
  ]

  const surface = surfaceOf(spans, poolOf(spans))

  assert.equal(surface.compactions, 1)
  assert.equal(surface.trims, 0)
})

test('a rewrite of the same tool call is a trim, and its drops are all paired', () => {
  const spans = [
    span('open', { checkpoint: true, reason: 'session_start', input: ['m1'], output: ['full'] }),
    span('cp', {
      checkpoint: true,
      reason: 'prefix_broken',
      input: ['m1', 'trimmed'],
      output: [],
      entries: { full: { role: 'tool', text: 'the long body', toolCallId: 'call-1' }, trimmed: { role: 'tool', text: 'the short body', toolCallId: 'call-1' } },
    }),
  ]
  const pool = poolOf(spans)
  pool.set('full', withCall('full', 'call-1'))
  pool.set('trimmed', withCall('trimmed', 'call-1'))

  const surface = surfaceOf(spans, pool)

  assert.equal(surface.trims, 1)
  assert.equal(surface.compactions, 0)
  assert.deepEqual(surface.points.at(-1)?.rewritten, [{ before: 'full', after: 'trimmed' }])
})

test('a head-trimmed checkpoint keeps the oldest refs from the accumulation', () => {
  const spans = [
    span('open', { checkpoint: true, reason: 'session_start', input: ['m1', 'm2', 'm3'], output: [] }),
    span('d1', { input: ['m4'] }),
    // The exporter dropped the oldest refs to fit its content cap and said so.
    span('cp', { checkpoint: true, reason: 'watchdog', input: ['m3', 'm4', 'm5'], inputTruncated: true, output: [] }),
  ]

  const surface = surfaceOf(spans, poolOf(spans))

  assert.equal(surface.headTrimmed, 1)
  assert.deepEqual(surface.refs, ['m1', 'm2', 'm3', 'm4', 'm5'], 'the join puts the accumulation head in front of the list')
  assert.equal(surface.compactions, 0, 'a head trim is not a compaction')
})

test('refs the surface names with no published body are listed as missing', () => {
  const spans = [span('open', { checkpoint: true, reason: 'session_start', input: ['m1', 'gone'], output: [] })]
  const pool = new Map<string, ConversationMessage>([['m1', { ref: 'm1', role: 'user', content: [], truncated: false }]])

  const surface = surfaceOf(spans, pool)

  assert.deepEqual(surface.missing, ['gone'])
})

test('a span that names no refs at all leaves the surface as it was', () => {
  const spans = [
    span('open', { checkpoint: true, reason: 'session_start', input: ['m1'], output: [] }),
    span('empty', {}),
  ]

  assert.deepEqual(surfaceOf(spans, poolOf(spans)).refs, ['m1'])
})

test('a swap that reaches a message that is not a tool result is a compaction', () => {
  const spans = [
    span('open', { checkpoint: true, reason: 'session_start', input: ['m1', 'full'], output: [] }),
    span('cp', {
      checkpoint: true,
      reason: 'prefix_broken',
      input: ['m1', 'new'],
      output: [],
      entries: { full: { role: 'tool', text: 'the long body', toolCallId: 'call-1' }, new: { role: 'user', text: 'a summary' } },
    }),
  ]

  const surface = surfaceOf(spans, poolOf(spans))

  assert.equal(surface.trims, 0, 'DSH shortens tool results, so a change that reaches a user turn is not a shortening')
  assert.equal(surface.compactions, 1)
})
