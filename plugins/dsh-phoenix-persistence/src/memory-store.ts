/**
 * The session store: memory, and nothing else.
 *
 * DSH runs a session on one thing — a `sessionPersistence` service that answers
 * `create`, `open`, `stat`, `list` and hands out handles that append a contiguous
 * log. It ships one implementation, which writes JSONL files. This is the same
 * contract with no disk behind it: the log lives in this process, a session lives
 * as long as the window does, and a reload ends it. Past conversations are read
 * from Phoenix, never from a local archive, so Helix keeps no copy of a chat the
 * export does not already carry.
 *
 * This is the engine, not the service: `Service`'s constructor registers its
 * instance in the Cordis context, so only one of them may exist per context. The
 * service that answers DSH owns that registration and delegates here.
 *
 * The rules a caller can see are the ones the shipped backend enforces, taken from
 * its own shared contract: contiguity from seq 0, appends never rewriting what is
 * committed, one writer per session, reads on this instance observing every prefix
 * an earlier `append` resolved, the event vocabulary refused fail-closed, and a
 * closed handle answering only with `SessionHandleClosedError`.
 *
 * What memory cannot promise is said plainly: `flush` survives nothing, and a
 * process that dies takes its sessions with it.
 *
 * @module
 */
import {
  SessionAlreadyExistsError,
  SessionAlreadyOwnedError,
  SessionHandleClosedError,
  SessionPersistenceNotFoundError,
  SessionPersistenceRevision,
  SessionReadOnlyError,
  assertContiguous,
  assertStoredId,
  assertVersion,
  materializeAppendBatch,
  materializeCreateHeader,
  validateStoredEvents,
  type SessionAccess,
  type SessionHandle,
  type SessionHandleAppendOptions,
  type SessionHandleFlushOptions,
  type SessionHandleReadOptions,
  type SessionHandleReadResult,
  type SessionPersistenceCreateOptions,
  type SessionPersistenceListOptions,
  type SessionPersistenceOpenOptions,
  type SessionPersistenceSnapshot,
  type SessionPersistenceStatOptions,
} from '@deepseek-ai/dsh-session-persistence'
import { SessionLogOffset, type SessionEvent, type SessionHeader, type SessionId } from '@deepseek-ai/dsh-session'

/** One stored session: its header, its log, and the count of what it inherited from a fork parent. */
interface StoredLog {
  readonly header: SessionHeader
  readonly inheritedEventCount: SessionLogOffset
  /** Committed events, contiguous from seq 0, validated and frozen at append. */
  events: SessionEvent[]
  /** Changed on every append, so a snapshot revision names one state of this log. */
  revision: number
}

/** The in-process session store. */
export class MemoryStore {
  private readonly logs = new Map<SessionId, StoredLog>()
  /** The session's active writer, which one `open('write')` may not displace. */
  private readonly writers = new Map<SessionId, MemoryHandle>()

  /** Create a session and take its write ownership. */
  async create(header: SessionHeader, options?: SessionPersistenceCreateOptions): Promise<SessionHandle> {
    options?.signal?.throwIfAborted()
    if (this.logs.has(header.id)) throw new SessionAlreadyExistsError(header.id)
    const inherited = options?.inheritedEventCount ?? SessionLogOffset(0)
    if (header.isSeeded && inherited <= 0) throw new TypeError('a seeded session names the prefix it inherited')
    if (!header.isSeeded && inherited > 0) throw new TypeError('only a seeded session inherits a prefix')
    const stored: StoredLog = {
      header: materializeCreateHeader(header),
      inheritedEventCount: inherited,
      events: [],
      revision: 0,
    }
    this.logs.set(header.id, stored)
    return this.take(stored, 'write')
  }

  /** Open a stored session; `write` claims the single writer slot. */
  async open(id: SessionId, access: SessionAccess, options?: SessionPersistenceOpenOptions): Promise<SessionHandle> {
    options?.signal?.throwIfAborted()
    const stored = this.logs.get(id)
    if (stored === undefined) throw new SessionPersistenceNotFoundError(id)
    assertStoredId(id, stored.header)
    assertVersion(stored.header)
    if (access === 'write' && this.writers.has(id)) throw new SessionAlreadyOwnedError(id)
    return this.take(stored, access)
  }

  /**
   * The durability barrier.
   *
   * Memory is already where the events are, so the barrier resolves: what an
   * `append` resolved is visible to every read that starts after it, on any
   * handle. Nothing survives this process.
   */
  async flush(): Promise<void> {
    for (const handle of [...this.writers.values()]) await handle.flush()
  }

  /** One stored session, observed without its log and without ownership. */
  async stat(id: SessionId, options?: SessionPersistenceStatOptions): Promise<SessionPersistenceSnapshot | undefined> {
    options?.signal?.throwIfAborted()
    const stored = this.logs.get(id)
    return stored === undefined ? undefined : snapshotOf(stored)
  }

  /** Every session this process holds. */
  async list(options?: SessionPersistenceListOptions): Promise<readonly SessionPersistenceSnapshot[]> {
    options?.signal?.throwIfAborted()
    return [...this.logs.values()].map(snapshotOf)
  }

  /** A handle onto one stored session, taking the writer slot for `write`. */
  private take(stored: StoredLog, access: SessionAccess): SessionHandle {
    const handle = new MemoryHandle(stored, access, () => this.writers.delete(stored.header.id))
    if (access === 'write') this.writers.set(stored.header.id, handle)
    return handle
  }
}

function snapshotOf(stored: StoredLog): SessionPersistenceSnapshot {
  return {
    header: stored.header,
    formatStatus: 'current',
    revision: SessionPersistenceRevision(`${String(stored.header.id)}:${String(stored.revision)}`),
    eventCount: stored.events.length,
  }
}

/**
 * One open channel onto a stored log.
 *
 * A read sees every prefix an earlier resolved append on this instance committed,
 * including appends of its own writer: the log is an append-only array, so a read
 * of a later offset never answers less than an earlier one did.
 */
class MemoryHandle implements SessionHandle, AsyncDisposable {
  readonly id: SessionId
  readonly header: SessionHeader
  readonly inheritedEventCount: SessionLogOffset
  readonly access: SessionAccess

  /** The stored log this handle is a window onto. */
  readonly stored: StoredLog

  private closed = false
  private readonly releaseWriter: () => void

  constructor(stored: StoredLog, access: SessionAccess, releaseWriter: () => void) {
    this.stored = stored
    this.id = stored.header.id
    this.header = stored.header
    this.inheritedEventCount = stored.inheritedEventCount
    this.access = access
    this.releaseWriter = releaseWriter
  }

  /** The log from `offset`, at most `length` events. */
  async read(offset = 0, length?: number, options?: SessionHandleReadOptions): Promise<SessionHandleReadResult> {
    this.open('read')
    options?.signal?.throwIfAborted()
    const stored = this.stored
    const from = Math.max(offset, 0)
    const to = length === undefined ? stored.events.length : Math.min(from + Math.max(length, 0), stored.events.length)
    return { eventState: 'shared-frozen', events: stored.events.slice(from, to) }
  }

  /** Append a batch continuing the log, validating it before it is committed. */
  async append(events: readonly SessionEvent[], options?: SessionHandleAppendOptions): Promise<void> {
    this.open('append')
    options?.signal?.throwIfAborted()
    if (this.access === 'read') throw new SessionReadOnlyError(this.id, 'append')
    const stored = this.stored
    assertContiguous(this.id, events, stored.events.length)
    const batch = materializeAppendBatch(events)
    // The same fail-closed vocabulary check the shipped backend runs when it
    // decodes a log: an event type this build does not know is refused here, at
    // the moment it arrives, not at the next resume.
    validateStoredEvents(this.header, [...batch] as SessionEvent[])
    stored.events.push(...batch)
    stored.revision += 1
  }

  /** Resolve; nothing is buffered, and nothing outlives the process. */
  async flush(options?: SessionHandleFlushOptions): Promise<void> {
    this.open('flush')
    options?.signal?.throwIfAborted()
    if (this.access === 'read') throw new SessionReadOnlyError(this.id, 'flush')
  }

  /** Release the handle; a writer gives up its slot. Idempotent, not cancellable. */
  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    if (this.access === 'write') this.releaseWriter()
  }

  /** Every operation after `close` refuses, as the contract names it. */
  private open(operation: string): void {
    if (this.closed) throw new SessionHandleClosedError(this.id, operation)
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.close()
  }
}
