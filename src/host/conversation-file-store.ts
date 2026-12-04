import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

/**
 * What the user chose about conversations, in one file every Helix window reads.
 *
 * Phoenix stores traces, not a user's names for them, and pinning is a Helix
 * choice. The editor's own state cannot carry that: `globalState` is scoped to the
 * profile that is active, so a name written in one profile is invisible in the
 * next. This store keeps the two maps in `~/.helix/conversations.json`, which
 * belongs to the machine and to no profile, so a name follows the conversation
 * into every folder and every profile on it.
 *
 * Reads are served from memory: the list is drawn with the maps in hand, so the
 * file is read once, on the first read, and every later read is a lookup. Writes
 * land in memory first, so the row shows the new name at once, and then on disk.
 *
 * The file is plain JSON with a `version`, written through a temporary file and a
 * rename, so a window that dies mid-write cannot leave a half-written map.
 *
 * @module
 */

/** The folder Helix owns in the home directory. */
export const HELIX_DIR_NAME = '.helix'
/** The file that holds conversation names and pins. */
export const CONVERSATION_FILE_NAME = 'conversations.json'
/** Bumped when the shape below changes, so an older file is recognisable. */
export const CONVERSATION_FILE_VERSION = 1

/** The maps as they sit on disk. */
export interface ConversationFileShape {
  version: number
  titles: Record<string, string>
  pins: Record<string, boolean>
}

/** The conversation choices a list needs, however they are stored. */
export interface ConversationMetaStore {
  /** Names the user gave conversations, by conversation id. */
  titles(): Map<string, string>
  /** Conversations the user pinned, by conversation id. */
  pins(): Map<string, boolean>
  /** Name a conversation. An empty name is no name, so the row keeps the title it read. */
  setTitle(conversationId: string, title: string): Promise<void>
  /** Pin a conversation, or unpin it. */
  setPin(conversationId: string, pinned: boolean): Promise<void>
}

/** Where the file lives: the home folder, so no editor profile scopes it. */
export function conversationFilePath(): string {
  return join(homedir(), HELIX_DIR_NAME, CONVERSATION_FILE_NAME)
}

export class ConversationFileStore implements ConversationMetaStore {
  private titlesMap = new Map<string, string>()
  private pinsMap = new Map<string, boolean>()
  private loaded = false
  /** What a read of the file found that was not a map, kept for a log line. */
  private note: string | undefined

  constructor(readonly filePath: string = conversationFilePath()) {}

  /** What reading the file saw, `undefined` when it read cleanly. */
  loadNote(): string | undefined {
    this.ensureLoaded()
    return this.note
  }

  titles(): Map<string, string> {
    this.ensureLoaded()
    return new Map(this.titlesMap)
  }

  pins(): Map<string, boolean> {
    this.ensureLoaded()
    return new Map(this.pinsMap)
  }

  async setTitle(conversationId: string, title: string): Promise<void> {
    this.ensureLoaded()
    if (title.length === 0) this.titlesMap.delete(conversationId)
    else this.titlesMap.set(conversationId, title)
    this.persist()
  }

  async setPin(conversationId: string, pinned: boolean): Promise<void> {
    this.ensureLoaded()
    if (pinned) this.pinsMap.set(conversationId, true)
    else this.pinsMap.delete(conversationId)
    this.persist()
  }

  /** Read the file once. A file that is not there is an empty store, not an error. */
  private ensureLoaded(): void {
    if (this.loaded) return
    this.loaded = true
    let text: string
    try {
      text = readFileSync(this.filePath, 'utf8')
    } catch (error) {
      if (!isMissingFile(error)) this.note = `the store at ${this.filePath} could not be read: ${describe(error)}`
      return
    }
    let shape: unknown
    try {
      shape = JSON.parse(text)
    } catch (error) {
      this.note = `the store at ${this.filePath} is not valid JSON: ${describe(error)}`
      return
    }
    const titles = normalizeConversationTitles(recordOf(shape).titles)
    const pins = normalizeConversationPins(recordOf(shape).pins)
    for (const [conversationId, title] of Object.entries(titles)) this.titlesMap.set(conversationId, title)
    for (const [conversationId, pinned] of Object.entries(pins)) if (pinned) this.pinsMap.set(conversationId, true)
    if (recordOf(shape).version !== CONVERSATION_FILE_VERSION) {
      this.note = `the store at ${this.filePath} has version ${String(recordOf(shape).version)}`
    }
  }

  /** Write the maps whole, through a name no reader looks at, then move it into place. */
  private persist(): void {
    const shape: ConversationFileShape = {
      version: CONVERSATION_FILE_VERSION,
      titles: Object.fromEntries(sorted(this.titlesMap)),
      pins: Object.fromEntries(sorted(this.pinsMap)),
    }
    const temporary = `${this.filePath}.tmp`
    mkdirSync(dirname(this.filePath), { recursive: true })
    writeFileSync(temporary, `${JSON.stringify(shape, null, 2)}\n`, { mode: 0o600 })
    renameSync(temporary, this.filePath)
  }
}

function sorted<V>(map: Map<string, V>): Array<[string, V]> {
  return [...map.entries()].sort(([left], [right]) => (left < right ? -1 : 1))
}

/** Names the user gave conversations. A value that is not a name is not a name. */
function normalizeConversationTitles(value: unknown): Record<string, string> {
  return Object.fromEntries(
    Object.entries(recordOf(value)).filter(([, title]) => typeof title === 'string' && title.length > 0),
  ) as Record<string, string>
}

/** Conversations the user pinned. Only a true is a pin. */
function normalizeConversationPins(value: unknown): Record<string, boolean> {
  return Object.fromEntries(
    Object.entries(recordOf(value)).filter(([, pinned]) => pinned === true),
  ) as Record<string, boolean>
}

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === 'ENOENT'
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
