/**
 * The picker's row data, shared by the Webview that draws it and the Host that
 * fills it.
 *
 * The row shape lives here because two sides need it: the Webview draws rows and
 * filters them, the Host builds rows from Phoenix. `src/webview/lib/conversation-rows.ts`
 * re-exports these types, so importers keep their existing paths.
 *
 * @module
 */

/** Where a row's title came from, shown in the row's tooltip. */
export type ConversationTitleSource = 'override' | 'trace' | 'id'

/** One row of the picker. */
export interface ConversationSummary {
  conversationId: string
  firstSeen: string
  lastSeen: string
  traceCount: number
  model?: string
  /** The oldest turn's trace, which is where a source reads the conversation's first prompt. */
  firstTraceId: string
  title: string
  titleSource: ConversationTitleSource
  /** Where the conversation lives, for the row subtitle. */
  project?: string
  pinned: boolean
}
