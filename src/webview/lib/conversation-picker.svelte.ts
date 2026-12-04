import { sortConversationRows, searchConversationRows, type ConversationSummary } from './conversation-rows.js'

/**
 * The state of the Masthead conversation picker, with no data source attached.
 *
 * The picker shows past conversations, filters them, renames a row, and asks for
 * one. This class holds only what a panel needs to be drawn: the rows it was
 * given, the filter text, the open flag, the row being renamed, and the
 * conversation being restored. It sends nothing and reads nothing.
 *
 * A data source attaches to three hooks — `onRefresh`, `onLoad`, and `onRename`.
 * Each is a function a host supplies later, so the dropdown is useful on its own
 * today and wired when a source exists. With no hook, a press reports itself
 * through `message` and changes nothing else.
 */
export class ConversationPickerState {
  rows = $state<ConversationSummary[]>([])
  open = $state(false)
  loading = $state(false)
  loaded = $state(false)
  message = $state<string | undefined>()
  query = $state('')
  editingId = $state<string | undefined>()
  activeConversationId = $state('')
  /**
   * The conversation being restored, `undefined` when nothing is.
   *
   * Reading a conversation takes seconds: the traces, then the spans of each,
   * then the session move. The trigger spins through that, so the reader knows
   * the click landed and the chat has not caught up yet.
   */
  loadingId = $state<string | undefined>()

  /** Called when the panel asks for the list to be read again. */
  onRefresh?: () => void
  /** Called when the user picks a row. */
  onLoad?: (conversationId: string) => void
  /** Called when the user renames or pins a row. */
  onRename?: (conversationId: string, title: string, pinned?: boolean) => void

  /** A restore that never answers must not leave the trigger spinning forever. */
  private static readonly loadTimeoutMs = 60_000
  private loadTimer: ReturnType<typeof setTimeout> | undefined

  /** Rows the filter leaves, pinned first, newest next. */
  get visible(): ConversationSummary[] {
    return searchConversationRows(sortConversationRows(this.rows), this.query)
  }

  /** The row of the conversation the composer is showing, when the list has it. */
  get active(): ConversationSummary | undefined {
    return this.rows.find((row) => row.conversationId === this.activeConversationId)
  }

  /** The label of the picker's trigger. */
  get label(): string {
    return this.active?.title ?? 'New conversation'
  }

  /** Replace the rows on show, which is all a data source has to do. */
  setRows(rows: readonly ConversationSummary[], options: { loading?: boolean; loaded?: boolean; message?: string } = {}): void {
    this.rows = [...rows]
    if (options.loading !== undefined) this.loading = options.loading
    if (options.loaded !== undefined) this.loaded = options.loaded
    this.message = options.message
  }

  /** Name the conversation the composer shows, so its row is marked. */
  setActiveConversationId(conversationId: string): void {
    this.activeConversationId = conversationId
  }

  toggle(): void {
    this.open = !this.open
    if (this.open) {
      this.editingId = undefined
      if (this.rows.length === 0 && !this.loading) this.refresh()
    }
  }

  close(): void {
    this.open = false
    this.editingId = undefined
  }

  refresh(): void {
    if (this.onRefresh === undefined) {
      this.message = 'Nothing is connected to the conversation picker yet.'
      return
    }
    this.loading = true
    this.onRefresh()
  }

  load(conversationId: string): void {
    this.editingId = undefined
    if (this.onLoad === undefined) {
      this.message = 'Nothing is connected to the conversation picker yet.'
      return
    }
    this.loadingId = conversationId
    if (this.loadTimer !== undefined) clearTimeout(this.loadTimer)
    this.loadTimer = setTimeout(() => {
      this.loadingId = undefined
      this.loadTimer = undefined
    }, ConversationPickerState.loadTimeoutMs)
    this.onLoad(conversationId)
  }

  /**
   * Settle a restore: the Host has reported under the loader's command name, so
   * the chat shows the conversation (or says why it does not) and the spinner
   * has nothing left to wait for.
   */
  endLoad(): void {
    if (this.loadTimer !== undefined) {
      clearTimeout(this.loadTimer)
      this.loadTimer = undefined
    }
    this.loadingId = undefined
  }

  rename(conversationId: string, title: string, pinned?: boolean): void {
    this.editingId = undefined
    if (this.onRename === undefined) {
      this.message = 'Nothing is connected to the conversation picker yet.'
      return
    }
    this.onRename(conversationId, title, pinned)
  }

  startRename(conversationId: string): void {
    this.editingId = conversationId
  }

  cancelRename(): void {
    this.editingId = undefined
  }
}
