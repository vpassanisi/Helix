/**
 * The persistence role of the Helix plugin: DSH's session service, kept in memory,
 * with past conversations read from Phoenix.
 *
 * The engine is DSH's storage contract with no disk behind it (`memory-store.ts`):
 * single-writer ownership, contiguous appends, revisions, the fail-closed event
 * vocabulary, and handle teardown. Durability is not faked. `flush` promises that
 * reads see the prefix, not that a crash does.
 *
 * One thing is added to the engine: a session id this process has never seen, when
 * it is a Phoenix conversation, is rebuilt from that conversation's traces before
 * it is handed over. DSH mints a session on its first prompt and reopens routed ids
 * at start-up, so both doors are covered: `create` for the first prompt, `open` for
 * a resume. The rebuild runs once per id per process — a window reload rebuilds it,
 * which is the point: Phoenix is the archive.
 *
 * An id Phoenix has no traces for opens as the empty session it is. A window reload
 * loses the log, and the composer carries on with the same id rather than failing
 * shut; clicking the conversation in the picker fills it from the traces again.
 *
 * @module
 */
import {
  SessionPersistence,
  type SessionAccess,
  type SessionHandle,
  type SessionPersistenceCreateOptions,
  type SessionPersistenceListOptions,
  type SessionPersistenceSnapshot,
  type SessionPersistenceStatOptions,
  type SessionPersistenceOpenOptions,
} from '@deepseek-ai/dsh-session-persistence'
import { SESSION_FORMAT_VERSION, type SessionHeader, type SessionId } from '@deepseek-ai/dsh-session'
import { Context } from '@deepseek-ai/cordis'
import type { ImportStats } from '../../../src/shared/phoenix-import.js'
import type { PhoenixReadSettings } from './config.ts'
import { MemoryStore } from './memory-store.ts'
import { readConversationImport } from './phoenix-read.ts'

/** What the persistence role needs to know. */
export interface PersistenceSettings {
  /** Where a loaded conversation's traces are read from. */
  phoenix: PhoenixReadSettings
  /** Reported when a rebuilt log needs a header cwd. */
  cwd: string
}

/** One import this process has done, kept so one window imports a conversation once. */
export interface ImportRecord {
  importedAt: number
  events: number
  steps: number
  toolResults: number
  repairedCalls: number
  shortfalls: string[]
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * DSH's session service, answered from memory, importing a Phoenix conversation
 * the first time its id is opened for writing.
 *
 * Methods are plain, not `#private`: Cordis wraps a service in a traceable proxy,
 * and a V8 brand check on a private member throws through it.
 */
export class PhoenixBackedPersistence extends SessionPersistence {
  private readonly engine = new MemoryStore()
  /** What this process imported, keyed by session id. */
  private readonly records = new Map<SessionId, ImportRecord>()
  private readonly inFlight = new Map<SessionId, Promise<boolean>>()
  private readonly log: (message: string, error?: unknown) => void
  private readonly settings: PersistenceSettings

  constructor(ctx: Context, settings: PersistenceSettings) {
    super(ctx)
    this.settings = settings
    const logger = (ctx as Context & { logger?: (name: string) => { warn?: (message: string, error?: unknown) => void } }).logger?.('helix-phoenix-persistence')
    this.log = (message, error) => {
      try {
        logger?.warn?.(message, error)
      } catch {
        // Logging is best effort; storage decisions never depend on it.
      }
    }
  }

  /** What this process has rebuilt from Phoenix, for a report. */
  imports(): ReadonlyMap<SessionId, ImportRecord> {
    return this.records
  }

  /**
   * Create a stored session, rebuilding it from Phoenix when its id names a
   * conversation this process has not seen.
   */
  async create(header: SessionHeader, options?: SessionPersistenceCreateOptions): Promise<SessionHandle> {
    if (await this.shouldImport(header.id, header)) {
      const imported = await this.importInto(header.id, header, options)
      if (imported !== undefined) return imported
    }
    return await this.engine.create(header, options)
  }

  /**
   * Open a stored session, importing the conversation first when this process has
   * never seen the id.
   *
   * An unknown id with no Phoenix traces is not an error: after a reload the log is
   * gone by design, and a top-level session id opens as an empty session so the
   * chat keeps its identity. A seeded child of a live parent is not invented.
   */
  async open(id: SessionId, access: SessionAccess, options?: SessionPersistenceOpenOptions): Promise<SessionHandle> {
    if (access === 'write' && await this.isUnknown(id)) {
      if (await this.shouldImport(id)) {
        const imported = await this.importInto(id, undefined, options)
        if (imported !== undefined) return imported
      }
      if (opensAsEmptySession(id)) return await this.engine.create(emptyHeader(id, this.settings.cwd), options)
    }
    return await this.engine.open(id, access, options)
  }

  /** Drain every active write handle in one barrier. */
  async flush(): Promise<void> {
    await this.engine.flush()
  }

  /** Observe one stored session. */
  async stat(id: SessionId, options?: SessionPersistenceStatOptions): Promise<SessionPersistenceSnapshot | undefined> {
    return await this.engine.stat(id, options)
  }

  /** Every session this process holds. */
  async list(options?: SessionPersistenceListOptions): Promise<readonly SessionPersistenceSnapshot[]> {
    return await this.engine.list(options)
  }

  /** A session id this store holds no log for. */
  private async isUnknown(id: SessionId): Promise<boolean> {
    return await this.engine.stat(id) === undefined
  }

  /**
   * Whether this id is a Phoenix conversation worth reading: a top-level session,
   * a conversation id shaped like one, and imports switched on.
   */
  private async shouldImport(id: SessionId, header?: SessionHeader): Promise<boolean> {
    if (!this.settings.phoenix.importEnabled) return false
    if (!opensAsEmptySession(id)) return false
    if (header !== undefined && (header.isSeeded || header.parentSession !== undefined)) return false
    if (this.records.has(id)) return false
    return await this.isUnknown(id)
  }

  /**
   * Read the conversation and store its log, returning the owned write handle.
   *
   * A failed read is not a failed session: the caller falls through, so a Phoenix
   * that is down costs the history and not the chat.
   */
  private async importInto(id: SessionId, header?: SessionHeader, options?: SessionPersistenceCreateOptions): Promise<SessionHandle | undefined> {
    const running = this.inFlight.get(id)
    if (running !== undefined) {
      const done = await running
      return done ? await this.engine.open(id, 'write', options) : undefined
    }
    const attempt = this.runImport(id, header)
    this.inFlight.set(id, attempt)
    try {
      return await attempt ? await this.engine.open(id, 'write', options) : undefined
    } finally {
      this.inFlight.delete(id)
    }
  }

  /** One import, run once per id per process: read, rebuild, create, append. */
  private async runImport(id: SessionId, header?: SessionHeader): Promise<boolean> {
    const read = await readConversationImport(this.settings.phoenix, id, this.settings.cwd)
    if (!read.ok) {
      this.log(`conversation ${id} not imported: ${read.error}`)
      return false
    }
    const stored: SessionHeader = header ?? {
      version: SESSION_FORMAT_VERSION,
      id,
      createdAt: read.ok ? read.value.log.header.createdAt : Date.now(),
      cwd: this.settings.cwd,
      isSeeded: false,
    }
    const handle = await this.engine.create(stored)
    try {
      await handle.append(read.value.log.events)
      await handle.flush()
    } finally {
      await handle.close()
    }
    this.records.set(id, recordOf(read.value.stats))
    this.log(`conversation ${id} imported: ${String(read.value.stats.events)} events, ${String(read.value.stats.steps)} steps`)
    return true
  }
}

/** A session id Helix may open on its own: a top-level UUID, the shape of a conversation. */
function opensAsEmptySession(id: SessionId): boolean {
  return UUID_PATTERN.test(id)
}

/** The header of a session this process has no history for. */
function emptyHeader(id: SessionId, cwd: string): SessionHeader {
  return { version: SESSION_FORMAT_VERSION, id, createdAt: Date.now(), cwd, isSeeded: false }
}

function recordOf(stats: ImportStats): ImportRecord {
  return {
    importedAt: Date.now(),
    events: stats.events,
    steps: stats.steps,
    toolResults: stats.toolResults,
    repairedCalls: stats.repairedCalls,
    shortfalls: stats.shortfalls,
  }
}
