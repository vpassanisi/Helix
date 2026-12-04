import type { ConversationSummary } from './conversation-rows.js'

/**
 * One line under a row's title: how long ago, how many turns, and the model.
 */
export function rowSubtitle(row: ConversationSummary): string {
  const parts = [relativeTime(row.lastSeen), `${row.traceCount} turn${row.traceCount === 1 ? '' : 's'}`]
  if (row.model !== undefined) parts.push(row.model)
  return parts.join(' · ')
}

/** `lastSeen` as a coarse age, which is all a list row needs. */
export function relativeTime(iso: string): string {
  const time = Date.parse(iso)
  if (!Number.isFinite(time)) return iso
  const seconds = Math.max(0, Math.round((Date.now() - time) / 1000))
  if (seconds < 60) return 'just now'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.round(hours / 24)}d ago`
}
