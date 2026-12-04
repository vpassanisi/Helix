import { test } from 'node:test'
import assert from 'node:assert/strict'
import { conversationRows, firstPromptOf, sessionRowsOf, sessionsPageQuery } from '../shared/phoenix-conversations.js'
import { spanRecord } from '../shared/phoenix-reconstruct.js'

/** A Phoenix span node, as GraphQL returns it: attributes is a JSON string. */
function span(turn: number, entries: Record<string, unknown>, startTime: string): ReturnType<typeof spanRecord> {
  return spanRecord('trace1', {
    spanId: `sp${String(turn)}`,
    name: 'chat m',
    spanKind: 'llm',
    startTime,
    attributes: JSON.stringify({ dsh: { turn, step: 1, messages: { entries: JSON.stringify(entries) } } }),
  })
}

test('the page query sorts by end time and pages with a range end', () => {
  const first = sessionsPageQuery('default', 20)
  assert.match(first, /sessions\(first: 20, sort: \{ col: endTime, dir: desc \}\)/)
  assert.match(first, /traces\(first: 1\)/)
  assert.doesNotMatch(first, /timeRange/)

  const older = sessionsPageQuery('default', 20, '2026-01-01T00:00:00+00:00')
  assert.match(older, /timeRange: \{ end: "2026-01-01T00:00:00\+00:00" \}/)
})

test('a listed session becomes a row with its oldest trace', () => {
  const rows = sessionRowsOf({
    data: {
      getProjectByName: {
      sessions: {
        edges: [
          { node: { sessionId: 'c1', startTime: '2026-01-01T00:00:00+00:00', endTime: '2026-01-01T01:00:00+00:00', numTraces: 3, traces: { edges: [{ node: { traceId: 't1' } }] } } },
          { node: { sessionId: '', numTraces: 1 } },
        ],
      },
    },
    },
  })
  assert.deepEqual(rows, [{ conversationId: 'c1', firstSeen: '2026-01-01T00:00:00+00:00', lastSeen: '2026-01-01T01:00:00+00:00', traceCount: 3, firstTraceId: 't1' }])
})

test('the first prompt is the earliest user text, without what the harness injected', () => {
  const later = span(2, { m3: { role: 'user', content: [{ type: 'text', text: 'second ask' }] } }, '2026-01-02T00:00:00Z')
  const earlier = span(1, {
    m1: { role: 'assistant', content: [{ type: 'text', text: 'not a prompt' }] },
    m2: { role: 'user', content: [{ type: 'text', text: '<system-reminder>injected</system-reminder>the  first\nask' }] },
  }, '2026-01-01T00:00:00Z')

  assert.equal(firstPromptOf([later, earlier]), 'the first ask')
  assert.equal(firstPromptOf([span(1, { m1: { role: 'assistant', content: [{ type: 'text', text: 'no user message' }] } }, '2026-01-01T00:00:00Z')]), '')
})

test('a row title is the user name, else the first prompt, else a short id', () => {
  const sessions = [
    { conversationId: 'named-one', firstSeen: 'a', lastSeen: 'b', traceCount: 1, firstTraceId: 't1' },
    { conversationId: 'prompted-one', firstSeen: 'a', lastSeen: 'b', traceCount: 2, firstTraceId: 't2' },
    { conversationId: 'untitled-one', firstSeen: 'a', lastSeen: 'b', traceCount: 3, firstTraceId: '' },
  ]
  const rows = conversationRows(sessions, {
    project: 'default',
    titles: new Map([['named-one', 'My name']]),
    prompts: new Map([['prompted-one', 'First ask']]),
    models: new Map([['prompted-one', 'deepseek-flash']]),
    pins: new Map([['untitled-one', true]]),
  })

  assert.deepEqual(rows.map((row) => [row.title, row.titleSource]), [['My name', 'override'], ['First ask', 'trace'], ['Session untitled', 'id']])
  assert.equal(rows[1].model, 'deepseek-flash')
  assert.equal(rows[2].pinned, true)
  assert.equal(rows[0].project, 'default')
})
