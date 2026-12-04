/**
 * One conversation, read out of Phoenix as a session log.
 *
 * The read is the same structural walk the picker's list uses — the project's
 * sessions, the traces of the one session, the spans of each trace — and the
 * rebuild in `src/shared/phoenix-import.ts` turns those spans into the event log
 * DSH resumes from.
 *
 * @module
 */
import { fetchConversation } from '../../../src/shared/phoenix-api.js'
import { buildImportedLog, type ImportStats, type ImportedSessionLog } from '../../../src/shared/phoenix-import.js'
import type { PhoenixReadSettings } from './config.ts'

/** What one read produced: the log to store, and what the read saw on the way. */
export interface ConversationImport {
  log: ImportedSessionLog
  stats: ImportStats
}

/**
 * Read one conversation and rebuild its session log.
 *
 * A thin export is a real answer, not an empty session: the stats name the
 * exporter setting that hid the content, and the caller reports it.
 */
export async function readConversationImport(
  settings: PhoenixReadSettings,
  conversationId: string,
  cwd: string,
): Promise<{ ok: true; value: ConversationImport } | { ok: false; error: string }> {
  if (settings.endpoint.length === 0) return { ok: false, error: 'no Phoenix endpoint is configured' }
  const fetched = await fetchConversation(
    settings.endpoint,
    settings.headers,
    settings.project,
    conversationId,
    settings.spansFirst,
    settings.timeoutMs,
    settings.maxSpans,
  )
  if (fetched.error !== '') return { ok: false, error: `Phoenix read: ${fetched.error}` }
  if (fetched.spans.length > settings.maxSpans) {
    return { ok: false, error: `the conversation carries ${String(fetched.spans.length)} spans, over the limit of ${String(settings.maxSpans)}` }
  }
  const log = buildImportedLog({ conversationId, cwd, spans: fetched.spans })
  if (log.events.length === 0) return { ok: false, error: `the export carries no rebuildable history (${log.stats.shortfalls.join('; ') || 'no spans'})` }
  return {
    ok: true,
    value: { log, stats: log.stats },
  }
}
