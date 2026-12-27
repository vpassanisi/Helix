import { test } from 'node:test'
import assert from 'node:assert/strict'
import { KNOWN_SESSION_EVENT_TYPES, Session, SessionId, SessionLogOffset, type SessionEvent, type SessionHeader } from '@deepseek-ai/dsh-session'
import { assertV4RowAdmission, assertReleasedV4Relationships } from '@deepseek-ai/dsh-session-format-v3-to-v4'
import { assembleAssistantStream, expandAssistantStream } from '@deepseek-ai/dsh-llm'
import { spanRecord, type PhoenixSpanRecord } from '../shared/phoenix-reconstruct.js'
import { buildImportedLog, describeImport } from '../shared/phoenix-import.js'

type Block = { type: string; text?: string; thinking?: string; id?: string; name?: string; arguments?: unknown }
type Entry = { role: string; content: Block[]; truncated?: boolean; toolCallId?: string; name?: string }

const start = Date.parse('2026-01-01T00:00:00Z')

/** One span as Phoenix stores it: the DSH fields sit in a JSON string of attributes. */
function span(turn: number, step: number, entries: Record<string, Entry>, extra: {
  output?: string[]
  input?: string[]
  reason?: string
  checkpoint?: boolean
  model?: string
  provider?: string
  tokens?: { input: number; output: number }
  kind?: string
  name?: string
  /** The trace the span belongs to; a conversation is a trace per turn. */
  trace?: string
  /** Milliseconds after the fixture's clock, for a span of a later run. */
  at?: number
} = {}): PhoenixSpanRecord {
  return spanRecord(extra.trace ?? 'trace-1', {
    spanId: `sp-${extra.trace ?? 'trace-1'}-${String(turn)}-${String(step)}`,
    parentId: 'root-1',
    name: extra.name ?? `chat ${extra.model ?? 'deepseek-chat'}`,
    spanKind: extra.kind ?? 'llm',
    startTime: new Date(start + (extra.at ?? turn * 1000 + step)).toISOString(),
    attributes: JSON.stringify({
      dsh: {
        turn,
        step,
        messages: { entries: JSON.stringify(entries) },
        refs: {
          ...(extra.input === undefined ? {} : { input: { list: extra.input } }),
          ...(extra.output === undefined ? {} : { output: { list: extra.output } }),
        },
        context: { root: `r-${String(turn)}-${String(step)}`, prev_root: null },
        ...(extra.reason === undefined && extra.checkpoint !== true
          ? {}
          : { resync: { checkpoint: true, reason: extra.reason ?? 'session_start' } }),
      },
      gen_ai: {
        request: { model: extra.model ?? 'deepseek-chat' },
        provider: { name: extra.provider ?? 'deepseek' },
        usage: { input_tokens: extra.tokens?.input ?? 0, output_tokens: extra.tokens?.output ?? 0 },
      },
    }),
  })
}

const user = (text: string): Entry => ({ role: 'user', content: [{ type: 'text', text }] })
const system = (text: string): Entry => ({ role: 'system', content: [{ type: 'text', text }] })
/**
 * A tool result as the exporter publishes it.
 *
 * `messageEntry` carries `role` and `content` and nothing else, and a
 * `toolCallId` is a field of DSH's `ToolResultMessage` rather than of its content,
 * so a published tool entry names no call: the import pairs by step and order.
 */
const toolAnswer = (text: string): Entry => ({ role: 'tool', content: [{ type: 'text', text }] })
/** A message entry with an id at the top level, the shape a hand-written fixture may name. */
const toolAnswerNamed = (callId: string, text: string): Entry => ({ role: 'tool', content: [{ type: 'text', text }], toolCallId: callId })
const call = (id: string, name: string, args: string): Block => ({ type: 'tool_call', id, name, arguments: args })

/** The conversation the export of a two-turn session describes. */
function conversation(): PhoenixSpanRecord[] {
  return [
    span(0, 0, {
      s1: system('the harness system prompt'),
      u1: user('first ask'),
      a1: { role: 'assistant', content: [{ type: 'text', text: 'looking now' }, call('call-1', 'bash', '{"command":"ls"}')] },
    }, { input: ['s1', 'u1'], output: ['a1'], reason: 'session_start', checkpoint: true, tokens: { input: 40, output: 6 } }),
    span(0, 1, {}, { name: 'execute_tool bash', kind: 'tool' }),
    span(0, 1, {
      r1: toolAnswer('file list'),
      a2: { role: 'assistant', content: [{ type: 'reasoning', text: 'one more step' }, call('call-2', 'read', '{"path":"a.ts"}')] },
    }, { input: ['r1'], output: ['a2'], tokens: { input: 60, output: 9 } }),
    span(0, 2, {
      r2: toolAnswer('the file'),
      a3: { role: 'assistant', content: [{ type: 'text', text: 'final answer' }] },
    }, { input: ['r2'], output: ['a3'], tokens: { input: 90, output: 4 } }),
    // A turn whose only call has no published result: the exporter deduplicated it.
    span(1, 0, {
      a4: { role: 'assistant', content: [call('call-3', 'bash', '{"command":"pwd"}')] },
    }, { output: ['a4'], tokens: { input: 100, output: 3 } }),
  ]
}

const data = (event: SessionEvent): Record<string, unknown> => event.data as unknown as Record<string, unknown>
const messageOf = (event: SessionEvent): Record<string, unknown> => (data(event).message ?? data(event)) as Record<string, unknown>
const surfaceEvents = (events: SessionEvent[]): SessionEvent[] => events.filter((event) => event.surfaceOp !== undefined)

/**
 * DSH's own reader of a released v4 log, run over the whole rebuilt sequence.
 *
 * Row admission checks one event's shape; this is the rule a resume enforces, the
 * one that refuses a `tool/result` in a step that never advertised its call, a
 * `step/end` over an unanswered call, and a `turn/end` across an open step.
 */
function assertAdmitted(built: { header: SessionHeader; events: SessionEvent[] }): void {
  const artifact = JSON.parse(JSON.stringify({ header: built.header, events: built.events })) as unknown as Parameters<typeof assertReleasedV4Relationships>[0]
  assertReleasedV4Relationships(artifact, KNOWN_SESSION_EVENT_TYPES)
}

/** The step each tool result was written in, as the coordinate its data names. */
const stepOfResult = (event: SessionEvent): number => (data(event).step as number)
/** The calls one step's assistant advertised. */
function callsByStep(events: SessionEvent[]): Map<number, string[]> {
  const byStep = new Map<number, string[]>()
  for (const event of events) {
    if (event.type !== 'assistant/message') continue
    const advertised = (messageOf(event).content as Block[]).filter((block) => block.type === 'tool_call' || block.type === 'tool-call').map((block) => String(block.id))
    byStep.set(data(event).step as number, advertised)
  }
  return byStep
}

test('the rebuilt log carries the conversation and no system message of it', () => {
  const built = buildImportedLog({ conversationId: 'session-a', cwd: '/repo', spans: conversation() })
  const { stats } = built

  assert.equal(stats.chatSpans, 4)
  assert.equal(stats.steps, 4)
  assert.equal(stats.userMessages, 1)
  assert.equal(stats.assistantMessages, 4)
  assert.equal(stats.toolCalls, 3)
  assert.equal(stats.toolResults, 2)
  assert.equal(stats.repairedCalls, 1)
  assert.equal(stats.droppedResults, 0)
  assert.equal(stats.droppedSystemEntries, 1)
  assert.equal(stats.shortfalls.length, 0)

  assert.equal(built.events.filter((event) => event.type === 'system/message').length, 0)
  const text = JSON.stringify(built.events)
  assert.ok(!text.includes('the harness system prompt'), 'the imported prompt text is not rebuilt')

  assert.equal(built.header.id, 'session-a' as SessionId)
  assert.equal(built.header.cwd, '/repo')
  assert.equal(built.header.isSeeded, false)
  assertAdmitted(built)
})

test('the log is a legal v4 sequence: contiguous seqs, balanced turns and steps', () => {
  const built = buildImportedLog({ conversationId: 'session-a', cwd: '/repo', spans: conversation() })
  const { events } = built

  events.forEach((event, index) => assert.equal(event.seq, index))
  assert.ok(events.every((event) => Number.isInteger(event.time) && event.time > 0))
  assert.equal(events.filter((event) => event.type === 'turn/start').length, 2)
  assert.equal(events.filter((event) => event.type === 'turn/end').length, 2)
  assert.equal(events.filter((event) => event.type === 'step/start').length, events.filter((event) => event.type === 'step/end').length)
  assert.deepEqual(data(events.find((event) => event.type === 'turn/end')!), { turn: 1, reason: { kind: 'completed' } })

  const first = surfaceEvents(events)[0]
  assert.equal(first.type, 'user/message', 'the surface opens with the user message, not an imported prompt')
  assert.deepEqual(Object.keys(first.data).sort(), ['content', 'id', 'role', 'source'])
  assert.deepEqual(data(first).source, { kind: 'user' })

  for (const event of events) {
    if (event.type !== 'tool/result') continue
    const message = messageOf(event)
    assert.equal(message.toolCallId, (message.source as Record<string, unknown>).callId)
    assert.equal((message.source as Record<string, unknown>).kind, 'tool')
  }

  for (const event of events) {
    if (event.type !== 'assistant/message') continue
    assert.ok(Number.isInteger(data(event).turn) && (data(event).turn as number) > 0)
    assert.ok(Number.isInteger(data(event).step) && (data(event).step as number) > 0)
    assert.ok(Array.isArray(data(event).stream))
    assert.equal((messageOf(event).source as Record<string, unknown>).kind, 'model')
    assert.equal(event.sourceEventSeqs, undefined)
  }

  assertAdmitted(built)
})

test('a call the export carries no result for is closed with DSH own repair', () => {
  const { events } = buildImportedLog({ conversationId: 'session-a', cwd: '/repo', spans: conversation() })
  const repaired = events.filter((event) => event.type === 'tool/result' && data(event).error !== undefined)

  assert.equal(repaired.length, 1)
  const event = repaired[0]
  const message = messageOf(event)
  assert.equal(message.id, `interrupted-tool-result-call-3-${String(event.seq)}`, 'the repair names the seq it is stored at')
  assert.equal(message.isError, true)
  assert.deepEqual(data(event).error, { name: 'ToolNotStartedError', code: 'TOOL_NOT_STARTED', reason: 'The trace export carries no result for this call.' })
  assert.deepEqual(message.content, [{
    type: 'text',
    text: 'The tool call was interrupted before the Harness recorded it as started. Retry it if it is still needed.',
  }])
  assert.equal(event.surfaceOp, 'append', 'the repaired result joins the surface, as DSH writes it')
  assert.equal(event.sourceEventSeqs, undefined, 'and it cites no source events')
})

test('a result with no advertised call is dropped, not invented into a call', () => {
  const spans = [
    span(0, 0, { u1: user('ask'), a1: { role: 'assistant', content: [{ type: 'text', text: 'answer' }] } }, { input: ['u1'], output: ['a1'] }),
    span(1, 0, { r9: toolAnswer('nobody asked') }, { input: ['r9'] }),
  ]
  const built = buildImportedLog({ conversationId: 'session-a', cwd: '/repo', spans })

  assert.equal(built.stats.toolResults, 0)
  assert.equal(built.stats.droppedResults, 1)
  assert.equal(built.events.filter((event) => event.type === 'tool/result').length, 0)
  assert.equal(built.events.filter((event) => event.type === 'turn/start').length, 1, 'the turn that carries nothing is not opened')
  assertAdmitted(built)
})

test('the stream of an assistant reassembles to exactly its content', async () => {
  const { events } = buildImportedLog({ conversationId: 'session-a', cwd: '/repo', spans: conversation() })
  const { BlockAssembler } = await import('@deepseek-ai/dsh-llm')

  for (const event of events.filter((event) => event.type === 'assistant/message')) {
    const stream = data(event).stream as Parameters<typeof expandAssistantStream>[0]
    const expanded = expandAssistantStream(stream)
    assert.ok(expanded.length > 0)

    const assembler: InstanceType<typeof BlockAssembler> = assembleAssistantStream(stream, new BlockAssembler())
    const blocks = assembler.blocks() as unknown as Array<Record<string, unknown>>
    const content = (messageOf(event).content as Array<Record<string, unknown>>)
    assert.equal(blocks.length, content.length, 'one assembled block per content block')
    blocks.forEach((block, index) => {
      assert.equal(block.type, content[index].type)
      if (block.type === 'text' || block.type === 'reasoning') assert.equal(block.text, content[index].text)
      if (block.type === 'tool-call') {
        assert.equal(block.id, content[index].id)
        assert.equal(block.arguments, content[index].arguments)
      }
    })
    if (data(event).usage !== undefined) assert.deepEqual(assembler.usage, data(event).usage)
  }
})

test('the persistence reader admits every rebuilt row and derives the messages', () => {
  const built = buildImportedLog({ conversationId: 'session-a', cwd: '/repo', spans: conversation() })
  const rows = built.events.map((event) => JSON.parse(JSON.stringify(event)) as Record<string, unknown>)
  for (const row of rows) {
    assertV4RowAdmission(row, KNOWN_SESSION_EVENT_TYPES)
    assert.deepEqual(row, JSON.parse(JSON.stringify(row)), 'every event is lossless JSON')
  }

  const restored = Session.fromRestore('session-a' as SessionId, rows as unknown as SessionEvent[], built.header, SessionLogOffset(0), 'detached')
  const messages = restored.deriveMessages() as unknown as Array<{ role: string }>
  assert.equal(messages.filter((message) => message.role === 'system').length, 0)
  assert.deepEqual(messages.map((message) => message.role), ['user', 'assistant', 'tool', 'assistant', 'tool', 'assistant', 'assistant', 'tool'])
  assertAdmitted(built)
})

test('the rebuilt context begins at the last compaction', () => {
  const spans = [
    span(0, 0, { u1: user('ask before the summary'), a1: { role: 'assistant', content: [{ type: 'text', text: 'answer before' }] } }, { input: ['u1'], output: ['a1'] }),
    span(1, 0, { c1: user('summary of the above'), a2: { role: 'assistant', content: [{ type: 'text', text: 'acknowledged' }] } }, { input: ['c1', 'a2'], output: ['a2'], reason: 'compaction', checkpoint: true }),
    span(2, 0, { u2: user('ask after'), a3: { role: 'assistant', content: [{ type: 'text', text: 'new answer' }] } }, { input: ['u2'], output: ['a3'] }),
  ]
  const built = buildImportedLog({ conversationId: 'session-a', cwd: '/repo', spans })
  const text = JSON.stringify(built.events)

  assert.equal(built.stats.userMessages, 2)
  assert.ok(built.stats.compactionIndex >= 0)
  assert.ok(text.includes('summary of the above'))
  assert.ok(text.includes('ask after'))
  assert.ok(!text.includes('ask before the summary'), 'what the compaction collapsed stays out of the resumed context')
  assertAdmitted(built)
})

test('a thin export is named, not silently imported as an empty session', () => {
  const spans = [span(0, 0, { s1: system('prompt only') }, { input: ['s1'], reason: 'session_start', checkpoint: true })]
  const built = buildImportedLog({ conversationId: 'session-a', cwd: '/repo', spans })

  assert.equal(built.stats.assistantMessages, 0)
  assert.ok(built.stats.shortfalls.length > 0)
  assert.ok(describeImport(built.stats).includes('captureResponses'))
  assertAdmitted(built)
})

test('an assistant from a span naming no model route is attributed and counted', () => {
  const spans = [
    span(0, 0, {
      u1: user('ask'),
      a1: { role: 'assistant', content: [{ type: 'text', text: 'answer' }] },
    }, { input: ['u1'], output: ['a1'], model: '', provider: '' }),
    span(1, 0, {
      a2: { role: 'assistant', content: [{ type: 'text', text: 'later, on a named route' }] },
    }, { output: ['a2'], model: 'deepseek-chat', provider: 'deepseek' }),
  ]
  const built = buildImportedLog({ conversationId: 'session-a', cwd: '/repo', spans })
  const assistants = built.events.filter((event) => event.type === 'assistant/message').map(messageOf)

  assert.equal(built.stats.unattributedAssistants, 1)
  for (const assistant of assistants) {
    const source = assistant.source as Record<string, unknown>
    assert.equal(source.kind, 'model')
    assert.ok(typeof source.provider === 'string' && (source.provider as string).length > 0, 'every assistant names a provider')
    assert.ok(typeof source.model === 'string' && (source.model as string).length > 0, 'every assistant names a model')
  }
  assert.ok(describeImport(built.stats).includes('no model route'))
  assertAdmitted(built)
})

test('an exported image block becomes a line naming what the export cannot carry', () => {
  const spans = [
    span(0, 0, {
      u1: { role: 'user', content: [{ type: 'text', text: 'look at this' }, { type: 'image', source: { type: 'base64', value: 'AAA' } } as unknown as Block] },
      a1: { role: 'assistant', content: [{ type: 'text', text: 'seen' }] },
    }, { input: ['u1'], output: ['a1'] }),
  ]
  const built = buildImportedLog({ conversationId: 'session-a', cwd: '/repo', spans })
  const user = built.events.find((event) => event.type === 'user/message')!
  const content = (data(user).content as Array<Record<string, unknown>>)

  assert.equal(built.stats.droppedBlocks.image, 1)
  assert.deepEqual(content.map((block) => block.type), ['text', 'text'])
  assert.ok(String(content[1].text).includes('image'))
  assertAdmitted(built)
})

/**
 * A turn in which one result is deduplicated away.
 *
 * The exporter publishes a message entry once, keyed by the digest of its bytes,
 * so a tool that answered twice with the same text publishes once. The real
 * conversations do this constantly — the same test run, the same file listing — and
 * that is the export shape that put an answer into a step that never advertised the
 * call it answered.
 */
function dedupedConversation(): PhoenixSpanRecord[] {
  return [
    span(0, 0, {
      u1: user('run the tests'),
      a1: { role: 'assistant', content: [call('c1', 'bash', '{"command":"npm test"}')] },
    }, { input: ['u1'], output: ['a1'], reason: 'session_start', checkpoint: true }),
    span(0, 1, {
      r1: toolAnswer('pass 336 fail 0'),
      a2: { role: 'assistant', content: [call('c2', 'bash', '{"command":"npm test"}')] },
    }, { input: ['r1'], output: ['a2'] }),
    // The export published no entry for c2: its bytes matched r1.
    span(0, 2, {
      a3: { role: 'assistant', content: [call('c3', 'bash', '{"command":"npm run compile"}')] },
    }, { output: ['a3'] }),
    span(0, 3, {
      r3: toolAnswer('tsc exit=0'),
      a4: { role: 'assistant', content: [{ type: 'text', text: 'built' }] },
    }, { input: ['r3'], output: ['a4'] }),
  ]
}

test('a deduplicated result never answers a later step\'s call', () => {
  const built = buildImportedLog({ conversationId: 'session-a', cwd: '/repo', spans: dedupedConversation() })
  const { events, stats } = built

  assert.equal(stats.steps, 4)
  assert.equal(stats.toolCalls, 3)
  assert.equal(stats.toolResults, 2)
  assert.equal(stats.repairedCalls, 1, 'the call whose bytes the export dropped is repaired in its own step')
  assert.equal(stats.droppedResults, 0)

  const advertised = callsByStep(events)
  for (const event of events.filter((event) => event.type === 'tool/result')) {
    const callId = String(messageOf(event).toolCallId)
    assert.ok((advertised.get(stepOfResult(event)) ?? []).includes(callId), `the result at step ${String(stepOfResult(event))} answers a call that step advertised`)
  }
  assertAdmitted(built)
})

test('a result born in a later turn is reported, not written into it', () => {
  const spans = [
    span(0, 0, {
      u1: user('ask'),
      a1: { role: 'assistant', content: [call('c1', 'bash', '{"command":"ls"}')] },
    }, { input: ['u1'], output: ['a1'] }),
    // The turn broke before its result was published, so the entry is born on the
    // first span of the next one, where no step advertised c1.
    span(1, 0, {
      r1: toolAnswer('file list'),
      a2: { role: 'assistant', content: [{ type: 'text', text: 'next turn' }] },
    }, { input: ['r1'], output: ['a2'] }),
  ]
  const built = buildImportedLog({ conversationId: 'session-a', cwd: '/repo', spans })

  assert.equal(built.stats.repairedCalls, 1, 'the dangling call of the first turn is repaired')
  assert.equal(built.stats.droppedResults, 1, 'the late answer is named as dropped')
  assert.equal(built.stats.toolResults, 0)
  assertAdmitted(built)
})

test('a message entry with no text of it writes no surface node', () => {
  const spans = [
    span(0, 0, {
      u1: { role: 'user', content: [] },
      a1: { role: 'assistant', content: [{ type: 'text', text: 'answer' }] },
    }, { input: ['u1'], output: ['a1'] }),
  ]
  const built = buildImportedLog({ conversationId: 'session-a', cwd: '/repo', spans })

  assert.equal(built.stats.userMessages, 0, 'an entry with no content carries nothing to the surface')
  assert.equal(built.events.filter((event) => event.type === 'user/message').length, 0)
  assertAdmitted(built)
})

test('a conversation whose early turns the compaction collapsed opens no empty turn', () => {
  const spans = [
    span(0, 0, { u1: user('ask before'), a1: { role: 'assistant', content: [{ type: 'text', text: 'before' }] } }, { input: ['u1'], output: ['a1'] }),
    span(1, 0, { c1: user('summary of the above'), a2: { role: 'assistant', content: [{ type: 'text', text: 'acknowledged' }] } }, { input: ['c1', 'a2'], output: ['a2'], reason: 'compaction', checkpoint: true }),
    // Spans of the collapsed turns are still read, and carry no message in scope.
    span(2, 0, {}, {}),
    span(3, 0, { u2: user('ask after'), a3: { role: 'assistant', content: [{ type: 'text', text: 'after' }] } }, { input: ['u2'], output: ['a3'] }),
  ]
  const built = buildImportedLog({ conversationId: 'session-a', cwd: '/repo', spans })
  const turns = built.events.filter((event) => event.type === 'turn/start').length
  const written = built.events.filter((event) => event.type === 'user/message' || event.type === 'assistant/message').length

  assert.ok(built.stats.compactionIndex >= 0)
  assert.equal(turns, Math.min(turns, written), 'no turn is opened that writes no message')
  assert.ok(built.events.every((event, index) => index === 0 || event.time >= built.events[index - 1].time), 'the stamped clock never goes back')
  assertAdmitted(built)
})

/**
 * A session id reused by a later run: the reload the plugin documents, where the
 * log is gone, the id stays, and DSH numbers its turns from the start again.
 * `(turn, step)` alone then names two different steps of two runs, and a
 * `(turn, step)` walk puts the later run in the middle of the first one.
 */
function reusedSessionId(): PhoenixSpanRecord[] {
  const answer = (text: string): Entry => ({ role: 'assistant', content: [{ type: 'text', text }] })
  return [
    // The first run: one trace per turn.
    span(0, 0, { u1: user('ask one'), a1: answer('answer one') }, { input: ['u1'], output: ['a1'], trace: 'trace-a' }),
    span(1, 0, { u2: user('ask two'), a2: answer('answer two') }, { input: ['u2'], output: ['a2'], trace: 'trace-b' }),
    // The same id after a reload, numbering its turns from the start again.
    span(0, 0, { u3: user('ask three'), a3: answer('answer three') }, { input: ['u3'], output: ['a3'], trace: 'trace-c', at: 60_000 }),
  ]
}

test('a reused session id rebuilds every run, in the order they happened', () => {
  const built = buildImportedLog({ conversationId: 'session-a', cwd: '/repo', spans: reusedSessionId() })
  const written = built.events
    .filter((event) => event.type === 'user/message' || event.type === 'assistant/message')
    .map((event) => String(JSON.stringify(data(event)).match(/(ask|answer) (one|two|three)/u)?.[0]))

  assert.deepEqual(written, ['ask one', 'answer one', 'ask two', 'answer two', 'ask three', 'answer three'],
    'a later run that repeats the turn numbers never overwrites the run it follows')
  assert.equal(built.stats.assistantMessages, 3, 'no assistant of either run is lost')
  assert.equal(built.stats.userMessages, 3)
  assert.equal(built.stats.steps, 3)
  assertAdmitted(built)
})

test('a tool-result trim keeps the turns before it in the resumed log', () => {
  const spans = [
    span(0, 0, {
      s1: system('the harness system prompt'),
      u1: user('ask first'),
      a1: { role: 'assistant', content: [{ type: 'text', text: 'looking now' }, call('call-1', 'bash', '{"command":"ls"}')] },
    }, { input: ['s1', 'u1'], output: ['a1'], reason: 'session_start', checkpoint: true }),
    span(0, 1, {
      r1: toolAnswerNamed('call-1', 'the whole 400-page diff'),
      a2: { role: 'assistant', content: [{ type: 'text', text: 'answered' }] },
    }, { input: ['r1'], output: ['a2'], tokens: { input: 40, output: 6 } }),
    // DSH shortened the result in place: the same call, a new body, so a new ref
    // where the old one stood. The turns before it are still in the provider's list.
    span(1, 0, { r2: toolAnswerNamed('call-1', 'the diff, trimmed') }, { input: ['s1', 'u1', 'a1', 'r2', 'a2'], output: [], reason: 'prefix_broken', checkpoint: true }),
    span(1, 1, { a3: { role: 'assistant', content: [{ type: 'text', text: 'after the trim' }] } }, { input: [], output: ['a3'], tokens: { input: 42, output: 4 } }),
  ]

  const built = buildImportedLog({ conversationId: 'session-a', cwd: '/repo', spans })
  const text = JSON.stringify(built.events)

  assert.equal(built.stats.trims, 1, 'the swap is a shortening')
  assert.equal(built.stats.compactionIndex, -1, 'and not a place where a context begins')
  assert.ok(text.includes('ask first'), 'the turn before the trim is in the context the load resumes from')
  assert.ok(text.includes('after the trim'))
  assert.ok(!text.includes('400-page'), 'the log carries the result in the form the provider last read, not the body the trim replaced')
  assertAdmitted(built)
})
