/**
 * The surface: the ordered list of messages the provider was last given.
 *
 * The exporter hands a consumer exactly one authoritative description of the
 * context. A chat span with `dsh.resync.checkpoint` true carries the whole list
 * the call sent, in `dsh.refs.input`; a span without one carries only the refs
 * born since the last span, in the same field, and its own output in
 * `dsh.refs.output`. Walking the spans in model order — adopt a checkpoint whole,
 * grow by a delta — rebuilds the list the last call was shown, which is what a
 * resumed session has to continue from.
 *
 * Walking it also names what happened along the way, and the two shapes DSH
 * makes are told apart by their shape, not by a label:
 *
 * - A **compaction** replaces the history with a summary. The adopted list is
 *   shorter than the one it replaces and begins with refs the surface never
 *   carried. Everything before the summary is gone from the provider's view.
 * - A **trim** shortens long tool results in place. DSH calls it a prune. The
 *   rewritten body is a new ref at the same position, so the adopted list is as
 *   long as the one it replaces, with a ref swapped into it. Nothing is dropped
 *   from the context: the messages before it are all still there.
 *
 * The exporter cannot make this distinction for the consumer. Its ref vocabulary
 * maps `compaction/start`, `compaction/prune`, `compaction/summary` and
 * `compaction/end` all to the one reason `compaction`, and it adds that reason
 * only when the trigger is switched on in its config, so a real compaction often
 * carries no reason at all. The shape of the list is the signal.
 */
import type { ConversationMessage, PhoenixSpanRecord } from './phoenix-reconstruct.js'

/** What one span did to the surface. */
export interface SurfacePoint {
  spanId: string
  startTime: string
  /** `append` grew the list, `compaction` replaced it, `trim` rewrote bodies in place. */
  kind: 'append' | 'compaction' | 'trim'
  /** Refs the surface carried and this span's list left out. */
  dropped: string[]
  /** Refs this span's list carries that the surface never had. */
  added: string[]
  /** A body the trim rewrote: the old ref and the new one that took its place. */
  rewritten: Array<{ before: string; after: string }>
}

/** The surface a set of chat spans describes, and the changes it went through. */
export interface SurfaceTrace {
  /** The ordered refs the last model call was given, oldest first. */
  refs: string[]
  /** Every point where the surface changed, in model order. */
  points: SurfacePoint[]
  /** Refs the surface names whose body no span in the export published. */
  missing: string[]
  /** Checkpoints whose list the exporter head-trimmed, so their head came from the accumulation. */
  headTrimmed: number
  compactions: number
  trims: number
}

/**
 * Walk the surface of a conversation.
 *
 * `pool` answers a ref's body: the surface is a list of ids, and a consumer that
 * cannot name a body cannot show the message, so `missing` counts them.
 *
 * Chat spans only, in model order (start time), as `reconstruct` sorts them.
 */
export function surfaceOf(chat: readonly PhoenixSpanRecord[], pool: Map<string, ConversationMessage>): SurfaceTrace {
  const points: SurfacePoint[] = []
  const carried = new Set<string>()
  let surface: string[] = []
  let headTrimmed = 0
  for (const span of chat) {
    const listed = span.inputRefs
    if (listed.length === 0 && span.outputRefs.length === 0) continue
    if (span.checkpoint && listed.length > 0) {
      const adopted = span.inputRefsTruncated
        ? joinOntoHead(surface, listed)
        : listed
      if (span.inputRefsTruncated) headTrimmed += 1
      const point = observe(span, surface, adopted, carried, pool)
      // The span's own output is the head of the next call's input, so it joins the
      // surface here, exactly as a delta carries it.
      surface = [...adopted, ...span.outputRefs.filter((ref) => !adopted.includes(ref))]
      for (const ref of surface) carried.add(ref)
      if (point.kind !== 'append' || point.added.length > 0) points.push(point)
      continue
    }
    // A delta names only what is new: its own new inputs, then the output the next
    // call echoes back into its input.
    for (const ref of [...span.inputRefs, ...span.outputRefs]) {
      if (surface.includes(ref)) continue
      surface.push(ref)
      carried.add(ref)
    }
  }
  return {
    refs: surface,
    points,
    missing: surface.filter((ref) => !pool.has(ref)),
    headTrimmed,
    compactions: points.filter((point) => point.kind === 'compaction').length,
    trims: points.filter((point) => point.kind === 'trim').length,
  }
}

/**
 * Classify one checkpoint against the surface it replaces.
 *
 * A trim rewrites bodies in place, so every message it leaves out is answered by a
 * ref that names the same tool call: the drops pair with the additions one for one.
 * A compaction removes runs of messages and puts a summary in front, so at least
 * one drop has nothing to answer it. Pairing is the test, because a compaction can
 * arrive with the same length as the surface it replaces, and a trim can arrive
 * longer when the conversation grew in the same window.
 *
 * DSH shortens tool results, so a change that reaches a user turn or an answer is
 * history being replaced, not a shortening: only a change that touches tool results
 * and nothing else is a trim.
 */
function observe(span: PhoenixSpanRecord, previous: string[], adopted: string[], carried: Set<string>, pool: Map<string, ConversationMessage>): SurfacePoint {
  const kept = new Set(adopted)
  const dropped = previous.filter((ref) => !kept.has(ref))
  const added = adopted.filter((ref) => !carried.has(ref))
  const rewritten = pairRewrites(dropped, added, pool)
  const paired = new Set(rewritten.map((pair) => pair.before))
  const replaced = new Set(rewritten.map((pair) => pair.after))
  const unexplained = dropped.filter((ref) => !paired.has(ref)).length + added.filter((ref) => !replaced.has(ref)).length
  const toolOnly = [...dropped, ...added].every((ref) => pool.get(ref)?.role === 'tool')
  return {
    spanId: span.spanId,
    startTime: span.startTime,
    kind: dropped.length === 0 ? 'append' : unexplained === 0 && toolOnly ? 'trim' : 'compaction',
    dropped,
    added,
    rewritten,
  }
}

/**
 * Pair a dropped ref with the ref that took its place.
 *
 * A trimmed tool result keeps the call id it answers, so the pair is the two refs
 * that name the same call. A pairing the export does not support is left unpaired:
 * an unexplained swap is reported as a drop, not guessed at.
 */
function pairRewrites(dropped: string[], added: string[], pool: Map<string, ConversationMessage>): Array<{ before: string; after: string }> {
  const byCall = new Map<string, string>()
  for (const ref of added) {
    const call = pool.get(ref)?.toolCallId
    if (typeof call === 'string' && call.length > 0) byCall.set(call, ref)
  }
  const pairs: Array<{ before: string; after: string }> = []
  for (const ref of dropped) {
    const call = pool.get(ref)?.toolCallId
    const after = call === undefined ? undefined : byCall.get(call)
    if (after === undefined) continue
    pairs.push({ before: ref, after })
  }
  return pairs
}

/**
 * Put a head-trimmed checkpoint list back onto the accumulation.
 *
 * A list too long for the exporter's content cap keeps its newest refs and drops
 * the oldest, and says so with `dsh.refs.input.truncated`. The accumulation has
 * those oldest refs, so the two are joined where they overlap: the head of the
 * accumulation, then the list. No overlap is the list's own answer: a checkpoint
 * that names no ref the surface carried is a replacement, not a growth.
 */
function joinOntoHead(surface: string[], listed: string[]): string[] {
  for (let overlap = Math.min(surface.length, listed.length); overlap > 0; overlap -= 1) {
    const tail = surface.slice(surface.length - overlap)
    if (tail.every((ref, index) => ref === listed[index])) return [...surface.slice(0, surface.length - overlap), ...listed]
  }
  return listed
}
