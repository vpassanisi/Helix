import type { ConversationSummary } from './conversation-rows.js'

/**
 * One line under a row's title: how long ago, how many turns, the context size,
 * and the model.
 *
 * The size is written with a `~` because it answers "how big is the context this
 * conversation would load into" with the prompt size the provider counted on the
 * last call. That count is the provider's own, and it is the closest number the
 * export publishes, but it is not what the load rebuilds: the prompt carried the
 * harness system prompt and the tool definitions, which the resumed session gets
 * projected fresh, and a span the export dropped shrinks the rebuild. Read it as
 * an order of magnitude for choosing a conversation, not as a measured size.
 */
export function rowSubtitle(row: ConversationSummary): string {
  const parts = [relativeTime(row.lastSeen), `${row.traceCount} turn${row.traceCount === 1 ? '' : 's'}`]
  if (row.contextTokens !== undefined) parts.push(`~${formatTokens(row.contextTokens)} tokens`)
  if (row.model !== undefined) parts.push(row.model)
  return parts.join(' · ')
}

/**
 * A token count as a row can carry it: coarse above a thousand, exact below.
 *
 * A row is one line and the number is read for its size, so `128k` says what
 * `128,908` says without eating the line. The exact count lives in the row's tooltip.
 */
export function formatTokens(tokens: number): string {
  if (tokens < 1_000) return String(tokens)
  const thousands = tokens / 1_000
  // Below ten thousand one decimal is worth the characters; above it, not.
  return `${thousands < 10 ? thousands.toFixed(1) : Math.round(thousands)}k`
}

/** A token count written out, for a tooltip. Approximate, as the row's number is. */
export function exactTokens(tokens: number): string {
  return `~${tokens.toLocaleString('en-US')} tokens`
}

/**
 * A token count written out, with no `~`: the provider counted it exactly.
 *
 * The tilde belongs where the number stands in for the size of a conversation,
 * which is read at a glance. Where a report names one number it measured, the
 * count is written as what it is and the words around it say what it measured.
 */
export function exactCount(tokens: number): string {
  return `${tokens.toLocaleString('en-US')} tokens`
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
