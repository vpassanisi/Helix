<script lang="ts">
  import { onDestroy } from 'svelte'
  import ConversationPicker from '../../src/webview/components/ConversationPicker.svelte'
  import {
    searchConversationRows,
    sortConversationRows,
    type ConversationSummary,
  } from '../../src/webview/lib/conversation-rows.js'

  interface Props {
    rows: ConversationSummary[]
    label: string
    open: boolean
    activeConversationId: string
    loading: boolean
    loaded: boolean
    message: string | undefined
    /** Seed for the filter box, so a story can show a filtered list. */
    filter?: string
    /** The row being restored, so a story can show the trigger spinning. */
    loadingId?: string
  }

  let {
    rows,
    label: initialLabel,
    open: initialOpen,
    activeConversationId,
    loading,
    loaded,
    message,
    filter = '',
    loadingId: initialLoadingId,
  }: Props = $props()

  let local = $state<ConversationSummary[]>([])
  let query = $state('')
  let editingId = $state<string | undefined>()
  let picked = $state('')
  let opened = $state(false)
  /** The row being restored. The story settles it after a beat, as the Host would. */
  let restoringId = $state<string | undefined>()
  let restoreTimer: ReturnType<typeof setTimeout> | undefined

  // The story args are the source: a story change replaces the rows, the label, and the filter.
  $effect(() => {
    local = rows
    picked = initialLabel
    opened = initialOpen
    query = filter
    restoringId = initialLoadingId
  })

  const visible = $derived(searchConversationRows(sortConversationRows(local), query))

  function rename(conversationId: string, title: string, pinned?: boolean): void {
    local = local.map((row) => row.conversationId === conversationId
      ? { ...row, title, pinned: pinned ?? row.pinned, titleSource: 'override' as const }
      : row)
    editingId = undefined
  }

  /**
   * A row press starts a restore and settles it after a beat, the way the Host
   * does: the trigger spins while the read runs, and the label names the
   * conversation once the chat has moved to it.
   */
  function restore(conversationId: string): void {
    restoringId = conversationId
    if (restoreTimer !== undefined) clearTimeout(restoreTimer)
    restoreTimer = setTimeout(() => {
      restoringId = undefined
      picked = local.find((row) => row.conversationId === conversationId)?.title ?? picked
    }, 1_200)
  }

  onDestroy(() => {
    if (restoreTimer !== undefined) clearTimeout(restoreTimer)
  })
</script>

<div class="flex flex-col items-start gap-2 p-3">
  <ConversationPicker
    label={picked}
    rows={visible}
    open={opened}
    query={query}
    editingId={editingId}
    loading={loading}
    loaded={loaded}
    message={message}
    activeConversationId={activeConversationId}
    loadingId={restoringId}
    onNewSession={() => {
      picked = 'New conversation'
      opened = false
    }}
    onToggle={() => { opened = !opened }}
    onClose={() => { opened = false }}
    onQueryChange={(next) => { query = next }}
    onRefresh={() => undefined}
    onLoad={restore}
    onRename={rename}
    onStartRename={(conversationId) => { editingId = conversationId }}
    onCancelRename={() => { editingId = undefined }}
  />
</div>
