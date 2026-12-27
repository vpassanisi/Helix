import { surfaceOf } from './phoenix-surface.js'

/**
 * The conversation a Phoenix trace set describes.
 *
 * The Helix tracing plugin publishes each message once, at the span where it is
 * born, in `dsh.messages.entries`, a JSON map of ref id to message. Every chat
 * span names the refs its provider call sent: `dsh.refs.input.list` for messages
 * new to that call and `dsh.refs.output.list` for the previous output the
 * provider echoes back. The same list is written packed to base64url — always on
 * a checkpoint in that encoding, on a long delta in hex — and is unpacked here by
 * the ref length `dsh.refs.algorithm` names, so an ordered surface survives either
 * spelling. A span with `dsh.resync.checkpoint` true carries the
 * whole context, at a session start, a compaction, or a repair, so the surface is
 * adopted there and grows by the deltas after it. `dsh.context.root` and
 * `dsh.context.prev_root` chain the spans, and `gen_ai.usage.input_tokens` is the
 * size of the surface as the server counted it.
 *
 * @module
 */

/** One message as the plugin published it. */
export interface ConversationMessage {
  ref: string
  role: string
  /** Which compaction turn this message belongs to, when it is part of one. */
  compaction?: number
  /** What that turn did: a compaction replaced the history, a trim shortened bodies in place. */
  compactionKind?: 'summary' | 'prune'
  name?: string
  content: unknown[]
  truncated: boolean
  toolCallId?: string
}

/** One span, read out of a Phoenix node. */
export interface PhoenixSpanRecord {
  traceId: string
  spanId: string
  parentId: string
  name: string
  kind: string
  startTime: string
  turn: number
  step: number
  entries: Array<{ ref: string; message: ConversationMessage }>
  inputRefs: string[]
  /** `dsh.refs.input.truncated`: the exporter dropped the oldest refs to fit its content cap. */
  inputRefsTruncated: boolean
  outputRefs: string[]
  root: string
  prevRoot: string
  checkpoint: boolean
  resyncReason: string
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  model: string
  provider: string
  outputMessages: string
}

/** What a reconstruction saw, so a report can say how much of it is real. */
export interface ReconstructionStats {
  spans: number
  chatSpans: number
  pooled: number
  unresolved: number
  unresolvedRefs: string[]
  truncatedEntries: number
  checkpoints: number
  lastCheckpointReason: string
  /** Messages the chat can show, the whole conversation as far as it was exported. */
  display: number
  /** Messages the provider was last shown, which begin at the last compaction. */
  context: number
  /** Where in the history the last compaction summary starts, -1 when there is none. */
  compactionIndex: number
  /** How many compaction resyncs the spans show. */
  compactions: number
  /** How many times DSH shortened tool results in place, which costs no messages. */
  trims: number
  /** Refs the last model call was given, whether or not their bodies survived. */
  surfaceRefs: number
  /** Refs of that surface whose body no span published. */
  surfaceMissing: number
  /** Checkpoints whose ref list the exporter head-trimmed. */
  headTrimmed: number
  /** Messages hidden behind compaction markers. */
  collapsed: number
  /** Every `dsh.resync.reason` seen, with how many spans carried it. */
  resyncReasons: string
  lastInputTokens: number
  rootChainOk: boolean
  /** Spans Phoenix handed over out of chronological order, which the read sorts out. */
  outOfOrder: number
}

/**
 * The lines that say how big the loaded context is, and what is missing from it.
 *
 * The size is the prompt of the last model call the export carries, counted by the
 * provider. The messages are the list that call was given: it begins at the last
 * compaction, and a tool-result trim leaves it alone, so the number is what a
 * resumed session starts from. The chat count sits beside it because the chat shows
 * every message the conversation ever had, and the two are not the same number.
 *
 * An export with no usage on its last call answers no size, and the lines say so
 * rather than showing zero.
 */
export function describeContext(stats: ReconstructionStats): string {
  const counted = stats.lastInputTokens > 0
    ? `${stats.lastInputTokens.toLocaleString('en-US')} tokens as the last model call was given it`
    : 'no token count in the export'
  const where = stats.compactionIndex >= 0 ? `from compaction ${String(stats.compactionIndex)}` : 'the whole conversation'
  const lines = [`context: ${counted}, ${String(stats.context)} message${stats.context === 1 ? '' : 's'} ${where}, of ${stats.display.toLocaleString('en-US')} the chat shows`]
  if (stats.trims > 0) lines.push(`tool results trimmed: ${String(stats.trims)} in place, every message kept`)
  if (stats.surfaceMissing > 0) {
    lines.push(`context gaps: ${String(stats.surfaceMissing)} message${stats.surfaceMissing === 1 ? '' : 's'} the provider was given and the export left no body for`)
  }
  if (stats.headTrimmed > 0) lines.push(`ref lists the exporter cut: ${String(stats.headTrimmed)}`)
  return lines.join('\n')
}

/** Read one Phoenix span node into a record. */
export function spanRecord(traceId: string, node: Record<string, unknown>): PhoenixSpanRecord {
  const attributes = parseObject(node.attributes)
  const dsh = parseObject(attributes.dsh)
  const messages = parseObject(dsh.messages)
  const refs = parseObject(dsh.refs)
  const context = parseObject(dsh.context)
  const resync = parseObject(dsh.resync)
  const genAi = parseObject(attributes.gen_ai)
  const usage = parseObject(genAi.usage)
  const request = parseObject(genAi.request)
  const provider = parseObject(genAi.provider)
  const output = parseObject(genAi.output)
  const gen = genAi as Record<string, unknown>
  return {
    traceId,
    spanId: String(node.spanId ?? ''),
    parentId: String(node.parentId ?? ''),
    name: String(node.name ?? ''),
    kind: String(node.spanKind ?? ''),
    startTime: String(node.startTime ?? ''),
    turn: numberOr(dsh.turn, 0),
    step: numberOr(dsh.step, 0),
    entries: entriesOf(messages.entries),
    inputRefs: refsOf(refs.input, refHashLengthOf(dsh, refs)),
    inputRefsTruncated: parseObject(refs.input).truncated === true,
    outputRefs: refsOf(refs.output, refHashLengthOf(dsh, refs)),
    root: String(context.root ?? ''),
    prevRoot: String(context.prev_root ?? ''),
    checkpoint: resync.checkpoint === true,
    resyncReason: String(resync.reason ?? ''),
    inputTokens: numberOr(usage.input_tokens, 0),
    outputTokens: numberOr(usage.output_tokens, 0),
    cacheReadTokens: numberOr(parseObject(usage.cache_read).input_tokens, 0),
    model: String(request.model ?? gen.model ?? ''),
    provider: String(provider.name ?? ''),
    outputMessages: typeof output.messages === 'string' ? output.messages : '',
  }
}

/**
 * The two message lists a set of spans describes.
 *
 * `messages` is the whole conversation in first-seen order, what the chat shows.
 * `context` is the surface the last provider call was shown, which starts at the
 * last compaction, and is what a seeded session continues from. Spans are read in
 * model order, by start time: pooled entries are whole message bodies, the surface
 * is the ids the provider saw, adopted whole at a checkpoint and grown by each
 * span's new inputs and echoed outputs. Refs with no entry anywhere are counted,
 * not invented.
 */
export function reconstruct(spans: PhoenixSpanRecord[]): { messages: ConversationMessage[]; context: ConversationMessage[]; stats: ReconstructionStats } {
  const pool = new Map<string, ConversationMessage>()
  for (const span of spans) {
    for (const entry of span.entries) if (!pool.has(entry.ref)) pool.set(entry.ref, entry.message)
  }

  const chatList = spans.filter((span) => span.kind === 'llm' || /^chat\b/i.test(span.name))
  // Phoenix hands spans over in no useful order: a turn counter repeats across
  // traces, so the model order is the span's own start time.
  const chat = chatList.slice().sort((a, b) => a.startTime.localeCompare(b.startTime) || a.turn - b.turn || a.step - b.step)

  let unresolved = 0
  const unresolvedRefs: string[] = []
  let checkpoints = 0
  let lastCheckpointReason = ''
  let outOfOrder = 0
  for (let index = 1; index < chatList.length; index += 1) {
    if (chatList[index].startTime < chatList[index - 1].startTime) outOfOrder += 1
  }
  let previousRoot = ''
  let rootChainOk = true

  const display: string[] = []
  const displaySeen = new Set<string>()
  /** Every message ever mentioned, in first-seen order: what the chat shows. */
  const show = (ids: string[]): void => {
    for (const id of ids) {
      if (displaySeen.has(id)) continue
      displaySeen.add(id)
      if (!pool.has(id)) {
        unresolved += 1
        if (unresolvedRefs.length < 12) unresolvedRefs.push(id)
        continue
      }
      display.push(id)
    }
  }

  const reasons = new Map<string, number>()
  for (const span of chat) {
    if (span.root !== '' && previousRoot !== '' && span.prevRoot !== '' && span.prevRoot !== previousRoot) rootChainOk = false
    if (span.root !== '') previousRoot = span.root
    show([...span.inputRefs, ...span.outputRefs, ...span.entries.map((entry) => entry.ref)])
    if (span.resyncReason !== '') reasons.set(span.resyncReason, (reasons.get(span.resyncReason) ?? 0) + 1)
    if (span.checkpoint) {
      checkpoints += 1
      lastCheckpointReason = span.resyncReason
    }
  }
  const resyncReasons = [...reasons.entries()].sort((a, b) => b[1] - a[1]).map(([reason, count]) => `${reason}=${String(count)}`).join(' ')

  // The provider's own list is the context: a load continues where the last call
  // left off, and that is the surface, not a guess from a resync label.
  const surface = surfaceOf(chat, pool)

  // A trim rewrote a body in place, so the ref the surface left out is a stale copy
  // of a message the chat already shows at the trim. The stale copy gives its place
  // to the body the provider last read: a message trimmed is not a message twice.
  const stale = new Map<string, string>()
  for (const point of surface.points) for (const pair of point.rewritten) stale.set(pair.before, pair.after)
  const union = new Set(display)
  const shown = display.filter((ref) => {
    const after = stale.get(ref)
    return after === undefined || !union.has(after)
  })

  // A trim keeps every message, so the context starts where the last compaction
  // summary entered the surface. A surface with no compaction is the whole context.
  let compactionIndex = -1
  for (const point of surface.points) {
    if (point.kind !== 'compaction') continue
    const first = point.added.find((ref) => pool.has(ref))
    if (first === undefined) continue
    compactionIndex = Math.max(compactionIndex, shown.indexOf(first))
  }
  const context = surface.refs.filter((ref) => pool.has(ref))
  const last = chat.length > 0 ? chat[chat.length - 1] : undefined

  const of = (refs: string[]): ConversationMessage[] => refs.flatMap((ref) => {
    const message = pool.get(ref)
    return message === undefined ? [] : [{ ...message, ref }]
  })

  // A compaction summary and a trimmed tool result are chat markers, not text: the
  // summary stands in for turns the chat no longer reads, and a trim names the
  // shortening that happened to a result the chat shows in its shortened form.
  const groupOf = new Map<string, number>()
  const kindOf = new Map<string, 'summary' | 'prune'>()
  let collapsed = 0
  for (const point of surface.points) {
    const marker = point.kind === 'compaction'
      ? point.added.find((ref) => pool.has(ref))
      : point.rewritten.map((pair) => pair.after).find((ref) => pool.has(ref))
    if (marker === undefined) continue
    groupOf.set(marker, groupOf.size)
    kindOf.set(marker, point.kind === 'compaction' ? 'summary' : 'prune')
    collapsed += 1
  }
  const tag = (list: ConversationMessage[]): ConversationMessage[] => list.map((message) => {
    const group = groupOf.get(message.ref)
    return group === undefined ? message : { ...message, compaction: group, compactionKind: kindOf.get(message.ref) ?? 'summary' }
  })

  const messages = tag(of(shown))
  const seeded = tag(of(context))
  const truncatedEntries = seeded.filter((message) => message.truncated).length

  return {
    messages,
    context: seeded,
    stats: {
      spans: spans.length,
      chatSpans: chat.length,
      pooled: pool.size,
      unresolved,
      unresolvedRefs,
      truncatedEntries,
      checkpoints,
      lastCheckpointReason,
      display: display.length,
      context: seeded.length,
      lastInputTokens: last?.inputTokens ?? 0,
      compactionIndex,
      compactions: surface.compactions,
      trims: surface.trims,
      surfaceRefs: surface.refs.length,
      surfaceMissing: surface.missing.length,
      headTrimmed: surface.headTrimmed,
      collapsed,
      resyncReasons,
      rootChainOk,
      outOfOrder,
    },
  }
}

/** Tool results are shortened in the chat; the session keeps the full text. */
const TOOL_TEXT_LIMIT = 2_000
/** The chat is not fed an unbounded number of rows. */
const TRANSCRIPT_ROW_LIMIT = 600

/**
 * One row of the restored chat, in the shape the transcript renders.
 *
 * A tool call and its result carry the same `callId`, which is what joins them
 * into one card, and a `reasoning` row is a Thinking block, so a restored
 * conversation reads like a live one instead of a wall of text.
 */
export interface TranscriptRow {
  role: 'user' | 'assistant' | 'reasoning' | 'tool' | 'compaction'
  /** The chat shows a compaction turn as its marker, not as its text. */
  kind?: 'summary' | 'prune'
  text?: string
  callId?: string
  name?: string
  arguments?: string
  result?: string
  error?: string
}

/**
 * The restored chat, in the order it happened.
 *
 * A message's parts keep their kinds: a text part is a chat row, a reasoning part
 * is a Thinking row, a tool call is a tool card, and a tool message fills the
 * result of the card it answers, matched by call id and otherwise taken in order.
 * The harness injects context into user messages, and the chat never showed that,
 * so injected blocks come out of user rows.
 */
export function transcriptOf(messages: ConversationMessage[]): TranscriptRow[] {
  const rows: TranscriptRow[] = []
  const openCalls: TranscriptRow[] = []
  const shownCompactions = new Set<number>()
  for (const message of messages) {
    if (message.role === 'system') continue
    if (typeof message.compaction === 'number') {
      if (!shownCompactions.has(message.compaction)) {
        shownCompactions.add(message.compaction)
        rows.push({ role: 'compaction', kind: message.compactionKind ?? 'summary' })
      }
      continue
    }
    if (message.role === 'tool') {
      const text = textOf(message.content)
      const callId = typeof message.toolCallId === 'string' ? message.toolCallId : ''
      const card = callId.length > 0 ? rows.find((row) => row.role === 'tool' && row.callId === callId) : openCalls.shift()
      const result = shorten(text, TOOL_TEXT_LIMIT)
      if (card === undefined) rows.push({ role: 'tool', name: message.name ?? 'tool', callId: `orphan-${String(rows.length)}`, result })
      else card.result = result
      continue
    }
    for (const part of message.content) {
      const record = part as Record<string, unknown>
      const type = String(record?.type ?? '')
      if (type === 'text' && typeof record.text === 'string') {
        const text = message.role === 'user' ? stripInjected(record.text) : record.text.trim()
        if (text.length > 0) rows.push({ role: message.role === 'user' ? 'user' : 'assistant', text })
      } else if (type === 'reasoning') {
        const thinking = typeof record.text === 'string' ? record.text : typeof record.thinking === 'string' ? record.thinking : ''
        if (thinking.trim().length > 0) rows.push({ role: 'reasoning', text: shorten(thinking.trim(), 1_500) })
      } else if (type === 'tool-call' || type === 'tool_call') {
        const row: TranscriptRow = {
          role: 'tool',
          callId: String(record.id ?? record.tool_call_id ?? `call-${String(rows.length)}`),
          name: String(record.name ?? 'tool'),
          arguments: typeof record.arguments === 'string' ? record.arguments : JSON.stringify(record.arguments ?? {}),
        }
        rows.push(row)
        openCalls.push(row)
      }
    }
  }
  return rows.slice(-TRANSCRIPT_ROW_LIMIT)
}

/** Text the harness injected, not the user typed: reminders, skills, runtime snapshots. */
export function stripInjected(text: string): string {
  return text
    .replace(/<(system-reminder|skill_content|compacted-summary)[^>]*>[\s\S]*?<\/\1>/g, ' ')
    .replace(/^Current runtime context\.[\s\S]*?Approval policy:[^\n]*\n?/m, ' ')
    .trim()
}

function textOf(content: ConversationMessage['content']): string {
  return content
    .map((part) => {
      const record = part as Record<string, unknown>
      return record?.type === 'text' && typeof record.text === 'string' ? record.text : ''
    })
    .filter((part) => part.length > 0)
    .join('\n')
    .trim()
}

function shorten(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}
… shortened in the chat` : text
}

function entriesOf(raw: unknown): Array<{ ref: string; message: ConversationMessage }> {
  const map = parseObject(raw)
  return Object.entries(map).map(([ref, value]) => {
    const record = parseObject(value)
    const content = Array.isArray(record.content) ? record.content : typeof record.content === 'string' ? [{ type: 'text', text: record.content }] : []
    return {
      ref,
      message: {
        ref,
        role: String(record.role ?? 'user'),
        name: typeof record.name === 'string' ? record.name : undefined,
        content,
        truncated: record.truncated === true,
        toolCallId: typeof record.toolCallId === 'string' ? record.toolCallId : undefined,
      },
    }
  })
}

/**
 * The ordered refs one side of a span names. The exporter spells a list two ways: an
 * array of hex ids, and the same list packed to base64url, which is what
 * `refEncoding: base64url` writes on a checkpoint and what a long delta packs in hex mode.
 * Both are read: a checkpoint whose list is only packed still hands over its full surface.
 */
function refsOf(side: unknown, hashLength: number): string[] {
  const record = parseObject(side)
  if (Array.isArray(record.list)) return record.list.map((ref) => String(ref))
  return unpackRefs(String(record.packed ?? ''), hashLength)
}

/**
 * Inverse of the exporter's `packRefs`: a whole ref per `hashLength` hex characters.
 * A list of the wrong length is a truncated attribute, read as no list. Decoded with
 * `atob`, a global in every runtime that loads this module — the extension host, the
 * runtime the plugin runs in, and the webview.
 */
function unpackRefs(packed: string, hashLength: number): string[] {
  if (packed === '') return []
  const base64 = packed.replace(/-/g, '+').replace(/_/g, '/')
  let hex = ''
  try {
    const bytes = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4))
    for (let index = 0; index < bytes.length; index += 1) hex += bytes.charCodeAt(index).toString(16).padStart(2, '0')
  } catch {
    return []
  }
  if (hex.length === 0 || hex.length % hashLength !== 0) return []
  const refs: string[] = []
  for (let offset = 0; offset < hex.length; offset += hashLength) refs.push(hex.slice(offset, offset + hashLength))
  return refs
}

/** Hex characters per ref, as the span labels them: `dsh.refs.algorithm: sha256-12` is twelve. */
function refHashLengthOf(dsh: Record<string, unknown>, refs: Record<string, unknown>): number {
  const labelled = /^sha256-(\d+)$/.exec(String(refs.algorithm ?? ''))
  const chars = labelled ? Number(labelled[1]) : numberOr(dsh.ref_hash_length, 0)
  return chars >= 2 && chars <= 64 ? chars : 12
}

function parseObject(value: unknown): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value) as unknown
      return typeof parsed === 'object' && parsed !== null ? parsed as Record<string, unknown> : {}
    } catch {
      return {}
    }
  }
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}
