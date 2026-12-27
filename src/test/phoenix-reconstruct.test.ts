import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describeContext, reconstruct, spanRecord, transcriptOf, type PhoenixSpanRecord, type ReconstructionStats } from '../shared/phoenix-reconstruct.js'

type Entry = { role: string; content: Array<{ type: string; text?: string; id?: string; name?: string; arguments?: unknown }>; toolCallId?: string }

/** A chat span, as Phoenix stores one: attributes is a JSON string of the DSH fields. */
function chatSpan(turn: number, step: number, entries: Record<string, Entry>, extra: {
  refs?: { input?: { list: string[] }; output?: { list: string[] } }
  /** `dsh.resync.checkpoint`: true carries the whole list, absent means a delta. */
  checkpoint?: boolean
  reason?: string
  resyncReason?: string
  prevRoot?: string
  root?: string
} = {}): PhoenixSpanRecord {
  return spanRecord('trace1', {
    spanId: `sp${String(turn)}-${String(step)}`,
    parentId: extra.prevRoot,
    name: `chat turn ${String(turn)}`,
    spanKind: 'llm',
    startTime: new Date(Date.parse('2026-01-01T00:00:00Z') + turn * 1000 + step).toISOString(),
    attributes: JSON.stringify({
      dsh: {
        turn,
        step,
        messages: { entries: JSON.stringify(entries) },
        ...(extra.refs === undefined ? {} : { refs: extra.refs }),
        context: { root: extra.root ?? `r${String(turn)}${String(step)}`, prev_root: extra.prevRoot ?? null },
        ...(extra.checkpoint === undefined && extra.reason === undefined && extra.resyncReason === undefined
          ? {}
          : { resync: { checkpoint: extra.checkpoint === true, reason: extra.reason ?? extra.resyncReason ?? '' } }),
      },
    }),
  })
}

const user = (text: string): Entry => ({ role: 'user', content: [{ type: 'text', text }] })
const assistant = (text: string): Entry => ({ role: 'assistant', content: [{ type: 'text', text }] })

test('the history is every entry and ref seen, the context is the surface the last call was given', () => {
  const spans = [
    // A session opens with a checkpoint, which carries the whole list it sent.
    chatSpan(1, 1, { m1: user('first ask'), m2: assistant('first answer') }, { checkpoint: true, reason: 'session_start', refs: { input: { list: ['m1'] }, output: { list: ['m2'] } } }),
    // A delta names only what is new to the next call.
    chatSpan(2, 1, { m3: user('second ask'), m4: assistant('second answer') }, { refs: { input: { list: ['m3'] }, output: { list: ['m4'] } } }),
    // A compaction replaces the history with a summary and a tail: the list comes
    // back shorter and its prefix no longer matches, so the checkpoint adopts it.
    chatSpan(3, 1, { m5: user('summary of the above') }, { checkpoint: true, reason: 'prefix_broken,compaction', refs: { input: { list: ['m5', 'm3', 'm4'] }, output: { list: [] } } }),
    chatSpan(4, 1, { m6: user('third ask'), m7: assistant('third answer') }, { refs: { input: { list: ['m6'] }, output: { list: ['m7'] } } }),
  ]

  const { messages, context, stats } = reconstruct(spans)
  assert.deepEqual(messages.map((message) => message.ref), ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7'], 'the chat shows every message the conversation ever had')
  assert.equal(stats.compactions, 1)
  assert.ok(stats.compactionIndex >= 0)
  assert.deepEqual(context.map((message) => message.ref), ['m5', 'm3', 'm4', 'm6', 'm7'], 'the resumed context is the provider’s own list, in its order')
  assert.equal(stats.surfaceRefs, 5)
  assert.equal(stats.surfaceMissing, 0)
})

test('a compaction is one marker row and its text is not shown', () => {
  const spans = [
    chatSpan(1, 1, { m1: user('ask'), m2: assistant('answer') }, { checkpoint: true, reason: 'session_start', refs: { input: { list: ['m1'] }, output: { list: ['m2'] } } }),
    chatSpan(2, 1, { m3: assistant('the compaction summary') }, { checkpoint: true, reason: 'prefix_broken,compaction', refs: { input: { list: ['m3'] }, output: { list: [] } } }),
  ]

  const rows = transcriptOf(reconstruct(spans).messages)
  assert.deepEqual(rows.map((row) => row.role), ['user', 'assistant', 'compaction'])
  assert.equal(rows[2].kind, 'summary')
  assert.ok(!rows.some((row) => (row.text ?? '').includes('compaction summary')))
})

test('a tool result fills the card its call opened', () => {
  const spans = [chatSpan(1, 1, {
    m1: user('read it'),
    m2: { role: 'assistant', content: [{ type: 'tool_call', id: 'call-1', name: 'read', arguments: { file_path: 'a.ts' } }] },
    m3: { role: 'tool', content: [{ type: 'text', text: 'file body' }] },
  })]

  const rows = transcriptOf(reconstruct(spans).messages)
  const call = rows.find((row) => row.role === 'tool' && row.callId === 'call-1')
  assert.ok(call !== undefined)
  assert.equal(call.name, 'read')
  assert.equal(call.result, 'file body')
  assert.equal(rows.filter((row) => row.role === 'tool').length, 1)
})

test('the transcript keeps the newest rows when a conversation is long', () => {
  const spans = [chatSpan(1, 1, Object.fromEntries(Array.from({ length: 900 },(_, index) => [`m${String(index)}`, user(`message ${String(index)}`)])))]

  const rows = transcriptOf(reconstruct(spans).messages)
  assert.ok(rows.length <= 600)
  assert.equal(rows[rows.length - 1].text, 'message 899')
})

/**
 * The Phoenix shape of one span, as the collector stores it: the OTLP attribute map as a
 * JSON string, with the dotted `dsh.*` names nested under `dsh`.
 */
function rawNode(attributes: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    spanId: 'sp-1',
    parentId: 'root-1',
    name: 'chat deepseek-chat',
    spanKind: 'llm',
    startTime: '2026-01-01T00:00:00.000Z',
    attributes,
    ...extra,
  }
}

test('spanRecord reads every coordinate the rebuild walks on, and answers empty for attributes it cannot parse', () => {
  const record = spanRecord('trace-1', rawNode(JSON.stringify({
    dsh: {
      turn: 2,
      step: 1,
      messages: { entries: JSON.stringify({ m1: { role: 'assistant', content: [{ type: 'text', text: 'x' }], compaction: 3, truncated: true, toolCallId: 'call-1' } }) },
      refs: { input: { list: ['m0'] }, output: { list: ['m1'] } },
      context: { root: 'r-2', prev_root: 'r-1' },
      resync: { checkpoint: true, reason: 'compaction' },
    },
    gen_ai: {
      request: { model: 'deepseek-chat' },
      provider: { name: 'deepseek' },
      usage: { input_tokens: 10, output_tokens: 3, cache_read: { input_tokens: 4 } },
      output: { messages: '[{"role":"assistant"}]' },
    },
  })))

  assert.deepEqual([record.traceId, record.spanId, record.parentId, record.name, record.kind, record.startTime],
    ['trace-1', 'sp-1', 'root-1', 'chat deepseek-chat', 'llm', '2026-01-01T00:00:00.000Z'])
  assert.deepEqual([record.turn, record.step], [2, 1])
  assert.deepEqual(record.inputRefs, ['m0'])
  assert.deepEqual(record.outputRefs, ['m1'])
  assert.deepEqual([record.root, record.prevRoot], ['r-2', 'r-1'])
  assert.equal(record.checkpoint, true)
  assert.equal(record.resyncReason, 'compaction')
  assert.deepEqual([record.inputTokens, record.outputTokens, record.cacheReadTokens], [10, 3, 4])
  assert.deepEqual([record.model, record.provider], ['deepseek-chat', 'deepseek'])
  assert.equal(record.entries.length, 1)
  assert.deepEqual([record.entries[0].ref, record.entries[0].message.role, record.entries[0].message.truncated, record.entries[0].message.toolCallId],
    ['m1', 'assistant', true, 'call-1'], 'the entry keeps the id its refs name it by, and the body as published')

  // Attributes that are not JSON, an entries map that is not a map, and content that is not
  // a list all answer empty: a broken span is a gap the report names, never a throw.
  const broken = spanRecord('trace-2', rawNode('{not json', { attributes: '{not json' }))
  assert.deepEqual([broken.entries, broken.inputRefs, broken.outputRefs], [[], [], []])
  assert.deepEqual([broken.turn, broken.step, broken.checkpoint, broken.resyncReason, broken.model, broken.root], [0, 0, false, '', '', ''])
  assert.equal(spanRecord('t', rawNode(JSON.stringify({ dsh: { messages: { entries: 'nope' } } }))).entries.length, 0)
  // A published entry whose content is a bare string becomes one text block; one whose
  // content is a number, a list, and an absent map all answer no blocks.
  const stringBody = spanRecord('t', rawNode(JSON.stringify({ dsh: { messages: { entries: JSON.stringify({ m1: { role: 'user', content: 'a bare body' } }) } } })))
  assert.deepEqual(stringBody.entries[0].message.content, [{ type: 'text', text: 'a bare body' }])
  assert.equal(spanRecord('t', rawNode(JSON.stringify({ dsh: { messages: { entries: JSON.stringify({ m1: { role: 'user', content: 7 } }) } } }))).entries[0].message.content.length, 0)
})

test('a tool span is counted as a span and never as a chat span', () => {
  const tool = spanRecord('trace-1', rawNode(JSON.stringify({ dsh: { turn: 1, step: 0 } }), { name: 'execute_tool bash', spanKind: 'tool' }))
  const { stats } = reconstruct([tool, chatSpan(1, 0, { m1: user('ask') })])
  assert.equal(stats.spans, 2)
  assert.equal(stats.chatSpans, 1)
})

test('a full-mode chat span carries no message entries, and the read reports it as an empty history', () => {
  // The exporter writes the prompt inline as `gen_ai.input.messages` when
  // `inputMessagesMode: full`, the default, and writes no `dsh.messages.entries` at all.
  const full = spanRecord('trace-1', rawNode(JSON.stringify({
    gen_ai: {
      request: { model: 'deepseek-chat' },
      input: { messages: JSON.stringify([{ role: 'user', parts: [{ type: 'text', content: 'ask one' }] }]) },
      output: { messages: JSON.stringify([{ role: 'assistant', parts: [{ type: 'text', content: 'answer one' }] }]) },
    },
  })))
  const { messages, stats } = reconstruct([full])
  assert.equal(stats.chatSpans, 1, 'the span is a chat span')
  assert.equal(stats.pooled, 0, 'it carries no message body for the reader')
  assert.equal(messages.length, 0)
})

test('a user row loses the context the harness injects, not the words that were typed', () => {
  const injected = [
    'Refactor the picker.',
    '',
    '<system-reminder>',
    'Use the read tool.',
    '</system-reminder>',
    '',
    'Current runtime context. This snapshot supersedes earlier snapshots.',
    'Approval policy: ask.',
  ].join('\n')
  const spans = [chatSpan(1, 0, { m1: user(injected), m2: assistant('done') }, { refs: { input: { list: ['m1'] }, output: { list: ['m2'] } } })]
  const rows = transcriptOf(reconstruct(spans).messages)
  assert.equal(rows[0].role, 'user')
  assert.equal(rows[0].text, 'Refactor the picker.')
})

test('two compactions leave the context at the last one, and each is one marker row', () => {
  const spans = [
    chatSpan(1, 0, { m1: user('ask one'), m2: assistant('answer one') }, { checkpoint: true, reason: 'session_start', refs: { input: { list: ['m1'] }, output: { list: ['m2'] } } }),
    chatSpan(2, 0, { m3: user('ask two'), m4: assistant('answer two') }, { refs: { input: { list: ['m3'] }, output: { list: ['m4'] } } }),
    chatSpan(3, 0, { m5: assistant('summary one') }, { checkpoint: true, reason: 'prefix_broken,compaction', refs: { input: { list: ['m5', 'm3', 'm4'] }, output: { list: [] } } }),
    chatSpan(4, 0, { m6: user('ask three'), m7: assistant('answer three') }, { refs: { input: { list: ['m6'] }, output: { list: ['m7'] } } }),
    chatSpan(5, 0, { m8: assistant('summary two') }, { checkpoint: true, reason: 'prefix_broken,compaction', refs: { input: { list: ['m8', 'm7'] }, output: { list: [] } } }),
    chatSpan(6, 0, { m9: user('ask four'), m10: assistant('answer four') }, { refs: { input: { list: ['m9'] }, output: { list: ['m10'] } } }),
  ]
  const { messages, context, stats } = reconstruct(spans)
  const rows = transcriptOf(messages)

  assert.equal(stats.compactions, 2)
  assert.equal(messages[4]?.ref, 'm5', 'the first summary keeps its compaction turn')
  assert.equal(messages[0]?.compaction, undefined, 'a message outside a compaction names none')
  assert.deepEqual(context.map((message) => message.ref), ['m8', 'm7', 'm9', 'm10'], 'the resumed context begins at the last summary')
  assert.deepEqual(rows.filter((row) => row.role === 'compaction').length, 2)
  assert.ok(!rows.some((row) => (row.text ?? '').includes('summary')))
})

test('a tool-result trim keeps every message, so the context does not start at it', () => {
  const spans = [
    chatSpan(1, 0, { m1: user('ask'), m2: { role: 'tool', content: [{ type: 'text', text: 'the whole 400-page diff' }], toolCallId: 'call-1' } }, { checkpoint: true, reason: 'session_start', refs: { input: { list: ['m1'] }, output: { list: ['m2'] } } }),
    // DSH shortened the result in place. The rewritten body is a new ref at the same
    // place, so the list comes back the same length with one ref swapped into it: a
    // prefix break with nothing dropped, which is a trim and not a compaction.
    chatSpan(2, 0, { m3: { role: 'tool', content: [{ type: 'text', text: 'the diff, trimmed' }], toolCallId: 'call-1' } }, { checkpoint: true, reason: 'prefix_broken', refs: { input: { list: ['m1', 'm3'] }, output: { list: [] } } }),
    chatSpan(3, 0, { m4: assistant('answer') }, { refs: { input: { list: ['m4'] }, output: { list: [] } } }),
  ]
  const { messages, context, stats } = reconstruct(spans)

  assert.equal(stats.trims, 1, 'the swap is counted as a trim')
  assert.equal(stats.compactions, 0, 'and never as a compaction')
  assert.equal(stats.compactionIndex, -1, 'a trim is not where a context starts')
  assert.deepEqual(context.map((message) => message.ref), ['m1', 'm3', 'm4'], 'the messages before the trim are still in the context')
  assert.deepEqual(messages.map((message) => message.ref), ['m1', 'm3', 'm4'], 'the chat shows the result once, in the form the provider last read')
})

test('a ref with no published body is named as unresolved, never invented', () => {
  const spans = [chatSpan(1, 0, { m1: user('ask') }, { refs: { input: { list: ['m1', 'gone-1', 'gone-2'] }, output: { list: [] } } })]
  const { messages, stats } = reconstruct(spans)
  assert.deepEqual(messages.map((message) => message.ref), ['m1'])
  assert.equal(stats.unresolved, 2)
  assert.deepEqual(stats.unresolvedRefs, ['gone-1', 'gone-2'])
})

test('reasoning, and a long tool result, reach the chat in the shape the chat draws', () => {
  const long = 'x'.repeat(2_500)
  // The call is published on the span that made it, and its answer is born on the span of
  // the request that consumed it, which is the order the export writes them in.
  const spans = [
    chatSpan(1, 0, {
      m1: user('read it'),
      m2: { role: 'assistant', content: [{ type: 'tool_call', id: 'call-1', name: 'read', arguments: { path: 'a.ts' } }] },
    }, { refs: { input: { list: ['m1'] }, output: { list: ['m2'] } } }),
    chatSpan(1, 1, {
      m3: { role: 'tool', content: [{ type: 'text', text: long }] },
      m4: { role: 'assistant', content: [{ type: 'reasoning', text: 'thinking out loud' }] },
    }, { refs: { input: { list: ['m3'] }, output: { list: ['m4'] } } }),
  ]
  const rows = transcriptOf(reconstruct(spans).messages)

  assert.deepEqual(rows.map((row) => row.role), ['user', 'tool', 'reasoning'])
  assert.equal(rows[2].text, 'thinking out loud')
  assert.equal(rows[1].name, 'read')
  assert.equal(rows[1].arguments, '{"path":"a.ts"}')
  assert.ok((rows[1].result ?? '').startsWith('x'.repeat(2_000)), 'the result is capped for the chat')
  assert.match(rows[1].result ?? '', /shortened in the chat/, 'and the cap is named')
})

test('spans handed over out of order are read in the order they happened, and a broken root chain is named', () => {
  const early = chatSpan(1, 0, { m1: user('ask one') }, { refs: { input: { list: ['m1'] } }, root: 'r-1' })
  const late = chatSpan(2, 0, { m2: user('ask two') }, { refs: { input: { list: ['m2'] } }, root: 'r-2', prevRoot: 'r-9' })
  const backwards = [{ ...late, startTime: new Date(Date.parse('2026-01-01T00:00:00Z') + 1).toISOString() }, { ...early, startTime: new Date(Date.parse('2026-01-01T00:00:00Z')).toISOString() }]

  const { messages, stats } = reconstruct(backwards)
  assert.deepEqual(messages.map((message) => message.ref), ['m1', 'm2'], 'the read sorts by span start')
  assert.equal(stats.outOfOrder, 1)
  assert.equal(stats.rootChainOk, false, 'a turn whose root names a span it never saw is reported')

  const linked = reconstruct([chatSpan(1, 0, { m1: user('ask one') }, { root: 'r-1' }), chatSpan(2, 0, { m2: user('ask two') }, { root: 'r-2', prevRoot: 'r-1' })])
  assert.equal(linked.stats.rootChainOk, true)
})

test('a ref list written packed is read in the provider’s order, not in the map order of its entries', () => {
  // The default refEncoding is base64url, and in that mode a checkpoint writes its full
  // ordered list in `dsh.refs.input.packed` and leaves `…list` off. The entry map is a
  // map, so its key order is not the order the provider was shown: only the packed list says.
  const older = 'ab'.repeat(7)
  const newer = 'cd'.repeat(7)
  const packed = Buffer.from(`${older}${newer}`, 'hex').toString('base64url')
  const span = spanRecord('trace-1', rawNode(JSON.stringify({
    dsh: {
      turn: 1,
      step: 0,
      // Map order: newer first. Provider order, from the packed list: older first.
      messages: { entries: JSON.stringify({ [newer]: { role: 'user', content: [{ type: 'text', text: 'ask two' }] }, [older]: { role: 'user', content: [{ type: 'text', text: 'ask one' }] } }) },
      refs: { algorithm: 'sha256-14', input: { packed } },
      resync: { checkpoint: true, reason: 'session_start' },
    },
  })))
  const { messages, stats } = reconstruct([span])

  assert.deepEqual(span.inputRefs, [older, newer], 'the packed list unpacks to the hex ids the entries are keyed by')
  assert.equal(stats.checkpoints, 1, 'the checkpoint is seen')
  assert.deepEqual(messages.map((message) => message.ref), [older, newer], 'the surface is the provider’s order')
})

test('a long delta list packed in hex mode is read too', () => {
  // A delta carries its new refs in `…list`; a long one is packed even in hex mode.
  const first = 'ab'.repeat(6)
  const second = 'cd'.repeat(6)
  const packed = Buffer.from(`${first}${second}`, 'hex').toString('base64url')
  const span = spanRecord('trace-1', rawNode(JSON.stringify({
    dsh: {
      turn: 2,
      step: 0,
      messages: { entries: JSON.stringify({ [first]: { role: 'user', content: [{ type: 'text', text: 'ask one' }] }, [second]: { role: 'tool', content: [{ type: 'text', text: 'output' }] } }) },
      refs: { ref_hash_length: 12, input: { packed } },
      resync: { checkpoint: false, reason: 'none' },
    },
  })))
  assert.deepEqual(span.inputRefs, [first, second], 'the span’s own hash length label unpacks it')
  assert.deepEqual(reconstruct([span]).messages.map((message) => message.ref), [first, second])
})

test('a packed list whose length is not a whole ref is read as no list', () => {
  const span = spanRecord('trace-1', rawNode(JSON.stringify({
    dsh: { turn: 1, step: 0, refs: { algorithm: 'sha256-12', input: { packed: '***' } } },
  })))
  assert.deepEqual(span.inputRefs, [], 'a truncated attribute is a gap the report names, never a partial ref')
})

test('the context line names the size the last model call was given', () => {
  const stats = (over: Partial<ReconstructionStats>): ReconstructionStats => ({
    spans: 40, chatSpans: 12, pooled: 300, unresolved: 0, unresolvedRefs: [], truncatedEntries: 0,
    checkpoints: 1, lastCheckpointReason: 'compaction', display: 604, context: 412,
    compactionIndex: 192, compactions: 3, trims: 2, surfaceRefs: 412, surfaceMissing: 0, headTrimmed: 0,
    collapsed: 5, resyncReasons: 'compaction=1',
    lastInputTokens: 128908, rootChainOk: true, outOfOrder: 0, ...over,
  })

  assert.deepEqual(describeContext(stats({})).split('\n'), [
    'context: 128,908 tokens as the last model call was given it, 412 messages from compaction 192, of 604 the chat shows',
    'tool results trimmed: 2 in place, every message kept',
  ], 'the trim is reported as a shortening, not as a place where the context starts')
  assert.equal(describeContext(stats({ trims: 0, context: 1 })).split('\n')[0],
    'context: 128,908 tokens as the last model call was given it, 1 message from compaction 192, of 604 the chat shows')
  assert.equal(describeContext(stats({ trims: 0, lastInputTokens: 0 })),
    'context: no token count in the export, 412 messages from compaction 192, of 604 the chat shows',
    'an export with no usage on its last call answers no size, and zero is not a size')
  assert.equal(describeContext(stats({ trims: 0, compactionIndex: -1 })).split('\n')[0],
    'context: 128,908 tokens as the last model call was given it, 412 messages the whole conversation, of 604 the chat shows')
  assert.deepEqual(describeContext(stats({ trims: 0, surfaceMissing: 17 })).split('\n')[1],
    'context gaps: 17 messages the provider was given and the export left no body for',
    'a message the provider saw and the export dropped is named, not quietly left out')
})
