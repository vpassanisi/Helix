import { test } from 'node:test'
import assert from 'node:assert/strict'
import { contextTokensOf, contextTokensQuery, conversationRows, firstPromptOf, sessionRowsOf, sessionsPageQuery } from '../shared/phoenix-conversations.js'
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

test('the context size read prices every conversation on the page in one request', () => {
  const query = contextTokensQuery('default', ['c1', 'c2'])

  assert.match(query, /query HelixContextTokens/)
  assert.match(query, /getProjectByName\(name: "default"\)/)
  assert.match(query, /helixContext0: spans\(first: 4, sort: \{ col: startTime, dir: desc \}/)
  assert.equal((query.match(/helixContext\d+: spans\(/g) ?? []).length, 2, 'one alias per conversation, one request for the page')
  assert.equal((query.match(/query HelixContextTokens/g) ?? []).length, 1)
})

test('a conversation is selected by the session id the harness publishes, and only by model calls', () => {
  const query = contextTokensQuery('default', ["c'1"])

  // The join is a trace filter: a span filter has no session field, and `Trace.spans`
  // has no sort and no backward page, so a project-wide connection is the only way
  // to ask for a conversation's newest model call.
  assert.ok(query.includes('attributes[\\"session.id\\"] == \\"c\'1\\"'), 'the id is quoted as GraphQL wants it')
  assert.ok(query.includes('filterCondition: "span_kind == \\"LLM\\""'), 'a tool span carries no prompt size')
})

test('the newest span that counted tokens is the row size', () => {
  const answer = {
    data: {
      getProjectByName: {
        // Sorted newest first, so an abandoned call leads and the sized one follows.
        helixContext0: { edges: [{ node: { tokenCountPrompt: 0 } }, { node: { tokenCountPrompt: 128908 } }, { node: { tokenCountPrompt: 100 } }] },
        helixContext1: { edges: [{ node: { tokenCountPrompt: 0 } }] },
        helixContext2: { edges: [] },
      },
    },
  }

  const tokens = contextTokensOf(answer, ['c1', 'c2', 'c3'])

  assert.deepEqual([...tokens.entries()], [['c1', 128908]], 'a conversation with nothing counted is left without a size')
})

test('an answer with no project, or a page it did not answer, yields no sizes', () => {
  assert.equal(contextTokensOf({}, ['c1']).size, 0)
  assert.equal(contextTokensOf({ data: { getProjectByName: {} } }, ['c1', 'c2']).size, 0)
})

test('a row carries its context size only where the read found one', () => {
  const sessions = [
    { conversationId: 'sized', firstSeen: 'a', lastSeen: 'b', traceCount: 1, firstTraceId: 't1' },
    { conversationId: 'unsized', firstSeen: 'a', lastSeen: 'b', traceCount: 1, firstTraceId: 't1' },
  ]

  const rows = conversationRows(sessions, { project: 'default', tokens: new Map([['sized', 4211]]) })

  assert.equal(rows[0].contextTokens, 4211)
  assert.ok(!('contextTokens' in rows[1]), 'no key at all, so a row draws no size rather than a zero')
})
