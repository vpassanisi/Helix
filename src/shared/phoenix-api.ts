import { spanRecord, type PhoenixSpanRecord } from './phoenix-reconstruct.js'

/**
 * The Phoenix reads a conversation reconstruction uses.
 *
 * Phoenix answers GraphQL at `/graphql`, keeps every OTLP attribute of a span in
 * the JSON string on `Span.attributes`, lists sessions whose `sessionId` is the
 * DSH session id, and takes filters as a String scalar in its own language, where
 * `==` with a double-quoted string is the spelling it parses. A conversation
 * spans many traces, so a read walks project → session → traces → spans.
 *
 * @module
 */

/** One Phoenix GraphQL call, with its outcome kept for a report. */
export interface PhoenixCall {
  label: string
  query: string
  ok: boolean
  status: number
  edges: number
  error: string
  /** The parsed GraphQL answer, so a caller can read the fields it asked for. */
  data: unknown
}

/**
 * The Phoenix URL the user named, as a GraphQL endpoint.
 *
 * A pasted URL is usually a host root, a UI address, or the GraphQL path. Only
 * the last needs no change, so the path is added when it is missing, and
 * something that is not a URL is treated as no answer at all.
 */
export function namedPhoenixEndpoint(url: string): string {
  const trimmed = url.trim()
  if (trimmed.length === 0) return ''
  try {
    const parsed = new URL(trimmed)
    // `localhost:6006` parses as a scheme, so only http and https count as an address.
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return ''
    if (/^\/graphql\/?$/.test(parsed.pathname)) return trimmed
    return `${trimmed.replace(/\/+$/, '')}/graphql`
  } catch {
    return ''
  }
}

/**
 * The GraphQL endpoints to try for one OTLP destination.
 *
 * Phoenix's collector port is not its web server: an OTLP gRPC URL on 4317 lives
 * beside a UI on 6006, and the gRPC URL carries no path to derive a UI port from.
 * So the probe names the host, puts the default UI port first, keeps the
 * collector port last, and asks each one GraphQL until one answers.
 */
export function phoenixGraphQLCandidates(otlpUrl: string): string[] {
  const url = new URL(otlpUrl.trim())
  const scheme = url.protocol === 'https:' ? 'https:' : 'http:'
  const host = url.hostname
  if (host.length === 0) return []
  const otlpPort = Number(url.port)
  const ports: number[] = []
  for (const port of [6006, otlpPort, 6007, 6008]) {
    if (Number.isInteger(port) && port > 0 && port < 65_536 && !ports.includes(port)) ports.push(port)
  }
  return ports.map((port) => `${scheme}//${host}:${String(port)}/graphql`)
}

/** A call that only asks whether one endpoint answers GraphQL at all. */
export const GRAPHQL_PING_QUERY = 'query HelixPing { __schema { queryType { name } } }'

/** The projects Phoenix holds, so a project is read from the destination, not guessed. */
export function projectProbeQuery(): string {
  return 'query HelixProjects { projects(first: 20) { edges { node { name description } } } }'
}

/**
 * The traces of this project's sessions, as `sessionId` and `traceId` pairs.
 *
 * The read has one page, so it asks for the newest sessions: an unsorted page is
 * Phoenix's to choose, and a conversation that is not on it reads as
 * `no traces for this conversation id`. The picker lists by `endTime` descending,
 * so the page this read fills covers the conversations that list is showing.
 */
export function projectSessionTracesQuery(project: string, first: number, tracesFirst: number): string {
  return `query HelixSessionTraces {
  getProjectByName(name: ${JSON.stringify(project)}) {
    sessions(first: ${String(first)}, sort: { col: endTime, dir: desc }) {
      edges {
        node {
          sessionId
          numTraces
          traces(first: ${String(tracesFirst)}) { edges { node { id traceId startTime endTime numSpans } } }
        }
      }
    }
  }
}`
}

/**
 * Spans of one trace, reached by `Project.trace(traceId:)`, which needs no filter.
 *
 * `Trace.spans` is a Relay connection: `first` alone answers the oldest spans and
 * says nothing about the rest, so the page's cursor is asked for alongside, and
 * `after` continues from it. Reading one page of a long trace is what drops the
 * newest turns of a conversation, which are the ones a resumed session needs.
 */
export function traceSpansQuery(project: string, traceId: string, first: number, after?: string): string {
  const cursor = after === undefined || after.length === 0 ? '' : `, after: ${JSON.stringify(after)}`
  return `query HelixTraceSpans {
  getProjectByName(name: ${JSON.stringify(project)}) {
    trace(traceId: ${JSON.stringify(traceId)}) {
      spans(first: ${String(first)}${cursor}) {
        pageInfo { hasNextPage endCursor }
        edges { node { name spanId parentId spanKind startTime tokenCountTotal tokenCountPrompt attributes } }
      }
    }
  }
}`
}

/**
 * One page of a trace's spans: its nodes and the cursor that continues it.
 *
 * A connection with no `pageInfo` answers as a single page, so an older Phoenix
 * that does not carry one is read to its end in one call rather than forever.
 */
export function spansPageOf(data: unknown): { nodes: Array<Record<string, unknown>>; endCursor: string; hasNextPage: boolean } {
  const project = (data as { data?: { getProjectByName?: { trace?: { spans?: { pageInfo?: { hasNextPage?: boolean; endCursor?: string | null } } } } } })?.data?.getProjectByName?.trace?.spans
  const info = project?.pageInfo
  return {
    nodes: spanNodesOf(data),
    endCursor: typeof info?.endCursor === 'string' ? info.endCursor : '',
    hasNextPage: info?.hasNextPage === true,
  }
}

/** The traces under a project's sessions, as `sessionId` and `traceId` pairs. */
export function tracesOf(data: unknown): Array<{ sessionId: string; traceId: string; numSpans: number }> {
  const edges = (data as { data?: { getProjectByName?: { sessions?: { edges?: unknown[] } } } })?.data?.getProjectByName?.sessions?.edges
  if (!Array.isArray(edges)) return []
  return edges.flatMap((edge) => {
    const node = (edge as { node?: { sessionId?: string; traces?: { edges?: unknown[] } } })?.node
    const sessionId = node?.sessionId
    if (sessionId === undefined || !Array.isArray(node?.traces?.edges)) return []
    return (node?.traces?.edges ?? []).flatMap((traceEdge) => {
      const trace = (traceEdge as { node?: { traceId?: string; numSpans?: number } })?.node
      if (trace?.traceId === undefined) return []
      return [{ sessionId, traceId: trace.traceId, numSpans: Number(trace.numSpans ?? 0) }]
    })
  })
}

/** The span nodes a read returned, wherever in the answer they sit. */
export function spanNodesOf(data: unknown): Array<Record<string, unknown>> {
  const project = (data as { data?: { getProjectByName?: { spans?: { edges?: unknown[] }; trace?: { spans?: { edges?: unknown[] } } } } })?.data?.getProjectByName
  const edges = project?.spans?.edges ?? project?.trace?.spans?.edges
  if (!Array.isArray(edges)) return []
  return edges.flatMap((edge) => {
    const node = (edge as { node?: Record<string, unknown> })?.node
    return node === undefined ? [] : [node]
  })
}

/**
 * Read one conversation: its traces, then the spans of each trace.
 *
 * Phoenix indexes spans by session id, and a filter on that id answers nothing for
 * our spans, so the read is structural: project, sessions, traces, spans.
 */
export async function fetchConversation(
  target: string,
  headers: Record<string, string>,
  project: string,
  conversationId: string,
  spansFirst = 200,
  timeoutMs = 30_000,
  maxSpans = 20_000,
): Promise<{ conversationId: string; traceIds: string[]; spans: PhoenixSpanRecord[]; notes: string[]; error: string }> {
  const notes: string[] = []
  const traces = await phoenixGraphQL(target, headers, 'conversation traces', projectSessionTracesQuery(project, 300, 60), timeoutMs)
  if (!traces.ok) return { conversationId, traceIds: [], spans: [], notes, error: `traces read: ${traces.error}` }
  const traceIds = tracesOf(traces.data).filter((entry) => entry.sessionId === conversationId).map((entry) => entry.traceId)
  if (traceIds.length === 0) return { conversationId, traceIds: [], spans: [], notes, error: 'no traces for this conversation id' }

  const spans: PhoenixSpanRecord[] = []
  for (const traceId of traceIds) {
    // One trace hands its spans out a page at a time, oldest page first, so the
    // pages are followed to the end: the newest page is the part a resumed
    // conversation cannot be rebuilt without.
    let cursor = ''
    let read = 0
    for (;;) {
      const answer = await phoenixGraphQL(target, headers, 'trace spans', traceSpansQuery(project, traceId, spansFirst, cursor), timeoutMs)
      if (!answer.ok) {
        notes.push(`trace ${traceId}: ${answer.error}`)
        break
      }
      const page = spansPageOf(answer.data)
      read += page.nodes.length
      for (const node of page.nodes) spans.push(spanRecord(traceId, node))
      if (!page.hasNextPage || page.endCursor.length === 0) break
      if (spans.length >= maxSpans) {
        notes.push(`trace ${traceId}: stopped at ${String(spans.length)} spans of a longer trace`)
        break
      }
      cursor = page.endCursor
    }
    notes.push(`trace ${traceId}: ${String(read)} spans`)
  }
  return { conversationId, traceIds, spans, notes, error: '' }
}

/** The names of the projects one answer lists. */
export function namesOfProjects(data: unknown): string[] {
  const edges = (data as { data?: { projects?: { edges?: Array<{ node?: { name?: string } }> } } })?.data?.projects?.edges
  if (!Array.isArray(edges)) return []
  return edges.map((edge) => String(edge?.node?.name ?? '?'))
}

/** GraphQL text for a probe call, with the root field the answer carries. */
function rootField(query: string): 'spans' | 'projects' {
  return query.includes('projects(') ? 'projects' : 'spans'
}

/**
 * One Phoenix GraphQL call.
 *
 * The caller supplies the auth headers, which are the same credentials the OTLP
 * exporter uses. A transport failure, a non-200, and GraphQL-level errors all
 * come back as `ok: false` with the text, because the probe's value is the text.
 */
export async function phoenixGraphQL(
  target: string,
  headers: Record<string, string>,
  label: string,
  query: string,
  timeoutMs = 15_000,
): Promise<PhoenixCall> {
  const base: PhoenixCall = { label, query, ok: false, status: 0, edges: 0, error: '', data: undefined }
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort() }, timeoutMs)
  try {
    const response = await fetch(target, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', ...headers },
      body: JSON.stringify({ query }),
      signal: controller.signal,
    })
    const text = await response.text()
    const parsed: unknown = safeJson(text)
    const graphQLErrors = (parsed as { errors?: Array<{ message?: string }> })?.errors
    const field = rootField(query)
    const detail = Array.isArray(graphQLErrors) && graphQLErrors.length > 0
      ? graphQLErrors.map((entry) => String(entry?.message ?? '')).filter(Boolean).join(' | ')
      : ''
    const names = field === 'projects' ? namesOfProjects(parsed).join(',') : ''
    const schema = query.includes('__schema')
    return {
      ...base,
      status: response.status,
      ok: response.ok && detail === '' && (schema || field === 'spans' || names.length > 0),
      edges: spanNodesOf(parsed).length,
      data: parsed,
      error: detail !== '' ? detail : !response.ok ? `HTTP ${String(response.status)}: ${text.slice(0, 200)}` : names.length > 0 ? `projects=${names}` : '',
    }
  } catch (error) {
    return { ...base, error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) }
  } finally {
    clearTimeout(timer)
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
