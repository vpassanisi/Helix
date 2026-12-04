/**
 * The conversation picker's rows, as data the Webview draws.
 *
 * The Masthead picker shows one row per past conversation, and the Host builds
 * each row: a title, an age, a turn count, a model, a project. Nothing in this
 * module reads a server, a filesystem, or the runtime: it sorts and filters the
 * rows it is given.
 *
 * @module
 */

// The row shape lives in `src/shared/conversation-rows.ts`, because the Host
// builds rows and the Webview draws them. This module keeps the drawing helpers
// and re-exports the types, so existing imports keep working.
export type { ConversationSummary, ConversationTitleSource } from '../../shared/conversation-rows.js'
import type { ConversationSummary } from '../../shared/conversation-rows.js'

/** Rows newest first, with pinned rows kept on top. */
export function sortConversationRows(rows: readonly ConversationSummary[]): ConversationSummary[] {
  return [...rows].sort((a, b) => (a.pinned === b.pinned ? b.lastSeen.localeCompare(a.lastSeen) : a.pinned ? -1 : 1))
}

/** Case-insensitive substring match on the title, project, and id. */
export function searchConversationRows(rows: readonly ConversationSummary[], query: string): ConversationSummary[] {
  const needle = query.trim().toLowerCase()
  if (needle === '') return [...rows]
  return rows.filter((row) =>
    row.title.toLowerCase().includes(needle) ||
    row.conversationId.toLowerCase().includes(needle) ||
    (row.project ?? '').toLowerCase().includes(needle))
}

/**
 * The picker's two sections, from rows a filter has already left.
 *
 * The short list on top holds the pinned rows, and the conversation the composer
 * shows: that row goes first, pinned or not. Every other row goes to the
 * collapsible section below. A row lands in one section only, and each keeps the
 * order it was given.
 */
export function splitConversationRows(
  rows: readonly ConversationSummary[],
  activeConversationId: string,
): { pinned: ConversationSummary[]; rest: ConversationSummary[] } {
  const isPinned = (row: ConversationSummary): boolean => row.pinned || row.conversationId === activeConversationId
  const pinned = rows.filter(isPinned)
  const active = pinned.find((row) => row.conversationId === activeConversationId)
  return {
    pinned: active === undefined ? pinned : [active, ...pinned.filter((row) => row !== active)],
    rest: rows.filter((row) => !isPinned(row)),
  }
}
