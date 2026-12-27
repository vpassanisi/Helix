import { type ConversationMetaStore } from './conversation-file-store.js'
import { phoenixSource, type PhoenixSource } from './phoenix-endpoint.js'
import { phoenixGraphQL, traceSpansQuery, spanNodesOf } from '../shared/phoenix-api.js'
import { conversationRows, contextTokensOf, contextTokensQuery, firstPromptOf, modelOf, sessionRowsOf, sessionsPageQuery } from '../shared/phoenix-conversations.js'
import { spanRecord } from '../shared/phoenix-reconstruct.js'
import type { ConversationSummary } from '../shared/conversation-rows.js'
import * as vscode from 'vscode'

/** Conversations per page. */
const PAGE_SIZE = 60
/** Rows titled from their oldest trace, so opening the picker stays quick. */
const TITLE_LIMIT_SESSIONS = 12

export interface ConversationListOptions {
  secrets: vscode.SecretStorage
  store: ConversationMetaStore
  /** Publish a page of rows, with a note when the read left the list as it was. */
  publish: (rows: ConversationSummary[], message?: string) => void
  /** Where a phase, a duration, and a failure are written, so a stall is nameable. */
  log: (line: string) => void
}

/** The conversations Phoenix holds, as picker rows. */
export class ConversationListController {
  private loaded: ConversationSummary[] = []
  private reading = false

  constructor(private readonly options: ConversationListOptions) {}

  /**
   * Read a page of conversations, newest first.
   *
   * One request lists them. The rows shown first are then titled by their oldest
   * trace, because a Phoenix session answers no title for our spans, and only the
   * first page is titled so opening the picker stays quick.
   */
  private async refresh(before?: string): Promise<void> {
    const started = Date.now()
    const said = (line: string): void => { this.options.log(`conversations: ${line} (+${String(Date.now() - started)}ms)`) }
    // Only a failure is reported to the reader. A read in progress is the
    // spinner's job, so this publish just re-shows the rows and clears any note
    // an earlier read left under the filter.
    this.options.publish(this.loaded)
    try {
      await this.read(before, said)
    } catch (error) {
      const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
      said(`failed: ${detail}`)
      this.options.publish(this.loaded, `conversations read: ${detail}`)
    }
  }

  private async read(before: string | undefined, said: (line: string) => void): Promise<void> {
    const source = await phoenixSource(this.options.secrets)
    for (const note of source.notes) said(note)
    if (source.error !== '') {
      this.options.publish([], `${source.error}\n${source.notes.join('\n')}`)
      return
    }
    const page = await phoenixGraphQL(source.endpoint, source.headers, 'sessions', sessionsPageQuery(source.project, PAGE_SIZE, before), 30_000)
    said(`sessions ${page.ok ? 'ok' : `failed: ${page.error}`}`)
    if (!page.ok) {
      this.options.publish(this.loaded, `conversations read: ${page.error}`)
      return
    }
    const sessions = sessionRowsOf(page.data)
    const chosen = { project: source.project, titles: this.options.store.titles(), pins: this.options.store.pins() }
    // The untitled page shows at once. Titling the first rows runs after it and
    // republishes, so the reader is not told a count is in flight.
    this.options.publish(conversationRows(sessions, chosen))
    // One request sizes the whole page, so a row can say how big the context was
    // when its conversation last asked its model.
    const ids = sessions.map((session) => session.conversationId)
    const tokens = ids.length === 0 ? new Map<string, number>() : await this.readContextTokens(source, ids, said)
    if (tokens.size > 0) this.options.publish(conversationRows(sessions, { ...chosen, tokens }))
    const prompts = new Map<string, string>()
    const models = new Map<string, string>()
    await Promise.all(sessions.slice(0, TITLE_LIMIT_SESSIONS).map(async (session) => {
      if (session.firstTraceId.length === 0) return
      const spans = await phoenixGraphQL(source.endpoint, source.headers, 'first spans', traceSpansQuery(source.project, session.firstTraceId, 40), 20_000)
      if (!spans.ok) { said(`title of ${session.conversationId.slice(0, 8)} failed: ${spans.error}`); return }
      const records = spanNodesOf(spans.data).map((node) => spanRecord(session.firstTraceId, node))
      const prompt = firstPromptOf(records)
      if (prompt.length > 0) prompts.set(session.conversationId, prompt)
      const model = modelOf(records)
      if (model.length > 0) models.set(session.conversationId, model)
    }))
    const rows = conversationRows(sessions, { ...chosen, prompts, models, tokens })
    said(`rows=${String(rows.length)} titled=${String(prompts.size)} sized=${String(tokens.size)}`)
    this.loaded = before === undefined ? rows : [...this.loaded, ...rows]
    this.options.publish(this.loaded, this.loaded.length === 0
      ? `project ${source.project} lists no conversations\n${source.notes.join('\n')}`
      : undefined)
  }

  /**
   * The context size of every conversation on the page, in one request.
   *
   * A page of 45 conversations answers in half a second, so a row is priced
   * without walking a single trace. A read that fails leaves the sizes out: the
   * picker still lists the conversations, and a missing size is honest.
   */
  private async readContextTokens(source: PhoenixSource, ids: readonly string[], said: (line: string) => void): Promise<Map<string, number>> {
    const call = await phoenixGraphQL(source.endpoint, source.headers, 'context sizes', contextTokensQuery(source.project, ids), 30_000)
    if (!call.ok) {
      said(`context sizes failed: ${call.error}`)
      return new Map()
    }
    return contextTokensOf(call.data, ids)
  }

  /** Name or pin a conversation, and show the rows again at once. */
  async rename(conversationId: string, title: string, pinned?: boolean): Promise<void> {
    await this.options.store.setTitle(conversationId, title)
    if (pinned !== undefined) await this.options.store.setPin(conversationId, pinned)
    // An empty name is stored as no name, so the row keeps the title it read; only a
    // written name is a title the user overrode.
    this.loaded = this.loaded.map((row) => row.conversationId === conversationId
      ? { ...row, title: title.length > 0 ? title : row.title, ...(title.length > 0 ? { titleSource: 'override' as const } : {}), ...(pinned === undefined ? {} : { pinned }) }
      : row)
    this.options.publish(this.loaded)
  }

  /** The entry point a picker press calls: a press while a read runs is a double press. */
  async refreshOnce(before?: string): Promise<void> {
    if (this.reading) return
    this.reading = true
    try { await this.refresh(before) } finally { this.reading = false }
  }
}
