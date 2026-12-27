import type { ConversationSummary } from './conversation-rows.js'
import { stripInjected } from './phoenix-reconstruct.js'
import type { PhoenixSpanRecord } from './phoenix-reconstruct.js'

/**
 * Conversation rows, read from Phoenix.
 *
 * The picker shows one row per conversation, and Phoenix answers what a row needs
 * in one request: `Project.sessions` gives the id, the span of time and the trace
 * count, and each session's oldest trace. A title is not answered by a session,
 * because the harness publishes message bodies in span attributes rather than the
 * OpenInference `input` fields, so a title is read from that oldest trace's
 * earliest user message, one narrow request per row the panel shows first.
 *
 * @module
 */

/** One conversation as Phoenix lists it. */
export interface SessionEntry {
  conversationId: string
  firstSeen: string
  lastSeen: string
  traceCount: number
  firstTraceId: string
}

/** A page of conversations, newest first, older than `before` when it is given. */
export function sessionsPageQuery(project: string, first: number, before?: string): string {
  const name = JSON.stringify(project)
  const range = before === undefined ? '' : `, timeRange: { end: ${JSON.stringify(before)} }`
  return `{ getProjectByName(name: ${name}) { sessions(first: ${String(first)}${range}, sort: { col: endTime, dir: desc }) { edges { node { sessionId startTime endTime numTraces traces(first: 1) { edges { node { traceId } } } } } } } }`
}

/** The conversations one GraphQL answer lists, newest first. */
export function sessionRowsOf(data: unknown): SessionEntry[] {
  // A Phoenix answer keeps its envelope: the payload sits under `data`.
  const edges = (data as Record<string, any>)?.data?.getProjectByName?.sessions?.edges
  if (!Array.isArray(edges)) return []
  return edges.flatMap((edge: any) => {
    const node = edge?.node
    const sessionId = typeof node?.sessionId === 'string' ? node.sessionId : ''
    if (sessionId.length === 0) return []
    const traceId = node?.traces?.edges?.[0]?.node?.traceId
    return [{
      conversationId: sessionId,
      firstSeen: String(node?.startTime ?? ''),
      lastSeen: String(node?.endTime ?? ''),
      traceCount: Number(node?.numTraces ?? 0),
      firstTraceId: typeof traceId === 'string' ? traceId : '',
    }]
  })
}

/**
 * The first prompt of a conversation, from the spans of its oldest trace.
 *
 * The earliest user message names what the conversation was about. Context the
 * harness injects into user messages is stripped, because the chat never showed it.
 */
export function firstPromptOf(spans: PhoenixSpanRecord[]): string {
  const ordered = spans.slice().sort((a, b) => a.startTime.localeCompare(b.startTime) || a.turn - b.turn || a.step - b.step)
  for (const span of ordered) {
    for (const entry of span.entries) {
      if (entry.message.role !== 'user') continue
      const text = stripInjected(entry.message.content
        .map((part) => {
          const record = part as Record<string, unknown>
          return record?.type === 'text' && typeof record.text === 'string' ? record.text : ''
        })
        .join(' '))
      if (text.length > 0) return text.replace(/\s+/g, ' ')
    }
  }
  return ''
}

/** The model a conversation ran on, from the newest span that names one. */
export function modelOf(spans: PhoenixSpanRecord[]): string {
  const named = spans.filter((span) => span.model.length > 0).pop()
  return named?.model ?? ''
}

/**
 * The context size of each conversation on a page, in one request.
 *
 * The number a row wants is the prompt of the conversation's last model call: that
 * call was given the context as of the last compaction, which is what a load
 * continues from. Phoenix counts it as `Span.tokenCountPrompt`, which is the
 * `gen_ai.usage.input_tokens` the harness published.
 *
 * A conversation is not a filterable field on a span, and a span connection has no
 * backward page and no sort under `Trace.spans`, so the read goes the other way: a
 * project-wide spans connection, sorted newest first, restricted by a *trace* filter
 * on the session id the harness publishes as `attributes["session.id"]`.
 *
 * Every conversation gets its own alias, so the page is one round trip. Four spans
 * is the depth asked for because an abandoned call reports no usage: the newest
 * spans of a conversation can be zeros, and the reader wants the newest one that
 * counted something.
 */
export function contextTokensQuery(project: string, conversationIds: readonly string[], perConversation = 4): string {
  const fields = conversationIds.map((conversationId, index) =>
    `  ${aliasOf(index)}: spans(first: ${String(perConversation)}, sort: { col: startTime, dir: desc }, traceFilterCondition: ${JSON.stringify(`attributes["session.id"] == ${JSON.stringify(conversationId)}`)}, filterCondition: "span_kind == \\"LLM\\"") { edges { node { startTime tokenCountPrompt } } }`)
  return `query HelixContextTokens {\n  getProjectByName(name: ${JSON.stringify(project)}) {\n${fields.join('\n')}\n  }\n}`
}

/**
 * The context size of each conversation, from the answer to `contextTokensQuery`.
 *
 * A conversation is read at the newest span that counted tokens, and is left out
 * when every span it answers has none, because a row with a made-up size is worse
 * than a row with no size.
 */
export function contextTokensOf(data: unknown, conversationIds: readonly string[]): Map<string, number> {
  const project = (data as Record<string, any>)?.data?.getProjectByName
  const tokens = new Map<string, number>()
  conversationIds.forEach((conversationId, index) => {
    const edges = project?.[aliasOf(index)]?.edges
    if (!Array.isArray(edges)) return
    for (const edge of edges) {
      const prompt = Number(edge?.node?.tokenCountPrompt ?? 0)
      if (!Number.isFinite(prompt) || prompt <= 0) continue
      tokens.set(conversationId, Math.round(prompt))
      return
    }
  })
  return tokens
}

/**
 * The alias one conversation's read answers under.
 *
 * A GraphQL name may not start with a digit and may not repeat, so the alias is
 * spelled from the position in the page and the id lives in the filter instead.
 */
function aliasOf(index: number): string {
  return `helixContext${String(index)}`
}

/**
 * Picker rows from Phoenix conversations.
 *
 * A title is taken in order: a name the user gave the conversation, the first
 * prompt of its oldest trace, then a short stand-in for its id. Pinning is the
 * user's, and the picker sorts pinned rows to the top.
 */
export function conversationRows(
  sessions: SessionEntry[],
  options: {
    project: string
    titles?: Map<string, string>
    prompts?: Map<string, string>
    models?: Map<string, string>
    /** Context size of each conversation, from `contextTokensOf`. */
    tokens?: Map<string, number>
    pins?: Map<string, boolean>
  },
): ConversationSummary[] {
  return sessions.map((session) => {
    const override = options.titles?.get(session.conversationId)
    const prompt = options.prompts?.get(session.conversationId)
    const model = options.models?.get(session.conversationId)
    const tokens = options.tokens?.get(session.conversationId)
    return {
      conversationId: session.conversationId,
      firstSeen: session.firstSeen,
      lastSeen: session.lastSeen,
      traceCount: session.traceCount,
      ...(model === undefined || model.length === 0 ? {} : { model }),
      ...(tokens === undefined ? {} : { contextTokens: tokens }),
      firstTraceId: session.firstTraceId,
      title: override ?? prompt ?? `Session ${session.conversationId.slice(0, 8)}`,
      titleSource: override !== undefined ? 'override' : prompt !== undefined ? 'trace' : 'id',
      project: options.project,
      pinned: options.pins?.get(session.conversationId) === true,
    }
  })
}
