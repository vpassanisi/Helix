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
  /**
   * How big the context was when the conversation last asked its model, in tokens.
   *
   * The last provider call's prompt is the context that call was given, which
   * begins at the last compaction, so this is the size a load of this conversation
   * starts from. Absent when the export left no model call with a count.
   */
  contextTokens?: number
  /** The oldest turn's trace, which is where a source reads the conversation's first prompt. */
  firstTraceId: string
  title: string
  titleSource: ConversationTitleSource
  /** Where the conversation lives, for the row subtitle. */
  project?: string
  pinned: boolean
}
