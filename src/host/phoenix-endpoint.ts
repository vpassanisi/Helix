import {
  GRAPHQL_PING_QUERY,
  namedPhoenixEndpoint,
  namesOfProjects,
  phoenixGraphQL,
  phoenixGraphQLCandidates,
  projectProbeQuery,
} from '../shared/phoenix-api.js'
import { normalizeOtelTracingSettings, type OtelTracingEndpoint, type OtelTracingSettings } from '../shared/otel-tracing.js'
import { otelEndpointSecretKey, tracingCredentialHeaders } from './tracing-settings.js'
import * as vscode from 'vscode'

/** Where Phoenix answers GraphQL, and how to authenticate there. */
export interface PhoenixTarget {
  target: string
  headers: Record<string, string>
  /** The projects Phoenix lists; a Helix `service.name` is usually not one of them. */
  projects: string[]
  notes: string[]
  error: string
}

/**
 * Find the Phoenix GraphQL endpoint a tracing destination implies.
 *
 * A destination gives a host, not a UI port: OTLP gRPC on 4317 sits beside a web
 * server on 6006. So each candidate is pinged with a schema query, the credential
 * stored for that destination is attached, and the project list is read, because
 * the data usually lands in the default project rather than one named after the
 * service.
 */
export async function resolvePhoenixTarget(
  tracing: OtelTracingSettings,
  secrets: vscode.SecretStorage,
): Promise<PhoenixTarget> {
  const notes: string[] = []
  const endpoint = tracing.endpoints[0]
  if (endpoint === undefined) return { target: '', headers: {}, projects: [], notes, error: 'no OTLP destination is configured' }
  const credential = endpoint.authMethod === 'none' ? undefined : await secrets.get(otelEndpointSecretKey(endpoint.id))
  const headers = tracingCredentialHeaders(endpoint, credential)
  notes.push(`endpoint: protocol=${endpoint.protocol} auth=${endpoint.authMethod} credential=${credential === undefined ? 'not stored' : 'read'}`)

  const named = namedPhoenixEndpoint(tracing.phoenixUrl)
  if (named !== '') {
    notes.push(`configured URL: ${named}`)
    const projects = namesOfProjects((await phoenixGraphQL(named, headers, 'projects', projectProbeQuery())).data)
    notes.push(`projects: ${projects.join(' ') || 'none'}`)
    return { target: named, headers, projects, notes, error: '' }
  }

  let candidates: string[]
  try {
    candidates = phoenixGraphQLCandidates(endpoint.url)
  } catch (error) {
    return { target: '', headers: {}, projects: [], notes, error: describe(error) }
  }
  if (candidates.length === 0) return { target: '', headers: {}, projects: [], notes, error: `the OTLP URL ${endpoint.url} has no host` }

  let target = ''
  for (const candidate of candidates) {
    const ping = await phoenixGraphQL(candidate, headers, 'ping', GRAPHQL_PING_QUERY, 6_000)
    notes.push(`${candidate} → ${ping.status === 0 ? ping.error.slice(0, 120) : `status=${String(ping.status)}${ping.ok ? ' graphql ok' : ` ${ping.error.slice(0, 120)}`}`}`)
    // The first host that answers GraphQL is the one: every further ping is a
    // 6-second wait for a second opinion nobody asks for.
    if (ping.ok) {
      target = candidate
      break
    }
  }
  if (target === '') return { target: '', headers, projects: [], notes, error: 'no OTLP destination host answers GraphQL' }

  const projects = namesOfProjects((await phoenixGraphQL(target, headers, 'projects', projectProbeQuery())).data)
  notes.push(`projects: ${projects.join(' ') || 'none'}`)
  return { target, headers, projects, notes, error: '' }
}

/** The project a conversation is read from: the service name if Phoenix has it, else the first listed. */
export function phoenixProject(tracing: OtelTracingSettings, projects: string[]): string {
  const service = tracing.serviceName.trim()
  if (projects.includes(service)) return service
  return projects.length > 0 ? projects[0] : service
}

/** Where conversations are read: an endpoint, a project, and what finding it saw. */
export interface PhoenixSource {
  endpoint: string
  headers: Record<string, string>
  project: string
  notes: string[]
  error: string
}

/** A resolved source, reused while it stays fresh. */
let cachedSource: { source: PhoenixSource; at: number } | undefined

/**
 * Where to read conversations, from the tracing settings as they stand.
 *
 * A list refresh and a load each need the endpoint, and finding it means pinging
 * every candidate host, so one answer is kept for a minute. The answer is derived
 * from the tracing settings and their credentials, so a change to either drops it.
 */
export async function phoenixSource(secrets: vscode.SecretStorage): Promise<PhoenixSource> {
  const tracing = normalizeOtelTracingSettings(vscode.workspace.getConfiguration('deepseekHarness').get<unknown>('otelTracing'))
  if (!tracing.enabled) return { endpoint: '', headers: {}, project: '', notes: [], error: 'tracing is off, so Phoenix holds nothing to read' }
  if (cachedSource !== undefined && Date.now() - cachedSource.at < 60_000) return cachedSource.source
  const resolved = await resolvePhoenixTarget(tracing, secrets)
  const source: PhoenixSource = resolved.error === ''
    ? { endpoint: resolved.target, headers: resolved.headers, project: phoenixProject(tracing, resolved.projects), notes: resolved.notes, error: '' }
    : { endpoint: '', headers: resolved.headers, project: '', notes: resolved.notes, error: resolved.error }
  cachedSource = { source, at: Date.now() }
  return source
}

/**
 * Drop the kept source, so the next read resolves the tracing settings as they now stand.
 *
 * The cache exists to spare a picker press a round of host pings, not to keep a
 * destination the user just replaced: a saved destination, credential, or the
 * tracing switch reaching the runtime on a stale answer injects a read of the
 * Phoenix the settings no longer name.
 */
export function invalidatePhoenixSource(): void {
  cachedSource = undefined
}

export function endpointLabel(endpoint: OtelTracingEndpoint | undefined): string {
  return endpoint === undefined ? 'no destination' : `${endpoint.protocol} ${endpoint.url}`
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
