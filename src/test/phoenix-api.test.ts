import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fetchConversation, projectSessionTracesQuery, spansPageOf, traceSpansQuery } from '../shared/phoenix-api.js'

/** One span node, with the DSH coordinates a conversation read relies on. */
function node(index: number): Record<string, unknown> {
  return {
    name: 'chat deepseek-chat',
    spanId: `sp-${String(index)}`,
    parentId: 'root',
    spanKind: 'llm',
    startTime: new Date(Date.parse('2026-01-01T00:00:00Z') + index * 1000).toISOString(),
    attributes: JSON.stringify({
      dsh: {
        turn: 0,
        step: index,
        messages: { entries: JSON.stringify({ [`a${String(index)}`]: { role: 'assistant', content: [{ type: 'text', text: `answer ${String(index)}` }] } }) },
        refs: { output: { list: [`a${String(index)}`] } },
        context: { root: `r-${String(index)}`, prev_root: null },
      },
      gen_ai: { provider: { name: 'deepseek' }, request: { model: 'deepseek-chat' } },
    }),
  }
}

/**
 * A Phoenix that hands a trace's spans out in pages of `first`, by cursor.
 *
 * It answers the two shapes the read asks about: the page's `pageInfo` cursor, and
 * the query's `after` argument.
 */
function pagingPhoenix(total: number, first: number): { calls: string[] } {
  const calls: string[] = []
  const pages = Math.ceil(total / first)
  globalThis.fetch = (async (_input: unknown, init?: { body?: string }) => {
    const query = String(JSON.parse(String(init?.body ?? '{}')).query)
    calls.push(query)
    if (!query.includes('HelixTraceSpans')) return json({})
    const cursor = /after: "cursor-(\d+)"/.exec(query)
    const page = cursor === null ? 0 : Number(cursor[1])
    const start = page * first
    const edges = Array.from({ length: Math.max(0, Math.min(first, total - start)) }, (_, index) => ({ node: node(start + index) }))
    const endCursor = page + 1 < pages ? `cursor-${String(page + 1)}` : null
    return json({
      getProjectByName: {
        trace: { spans: { pageInfo: { hasNextPage: page + 1 < pages, endCursor }, edges } },
      },
    })
  }) as typeof globalThis.fetch
  return { calls }
}

const json = (data: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify({ data }) }) as unknown as Response

/** The traces answer, naming one session and its one trace. */
function tracesAnswer(): void {
  const previous = globalThis.fetch
  globalThis.fetch = (async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
    const query = String(JSON.parse(String(init?.body ?? '{}')).query)
    if (query.includes('HelixSessionTraces')) {
      return json({
        getProjectByName: {
          sessions: { edges: [{ node: { sessionId: 'conv-1', numTraces: 1, traces: { edges: [{ node: { id: '1', traceId: 'trace-1', numSpans: 500 } }] } } }] },
        },
      })
    }
    return previous(input, init)
  }) as typeof globalThis.fetch
}

test('a trace longer than one page is read to its end, not cut at the first page', async () => {
  const previous = globalThis.fetch
  try {
    const { calls } = pagingPhoenix(500, 200)
    tracesAnswer()
    const read = await fetchConversation('http://phoenix/graphql', {}, 'default', 'conv-1', 200, 5_000)

    assert.equal(read.error, '')
    assert.equal(read.spans.length, 500, 'every page of the trace is read')
    assert.equal(calls.filter((query) => query.includes('HelixTraceSpans')).length, 3, 'the pages are followed until hasNextPage is false')
    assert.ok(calls.some((query) => query.includes('after: "cursor-1"')), 'a later page is asked for by cursor')
    assert.ok(read.notes.some((note) => note.includes('trace trace-1: 500 spans')), 'the read reports how many spans it read')
  } finally {
    globalThis.fetch = previous
  }
})

test('a read stops at the span limit and says so', async () => {
  const previous = globalThis.fetch
  try {
    pagingPhoenix(500, 200)
    tracesAnswer()
    const read = await fetchConversation('http://phoenix/graphql', {}, 'default', 'conv-1', 200, 5_000, 150)

    assert.equal(read.spans.length, 200, 'the read stops once the limit is passed')
    assert.ok(read.notes.some((note) => note.includes('stopped at 200 spans')), 'the limit is named')
  } finally {
    globalThis.fetch = previous
  }
})

test('a Phoenix that carries no page cursor is read in one call', () => {
  const page = spansPageOf({ data: { getProjectByName: { trace: { spans: { edges: [{ node: node(0) }] } } } } })
  assert.equal(page.nodes.length, 1)
  assert.equal(page.hasNextPage, false)
  assert.equal(page.endCursor, '')
})

test('a span page query asks for the cursor it needs to continue', () => {
  const query = traceSpansQuery('default', 'trace-1', 200)
  assert.ok(query.includes('pageInfo { hasNextPage endCursor }'), 'the page cursor is asked for with the page')
  assert.ok(!query.includes('after:'), 'the first page names no cursor')
  assert.ok(traceSpansQuery('default', 'trace-1', 200, 'cursor-2').includes('after: "cursor-2"'))
})

test('the conversation read lists the newest sessions, so a conversation the picker shows is findable', () => {
  const query = projectSessionTracesQuery('default', 300, 60)
  assert.ok(query.includes('sessions(first: 300, sort: { col: endTime, dir: desc })'),
    'the one page this read gets is the newest conversations, the same set the picker lists')
})
