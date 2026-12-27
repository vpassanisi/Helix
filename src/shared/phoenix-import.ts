/**
 * The session log a Phoenix conversation rebuilds.
 *
 * A Phoenix conversation is a set of spans, not an event log, and the shapes are
 * not the same: the export publishes each message once at the span where it is
 * born, the harness's coordinates on `dsh.turn` and `dsh.step`, and the assistant
 * a chat span produced in `dsh.refs.output.list`. DSH's log is an append-only
 * sequence of `turn/start`, `step/start`, `user/message`, `assistant/message`,
 * `tool/call`, `tool/result`, and their closers, where a step is one model call
 * plus the tool calls it requested, and every `tool/result` answers a call
 * advertised in the same step.
 *
 * So the rebuild walks the spans by `(trace, turn, step)` — the harness's own
 * coordinates, one trace per turn — and not over the flattened message list,
 * because that list interleaves the prompt sections, puts two assistants side by
 * side, and loses which result answers which call.
 *
 * What the export cannot carry is named, not invented: an entry truncated at the
 * privacy cap stays truncated; a call whose result the export deduplicated away
 * gets DSH's own `TOOL_NOT_STARTED` repair; a published `image` block becomes a
 * text line naming it.
 *
 * The step is the unit of the tool lifecycle: DSH admits a `tool/result` only in
 * the step whose `assistant/message` advertised its call, so a result pairs against
 * the open step's calls and nothing else, and an answer the open step has no call
 * for is counted as dropped. A turn and a step are opened only for a bucket that
 * carries something to write.
 *
 * No system message of the imported conversation is rebuilt. The export carries
 * the prompt sections the model was shown, and resuming with them would put a
 * second, foreign instruction set in front of the harness's current prompt, so
 * every published `system` entry is dropped and the log's first surface node is
 * a `user/message`. DSH's own system-prompt projection writes its current prompt
 * as surface node 0 on the first step of the resumed session.
 *
 * @module
 */
import {
  SESSION_FORMAT_VERSION,
  SessionSeq,
  interruptedTurnClosers,
  type SessionEvent,
  type SessionHeader,
  type SessionId,
} from '@deepseek-ai/dsh-session'
import type { AssistantStreamRecord, ContentBlock, TokenUsage } from '@deepseek-ai/dsh-llm'
import { MessageId, ToolCallId } from '@deepseek-ai/dsh-llm/brand'
import { reconstruct, type ConversationMessage, type PhoenixSpanRecord } from './phoenix-reconstruct.js'

/** One rebuilt log, in the shape `SessionPersistence.create` and `append` take. */
export interface ImportedSessionLog {
  /** Header to store: the conversation id, the workspace it resumes in, today's clock. */
  readonly header: SessionHeader
  /** Contiguous events from seq 0, losslessly JSON, ready for one `append`. */
  readonly events: SessionEvent[]
  /** What the read carried, so a report can say how much of the conversation is real. */
  readonly stats: ImportStats
}

/** What the rebuild saw, with the shortfalls named. */
export interface ImportStats {
  spans: number
  chatSpans: number
  /** `(trace, turn, step)` buckets the walk opened, so a report can name the step count. */
  steps: number
  events: number
  userMessages: number
  assistantMessages: number
  toolCalls: number
  toolResults: number
  /** Calls the export gave no result for, closed with DSH's own repair. */
  repairedCalls: number
  /** Results with no advertised call in the step they arrived at. */
  droppedResults: number
  /** Published prompt sections deliberately not rebuilt. */
  droppedSystemEntries: number
  /** Entries the exporter truncated at its content cap. */
  truncatedEntries: number
  /** Blocks of a kind the log cannot carry, counted once each. */
  droppedBlocks: Record<string, number>
  /** Where in the conversation the last compaction starts, -1 when there is none. */
  compactionIndex: number
  /** Times DSH shortened tool results in place, which costs the context no messages. */
  trims: number
  /** Messages the last provider call was given and the export left no body for. */
  surfaceMissing: number
  /** Refs named by a span with no message body anywhere in the export. */
  unresolved: number
  /** Assistant messages whose span named no model route, attributed to a placeholder. */
  unattributedAssistants: number
  /**
   * Export settings the conversation was traced under that this rebuild needs on,
   * named so a report can say why an import came back thin.
   */
  shortfalls: string[]
}

/** Input of one rebuild. */
export interface ImportedSessionLogInput {
  /** The Phoenix conversation id, which is also the DSH session id. */
  conversationId: string
  /** Absolute working directory the resumed session runs in. */
  cwd: string
  /** The conversation's spans, read from Phoenix. */
  spans: PhoenixSpanRecord[]
  /** Creation stamp for the header; the oldest span's start time by default. */
  createdAt?: number
}

/** A step's assistant, with the calls it advertised already read out. */
interface Assistant {
  message: ConversationMessage
  content: ContentBlock[]
  calls: Array<{ id: ToolCallId; name: string; arguments: string }>
  usage: TokenUsage | undefined
  model: string
  provider: string
  /** Whether the span itself named the route, rather than inheriting it. */
  attributed: boolean
  time: number
}

/** The model route a conversation's spans name, used when a span names none. */
interface ModelRoute {
  provider: string
  model: string
}

/** The first chat span that names both a provider and a model, or a placeholder. */
function modelRoute(chatSpans: PhoenixSpanRecord[]): ModelRoute {
  const named = chatSpans.find((span) => span.provider.length > 0 && span.model.length > 0)
  return { provider: named?.provider ?? 'unknown', model: named?.model ?? 'unknown' }
}

/** One `(trace, turn, step)` bucket of the span graph. */
interface Bucket {
  traceId: string
  turn: number
  step: number
  time: number
  chat: PhoenixSpanRecord | undefined
  born: ConversationMessage[]
}

/**
 * Rebuild a DSH session log from one Phoenix conversation.
 *
 * The scope is the last compaction forward, which is what the harness was last
 * shown: `reconstruct()` names where the summary starts, and everything before it
 * stays out of the rebuilt log.
 */
export function buildImportedLog(input: ImportedSessionLogInput): ImportedSessionLog {
  const { context, stats: seen } = reconstruct(input.spans)
  const pool = new Map<string, ConversationMessage>()
  for (const message of context) pool.set(message.ref, message)

  const chatSpans = input.spans
    .filter((span) => span.kind === 'llm' || /^chat\b/i.test(span.name))
    .slice()
    .sort((a, b) => a.startTime.localeCompare(b.startTime) || a.turn - b.turn || a.step - b.step)

  const route = modelRoute(chatSpans)
  const { buckets, systemEntries } = bucketsOf(input.spans, pool)
  const oldest = input.spans.map((span) => span.startTime).sort()[0] ?? ''
  const createdAt = input.createdAt ?? (Date.parse(oldest) > 0 ? Date.parse(oldest) : Date.now())

  const writer = new LogWriter(createdAt)
  let userMessages = 0
  let unattributedAssistants = 0
  const droppedSystemEntries = systemEntries
  let assistantMessages = 0
  let toolCalls = 0
  let toolResults = 0
  let repairedCalls = 0
  let droppedResults = 0
  let truncatedEntries = 0
  const droppedBlocks: Record<string, number> = {}
  /**
   * The calls the open step advertised and no result has answered yet.
   *
   * A `tool/result` is legal only in the step whose assistant advertised its call,
   * so this is the only pool a result may be paired against: an answer for a call
   * the open step never advertised is reported, not written, and a call left here
   * when the step closes gets DSH's repair.
   */
  let openCalls: Array<{ id: ToolCallId; name: string; arguments: string }> = []

  const closeStep = (): void => {
    for (const call of openCalls) {
      writer.append(toolNotStartedEvent(writer.turnNumber, writer.stepNumber, call.id, writer.nextSeq))
      repairedCalls += 1
    }
    openCalls = []
    writer.closeStep()
  }
  const closeTurn = (): void => {
    closeStep()
    writer.closeTurn()
  }

  for (const bucket of buckets) {
    // A result is born on the span of the request that consumed it, one step after
    // the step that advertised its call, and answers a call of that open step.
    const answers = writer.stepOpen && writer.turnKey === bucket.turn
      ? pairCalls(openCalls, bucket.born.filter((entry) => entry.role === 'tool'))
      : { paired: [], unanswered: [], dropped: bucket.born.filter((entry) => entry.role === 'tool').length }
    const users = bucket.born
      .filter((entry) => entry.role === 'user')
      .map((entry) => ({ entry, content: blocksOf(entry, droppedBlocks) }))
      .filter((user) => carriedText(user.content))
    const assistant = assistantOf(bucket, pool, droppedBlocks, route)
    if (users.length === 0 && assistant === undefined && answers.paired.length === 0) {
      // A bucket the scope left empty opens no turn: turns 1..7 of a conversation
      // the last compaction collapsed carry spans and no messages, and an empty
      // turn in the resumed log is noise the provider has to read past.
      droppedResults += answers.dropped
      continue
    }

    writer.openTurn(bucket.turn, closeTurn)
    droppedResults += answers.dropped
    // A paired call is answered, so it leaves the step's open list; what is left of
    // it is repaired when the step closes.
    if (answers.paired.length > 0) openCalls = answers.unanswered
    for (const [call, entry] of answers.paired) {
      writer.append(toolResultEvent(writer.turnNumber, writer.stepNumber, call, blocksOf(entry, droppedBlocks), entry.truncated))
      toolResults += 1
      if (entry.truncated) truncatedEntries += 1
    }
    if (answers.paired.length > 0) closeStep()

    if (users.length === 0 && assistant === undefined) continue

    writer.openStep(bucket.step, closeStep)
    for (const user of users) {
      writer.append(userEvent(writer.turnNumber, writer.stepNumber, user.content))
      userMessages += 1
      if (user.entry.truncated) truncatedEntries += 1
    }

    if (assistant === undefined) {
      writer.closeStep()
      continue
    }
    writer.append(assistantEvent(writer.turnNumber, writer.stepNumber, assistant))
    assistantMessages += 1
    if (!assistant.attributed) unattributedAssistants += 1
    toolCalls += assistant.calls.length
    for (const call of assistant.calls) {
      writer.append(toolCallEvent(writer.turnNumber, writer.stepNumber, call))
      openCalls.push(call)
    }
    // A call leaves the step open: its result closes it, as it does in a live turn.
    if (assistant.calls.length === 0) writer.closeStep()
  }
  closeTurn()

  const closers = interruptedTurnClosers(writer.events)
  for (const closer of closers) writer.append(closer)

  const shortfalls: string[] = []
  if (seen.pooled === 0) shortfalls.push('the export publishes no message entries: set capturePrompts and captureResponses on, and keep the input capture in the refs mode, where each message is published under a content hash')
  else if (assistantMessages === 0) shortfalls.push('the export carries no assistant message: set captureResponses on')
  if (userMessages === 0 && seen.pooled > 0) shortfalls.push('the export carries no user message: set capturePrompts on')
  if (toolCalls > 0 && seen.pooled > 0 && chatSpans.length === 0) shortfalls.push('the export carries no chat span')
  if (unattributedAssistants > 0) shortfalls.push(`${String(unattributedAssistants)} assistant messages carry "${route.provider}/${route.model}" because the export names no model route`)
  if (seen.surfaceMissing > 0) shortfalls.push(`${String(seen.surfaceMissing)} messages the last provider call was given have no body in the export, so the resumed session starts without them`)


  const header: SessionHeader = {
    version: SESSION_FORMAT_VERSION,
    id: input.conversationId as SessionId,
    createdAt,
    cwd: input.cwd,
    isSeeded: false,
  }

  return {
    header,
    events: writer.events,
    stats: {
      spans: input.spans.length,
      chatSpans: chatSpans.length,
      steps: writer.stepsOpened,
      events: writer.events.length,
      userMessages,
      assistantMessages,
      toolCalls,
      toolResults,
      repairedCalls,
      droppedResults,
      droppedSystemEntries,
      truncatedEntries,
      droppedBlocks,
      compactionIndex: seen.compactionIndex,
      trims: seen.trims,
      surfaceMissing: seen.surfaceMissing,
      unresolved: seen.unresolved,
      unattributedAssistants,
      shortfalls,
    },
  }
}

/**
 * The spans grouped by `(trace, turn, step)`, in the order the model saw them.
 *
 * A bucket's `born` entries are the messages the export published on a span of
 * that step: the input of its request, which is the answers the previous step's
 * calls produced.
 *
 * The trace is part of the key because a trace covers one turn of one session, and
 * a conversation's spans are not all from one run: a session id Phoenix holds after
 * a reload numbers its turns from the start again, so `(turn, step)` alone names
 * two different steps of two runs. Sorting the buckets by their own span time is
 * what puts a later run after the run it follows.
 */
function bucketsOf(spans: PhoenixSpanRecord[], pool: Map<string, ConversationMessage>): { buckets: Bucket[]; systemEntries: number } {
  const buckets = new Map<string, Bucket>()
  let systemEntries = 0
  for (const span of spans) {
    if (!Number.isFinite(span.turn) || !Number.isFinite(span.step)) continue
    const key = `${span.traceId}/${String(span.turn)}/${String(span.step)}`
    const bucket = buckets.get(key) ?? { traceId: span.traceId, turn: span.turn, step: span.step, time: Date.parse(span.startTime) || 0, chat: undefined, born: [] }
    if (span.name.startsWith('chat') || span.kind === 'llm') bucket.chat = span
    const start = Date.parse(span.startTime)
    if (Number.isFinite(start) && (bucket.time === 0 || start < bucket.time)) bucket.time = start
    for (const entry of span.entries) {
      // Only messages inside the resumed scope, and never a prompt section.
      if (!pool.has(entry.ref)) continue
      if (entry.message.role === 'system') {
        systemEntries += 1
        continue
      }
      bucket.born.push(entry.message)
    }
    buckets.set(key, bucket)
  }
  // Span time is the model's own clock, and turns of one trace rise with it; a
  // read whose spans carry no parsable time falls back to the harness's coordinates.
  return { buckets: [...buckets.values()].sort((a, b) => a.time - b.time || a.turn - b.turn || a.step - b.step), systemEntries }
}

/** The assistant a chat span produced, with its advertised calls. */
/**
 * The assistant a chat span produced.
 *
 * A durable assistant message is attributed to the model that wrote it, and a span
 * naming no model route gives the reader nothing to attribute it to, so the route
 * of the conversation is used, and a span that names neither is attributed to a
 * placeholder and counted.
 */
function assistantOf(bucket: Bucket, pool: Map<string, ConversationMessage>, droppedBlocks: Record<string, number>, route: ModelRoute): Assistant | undefined {
  const span = bucket.chat
  if (span === undefined) return undefined
  const message = span.outputRefs.map((ref) => pool.get(ref)).find((found) => found?.role === 'assistant')
  if (message === undefined) return undefined
  const content = blocksOf(message, droppedBlocks)
  const calls = content
    .filter((block) => block.type === 'tool-call')
    .map((block) => ({
      id: ToolCallId(String(block.id ?? '')),
      name: String(block.name ?? ''),
      arguments: typeof block.arguments === 'string' ? block.arguments : '{}',
    }))
    .filter((call) => call.id.length > 0 && call.name.length > 0)
  const usage = span.inputTokens > 0 || span.outputTokens > 0
    ? { inputTokens: span.inputTokens, outputTokens: span.outputTokens, ...(span.cacheReadTokens > 0 ? { cacheReadTokens: span.cacheReadTokens } : {}) }
    : undefined
  const time = Date.parse(span.startTime)
  return {
    message,
    content,
    calls,
    usage,
    model: span.model.length > 0 ? span.model : route.model,
    provider: span.provider.length > 0 ? span.provider : route.provider,
    attributed: span.model.length > 0 && span.provider.length > 0,
    time: Number.isFinite(time) ? time : bucket.time,
  }
}

/**
 * The published parts, in DSH's block shapes.
 *
 * The exporter names a tool call `tool_call` on some providers, and the log
 * carries `tool-call`; a block of a kind the log cannot hold (an image, a file,
 * a plugin payload) becomes a text line naming what is missing, which is shorter
 * than the original and says why.
 */
function blocksOf(message: ConversationMessage, dropped: Record<string, number>): ContentBlock[] {
  const blocks: ContentBlock[] = []
  for (const part of message.content) {
    const block = (typeof part === 'object' && part !== null ? part : {}) as Record<string, unknown>
    const type = String(block.type ?? '')
    if (type === 'text' && typeof block.text === 'string') {
      if (block.text.length > 0) blocks.push({ type: 'text', text: block.text })
      continue
    }
    if (type === 'reasoning') {
      const text = typeof block.text === 'string' ? block.text : typeof block.thinking === 'string' ? block.thinking : ''
      if (text.trim().length > 0) blocks.push({ type: 'reasoning', text })
      continue
    }
    if (type === 'tool_call' || type === 'tool-call') {
      const id = String(block.id ?? block.tool_call_id ?? '')
      const name = String(block.name ?? '')
      const raw = typeof block.arguments === 'string' ? block.arguments : JSON.stringify(block.arguments ?? {})
      if (id.length > 0 && name.length > 0) {
        blocks.push({ type: 'tool-call', id: ToolCallId(id), name, arguments: raw })
        continue
      }
      dropped['unidentified-tool-call'] = (dropped['unidentified-tool-call'] ?? 0) + 1
      blocks.push({ type: 'text', text: `imported conversation: tool call "${name}" carried without an id` })
      continue
    }
    const label = type.length > 0 ? type : 'unknown'
    dropped[label] = (dropped[label] ?? 0) + 1
    blocks.push({ type: 'text', text: `imported conversation: ${label} block not carried by the trace export` })
  }
  return blocks.length > 0 ? blocks : [{ type: 'text', text: '' }]
}

/**
 * The calls one step's results answer.
 *
 * The export publishes a tool entry as `{ role, content }` and nothing else: a
 * `toolCallId` is a field of DSH's `ToolResultMessage`, not of its content, so
 * `messageEntry` never carries one. A result therefore answers the earliest call
 * of its step the export has left unanswered, in the order DSH appended them, and
 * a result the step has no call for is reported as dropped. Pairing is inside one
 * step and never across two, because a `tool/result` stored in a step that did not
 * advertise its call is a corrupt log, not a conversation.
 */
function pairCalls(
  calls: Array<{ id: ToolCallId; name: string; arguments: string }>,
  results: ConversationMessage[],
): { paired: Array<[{ id: ToolCallId; name: string; arguments: string }, ConversationMessage]>; unanswered: Array<{ id: ToolCallId; name: string; arguments: string }>; dropped: number } {
  const free = [...calls]
  const paired: Array<[{ id: ToolCallId; name: string; arguments: string }, ConversationMessage]> = []
  let dropped = 0
  for (const result of results) {
    const published = typeof result.toolCallId === 'string' && result.toolCallId.length > 0 ? ToolCallId(result.toolCallId) : undefined
    const named = published === undefined ? 0 : free.findIndex((call) => call.id === published)
    const call = free.splice(Math.max(0, named), 1)[0]
    if (call === undefined) {
      dropped += 1
      continue
    }
    paired.push([call, result])
  }
  return { paired, unanswered: free, dropped }
}

/** Whether published content says anything at all: an empty message joins no context. */
function carriedText(content: ContentBlock[]): boolean {
  return content.some((block) => {
    if (block.type === 'tool-call') return true
    if (block.type === 'text' || block.type === 'reasoning') return block.text.trim().length > 0
    return true
  })
}

/** The log writer: contiguous seqs, and turn and step counters that only go up. */
class LogWriter {
  readonly events: SessionEvent[] = []
  stepsOpened = 0
  /** Phoenix's numbers are 0-based and repeat across traces; the log's start at 1. */
  private phoenixTurn = 0
  private phoenixStep = 0
  private v4Turn = 0
  private v4Step = 0
  private turnOpen = false
  private stepOpenState = false
  private clock: number

  constructor(createdAt: number) {
    this.clock = createdAt
  }

  /** Open the Phoenix turn, when it is a new one; the log numbers turns from 1. */
  openTurn(turn: number, closeTurn: () => void): void {
    if (this.turnOpen && turn === this.phoenixTurn) return
    closeTurn()
    this.phoenixTurn = turn
    this.v4Turn += 1
    this.v4Step = 0
    this.push('turn/start', { turn: this.v4Turn })
    this.turnOpen = true
  }

  /** Open the Phoenix step of the open turn; a step is one model call and its tools. */
  openStep(step: number, closeStep: () => void): void {
    if (this.stepOpen && step === this.phoenixStep) return
    if (this.stepOpen) closeStep()
    this.phoenixStep = step
    this.v4Step += 1
    this.stepsOpened += 1
    this.push('step/start', { turn: this.v4Turn, step: this.v4Step })
    this.stepOpenState = true
  }

  closeStep(): void {
    if (!this.stepOpen) return
    this.push('step/end', { turn: this.v4Turn, step: this.v4Step })
    this.stepOpenState = false
  }

  closeTurn(): void {
    if (!this.turnOpen) return
    this.push('turn/end', { turn: this.v4Turn, reason: { kind: 'completed' } })
    this.turnOpen = false
  }

  /** Whether a step is open, so results can be placed in the step that advertised their calls. */
  get stepOpen(): boolean {
    return this.stepOpenState
  }

  /** The Phoenix turn of the open turn, so a result is only paired inside its own turn. */
  get turnKey(): number {
    return this.turnOpen ? this.phoenixTurn : -1
  }

  /** The seq the next appended event will be stored at. */
  get nextSeq(): number {
    return this.events.length
  }

  append(event: SessionEvent): void {
    this.events.push({ ...event, seq: SessionSeq(this.events.length), time: this.nextTime(event.time) } as SessionEvent)
  }

  get turnNumber(): number {
    return this.v4Turn
  }

  get stepNumber(): number {
    return this.v4Step
  }

  /** Times keep the conversation's own clock, and a stamped log is monotonic. */
  private nextTime(preferred: number): number {
    const time = Math.max(this.clock + 1, Number.isFinite(preferred) ? preferred : this.clock + 1)
    this.clock = time
    return time
  }

  private push<K extends SessionEvent['type']>(type: K, data: unknown): void {
    this.append({ type, seq: SessionSeq(0), time: 0, data } as SessionEvent)
  }
}

/** A prompt section is never rebuilt: the harness has its own prompt for the resumed session. */
function userEvent(turn: number, step: number, content: ContentBlock[]): SessionEvent {
  return {
    type: 'user/message',
    seq: SessionSeq(0),
    time: 0,
    surfaceOp: 'append',
    data: { id: MessageId(`imported-user-${randomToken()}`), role: 'user', content, source: { kind: 'user' } },
  } as SessionEvent
}

function assistantEvent(turn: number, step: number, assistant: Assistant): SessionEvent {
  return {
    type: 'assistant/message',
    seq: SessionSeq(0),
    time: 0,
    surfaceOp: 'append',
    data: {
      turn,
      step,
      stream: streamOf(assistant.content, assistant.usage),
      ...(assistant.usage === undefined ? {} : { usage: assistant.usage }),
      message: {
        id: MessageId(`imported-assistant-${randomToken()}`),
        role: 'assistant',
        content: assistant.content,
        source: { kind: 'model', provider: assistant.provider, model: assistant.model },
      },
    },
  } as SessionEvent
}

function toolCallEvent(turn: number, step: number, call: { id: string; name: string; arguments: string }): SessionEvent {
  return {
    type: 'tool/call',
    seq: SessionSeq(0),
    time: 0,
    data: { turn, step, callId: call.id, name: call.name, arguments: call.arguments },
  } as SessionEvent
}

function toolResultEvent(turn: number, step: number, call: { id: ToolCallId; name: string }, content: ContentBlock[], truncated: boolean): SessionEvent {
  return {
    type: 'tool/result',
    seq: SessionSeq(0),
    time: 0,
    surfaceOp: 'append',
    data: {
      turn,
      step,
      message: {
        id: MessageId(`imported-tool-${randomToken()}`),
        role: 'tool',
        content,
        source: { kind: 'tool', callId: call.id },
        toolCallId: call.id,
        isError: false,
      },
      ...(truncated ? { meta: { imported: 'truncated by the export content cap' } } : {}),
    },
  } as SessionEvent
}

/**
 * DSH's own repair for a call the export carries no result for.
 *
 * The exporter publishes each result once, keyed by a hash of its content, so a
 * repeated identical result arrives at one step and the others advertise a call
 * with no answer. DSH's crash recovery already names that shape, so the resumed
 * session reads it as an unfinished call rather than as a corrupt log.
 */
function toolNotStartedEvent(turn: number, step: number, callId: ToolCallId, seq: number): SessionEvent {
  return {
    type: 'tool/result',
    seq: SessionSeq(0),
    time: 0,
    surfaceOp: 'append',
    data: {
      turn,
      step,
      error: { name: 'ToolNotStartedError', code: 'TOOL_NOT_STARTED', reason: 'The trace export carries no result for this call.' },
      message: {
        id: MessageId(`interrupted-tool-result-${callId}-${String(seq)}`),
        role: 'tool',
        content: [{ type: 'text', text: 'The tool call was interrupted before the Harness recorded it as started. Retry it if it is still needed.' }],
        source: { kind: 'tool', callId },
        toolCallId: callId,
        isError: true,
      },
    },
  } as SessionEvent
}

/**
 * The compact stream record list for one assistant message.
 *
 * One run per content block, each carrying the block's whole text as a single
 * delta: `BlockAssembler` concatenates a run's fragments, so the stream
 * reassembles to exactly the content the message carries, and every reader that
 * inspects the stream (first token, visible text) sees one real member.
 */
function streamOf(content: ContentBlock[], usage: TokenUsage | undefined): AssistantStreamRecord[] {
  const records: AssistantStreamRecord[] = []
  content.forEach((block, index) => {
    if (block.type === 'reasoning') {
      records.push({ type: 'reasoning-chunks', time0: 0, index, dt: [], texts: [block.text] })
      return
    }
    if (block.type === 'text') {
      records.push({ type: 'text-chunks', time0: 0, index, dt: [], texts: [block.text] })
      return
    }
    if (block.type === 'tool-call') {
      records.push({
        type: 'tool-call-chunks',
        time0: 0,
        index,
        dt: [],
        id: block.id,
        ...(typeof block.name === 'string' ? { name: block.name } : {}),
        args: [block.arguments],
      })
    }
  })
  if (usage !== undefined) records.push({ type: 'chunk', time: 0, chunk: { type: 'usage', usage } })
  return records
}

/** A short random suffix, so ids of the same conversation never collide across imports. */
function randomToken(): string {
  return Math.random().toString(36).slice(2, 10)
}

/** One line saying what an import carried, and what it could not. */
export function describeImport(stats: ImportStats): string {
  const counts = [
    `steps: ${String(stats.steps)}`,
    `messages: ${String(stats.userMessages)} user, ${String(stats.assistantMessages)} assistant, ${String(stats.toolResults)} results`,
    `calls: ${String(stats.toolCalls)}`,
  ]
  if (stats.repairedCalls > 0) counts.push(`repaired calls: ${String(stats.repairedCalls)}`)
  if (stats.droppedResults > 0) counts.push(`results with no call: ${String(stats.droppedResults)}`)
  if (stats.truncatedEntries > 0) counts.push(`truncated entries: ${String(stats.truncatedEntries)}`)
  if (stats.droppedSystemEntries > 0) counts.push(`prompt sections not carried: ${String(stats.droppedSystemEntries)}`)
  const blocks = Object.entries(stats.droppedBlocks).map(([type, count]) => `${type}=${String(count)}`).join(' ')
  if (blocks.length > 0) counts.push(`blocks dropped: ${blocks}`)
  if (stats.unattributedAssistants > 0) counts.push(`assistant messages with no model route: ${String(stats.unattributedAssistants)}`)
  if (stats.compactionIndex >= 0) counts.push(`context starts at compaction ${String(stats.compactionIndex)}`)
  if (stats.trims > 0) counts.push(`tool results shortened in place: ${String(stats.trims)}, every message kept`)
  return [...counts, ...stats.shortfalls].join('\n')
}
