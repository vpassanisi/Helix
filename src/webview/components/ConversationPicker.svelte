<script lang="ts">
  import { onDestroy, onMount } from 'svelte'
  import { Check, ChevronDown, Copy, History, LoaderCircle, Pin, Plus, RefreshCw, SquarePen, X } from '@lucide/svelte'
  import { exactTokens, rowSubtitle } from '../lib/conversation-format.js'
  import { copyToClipboard } from '../lib/clipboard-copy.js'
  import { splitConversationRows, type ConversationSummary } from '../lib/conversation-rows.js'
  import type { ConversationPickerProps } from '../types.js'

  let {
    label,
    rows,
    open,
    query,
    editingId,
    loading,
    loaded,
    message,
    activeConversationId,
    loadingId,
    onNewSession,
    onToggle,
    onClose,
    onQueryChange,
    onRefresh,
    onLoad,
    onRename,
    onStartRename,
    onCancelRename,
  }: ConversationPickerProps = $props()

  let root = $state<HTMLDivElement>()
  let input = $state<HTMLInputElement>()
  let titleInput = $state<HTMLInputElement>()
  let draft = $state('')
  /** The id the last copy click wrote, and whether the Webview refused it. */
  let copiedFor = $state('')
  let copyFailed = $state(false)
  let copyTimer: ReturnType<typeof setTimeout> | undefined
  /**
   * The collapsible section. It starts closed, and the panel keeps the state
   * the reader left: closing and opening the picker does not reset it, because
   * this component outlives the panel.
   */
  let restOpen = $state(false)

  /** The short list on top, and the rest below it. Both come from the filtered rows. */
  const sections = $derived(splitConversationRows(rows, activeConversationId))

  /**
   * The panel is Helix's own, not a library popover. A click inside it is an
   * edit to the list — filter, rename, pin, copy the id, refresh — so only
   * loading a row, Escape, and a click outside close it.
   */
  onMount(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!open) return
      if (root !== undefined && root.contains(event.target as Node)) return
      onClose()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (open && event.key === 'Escape' && editingId === undefined) onClose()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  })

  // The row being renamed is the one that holds the keyboard.
  $effect(() => {
    if (!open) return
    const editing = editingId !== undefined
    if (editing) draft = rows.find((row) => row.conversationId === editingId)?.title ?? ''
    queueMicrotask(() => {
      if (editing) { titleInput?.focus(); titleInput?.select() }
      else input?.focus()
    })
  })

  // A filter that leaves a match in the closed section opens it, so the reader sees it.
  $effect(() => {
    if (query.trim().length > 0 && sections.rest.length > 0) restOpen = true
  })

  /** A restore is running: the trigger spins, and no row starts a second one. */
  const restoring = $derived(loadingId !== undefined)

  /** The screen reader says what the spinning icon means. */
  const triggerLabel = $derived(restoring ? `Loading conversation: ${label}` : `Conversations: ${label}`)

  function load(conversationId: string): void {
    onLoad(conversationId)
    onClose()
  }

  function save(conversationId: string, pinned: boolean): void {
    onRename(conversationId, draft.trim(), pinned)
  }

  /**
   * Copy the id a conversation is named by: the DSH session id Phoenix carries
   * as `gen_ai.conversation.id`. The row shows a title, so this is the only
   * place the id itself reaches the reader.
   *
   * The label is the answer, for two seconds. A Webview that refuses the
   * clipboard has to say so, because a silent failure reads as a copy the
   * reader cannot find.
   */
  async function copyId(conversationId: string): Promise<void> {
    const copied = await copyToClipboard(conversationId)
    copyFailed = !copied
    copiedFor = copied ? conversationId : ''
    if (copyTimer !== undefined) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      copiedFor = ''
      copyFailed = false
    }, 2_000)
  }

  /**
   * What a row says about itself when the reader hovers it: the id, where the title
   * came from, and the context size the row's subtitle only rounds.
   */
  function rowTooltip(row: ConversationSummary): string {
    const size = row.contextTokens === undefined
      ? ''
      : ` · context ${exactTokens(row.contextTokens)} when it last asked its model`
    return `${row.conversationId} · title from ${row.titleSource}${size}${row.conversationId === loadingId ? ' · loading' : ''}`
  }

  onDestroy(() => {
    if (copyTimer !== undefined) clearTimeout(copyTimer)
  })
</script>

{#snippet rowList(list: ConversationSummary[])}
  {#each list as row (row.conversationId)}
    {#if editingId === row.conversationId}
      <div class="grid gap-[4px] rounded-[4px] bg-[var(--accent)] px-[8px] py-[6px]">
        <input
          class="h-[22px] w-full rounded-[4px] border border-[var(--border)] bg-[var(--input)] px-[6px] text-[11px] text-[var(--foreground)] outline-none"
          type="text"
          aria-label="Title for this conversation"
          bind:value={draft}
          onkeydown={(event: KeyboardEvent) => {
            if (event.key === 'Enter') { event.preventDefault(); save(row.conversationId, row.pinned) }
            if (event.key === 'Escape') { event.preventDefault(); onCancelRename() }
          }}
        />
        <div class="flex items-center gap-[4px]">
          <button class="btn h-[20px] gap-[4px] px-[6px] text-[10px]! text-[var(--foreground)]" data-variant="ghost" type="button" onclick={() => save(row.conversationId, row.pinned)}>
            <Check size={11} strokeWidth={2} aria-hidden="true" />Save
          </button>
          <button class="btn h-[20px] gap-[4px] px-[6px] text-[10px]! text-[var(--muted-foreground)]" data-variant="ghost" type="button" onclick={() => save(row.conversationId, !row.pinned)}>
            <Pin size={11} strokeWidth={2} aria-hidden="true" />{row.pinned ? 'Unpin' : 'Pin'}
          </button>
          <button class="btn h-[20px] gap-[4px] px-[6px] text-[10px]! text-[var(--muted-foreground)]" data-variant="ghost" type="button" onclick={onCancelRename}>
            <X size={11} strokeWidth={2} aria-hidden="true" />Cancel
          </button>
          <button
            class="btn h-[20px] gap-[4px] px-[6px] text-[10px]! text-[var(--muted-foreground)]"
            data-variant="ghost"
            type="button"
            title="Copy the conversation id, the DSH session id Phoenix names this row by"
            aria-label={`Copy the id of ${row.title}`}
            onclick={() => void copyId(row.conversationId)}
          >
            {#if copiedFor === row.conversationId}
              <Check size={11} strokeWidth={2} aria-hidden="true" />Copied
            {:else}
              <Copy size={11} strokeWidth={1.9} aria-hidden="true" />{copyFailed ? 'Copy failed' : 'Copy id'}
            {/if}
          </button>
        </div>
      </div>
    {:else}
      <div class="flex min-w-0 items-center gap-[2px] rounded-[4px] px-[2px] hover:bg-[var(--accent)]">
        <button
          class="btn h-auto flex min-w-0 flex-1 flex-col items-start gap-[1px] rounded-[4px] border-0 bg-transparent px-[6px] py-[5px] text-left text-[11px]! text-[var(--foreground)]"
          data-variant="ghost"
          type="button"
          aria-pressed={row.conversationId === activeConversationId}
          aria-busy={row.conversationId === loadingId}
          title={rowTooltip(row)}
          disabled={restoring}
          onclick={() => load(row.conversationId)}
        >
          <span class="flex w-full min-w-0 items-center gap-[5px]">
            {#if row.conversationId === loadingId}
              <LoaderCircle class="flex-none animate-spin motion-reduce:animate-none" size={11} strokeWidth={2.2} aria-hidden="true" />
            {:else if row.conversationId === activeConversationId}
              <Check class="flex-none" size={11} strokeWidth={2.2} aria-hidden="true" />
            {/if}
            <span class="min-w-0 truncate">{row.title}</span>
          </span>
          <span class="w-full min-w-0 truncate text-[9px]! font-normal leading-[1.35] text-[var(--muted-foreground)]">
            {rowSubtitle(row)}
          </span>
        </button>
        <button
          class="btn h-auto w-[22px] flex-none items-center justify-center rounded-[4px] border-0 bg-transparent p-0 text-[var(--muted-foreground)] hover:enabled:text-[var(--foreground)]"
          data-variant="ghost"
          type="button"
          title="Rename this conversation"
          aria-label={`Rename ${row.title}`}
          disabled={restoring}
          onclick={() => onStartRename(row.conversationId)}
        >
          <SquarePen size={11} strokeWidth={1.9} aria-hidden="true" />
        </button>
      </div>
    {/if}
  {/each}
{/snippet}

<div class="conversation-picker relative min-w-0 flex-none" bind:this={root}>
  <button
    id="conversation-picker-trigger"
    class="btn h-[27px] min-w-0 max-w-[min(46vw,300px)] gap-[6px] border-0 bg-transparent px-[6px] text-[11px]! text-[var(--muted-foreground)] hover:enabled:bg-[var(--color-muted,var(--muted))] hover:enabled:text-[var(--foreground)] aria-expanded:bg-[var(--color-muted,var(--muted))] aria-expanded:text-[var(--foreground)]"
    data-variant="ghost"
    type="button"
    aria-expanded={open}
    aria-controls="conversation-picker-panel"
    aria-label={triggerLabel}
    aria-busy={restoring}
    onclick={onToggle}
  >
    {#if restoring}
      <LoaderCircle class="flex-none animate-spin motion-reduce:animate-none" size={14} strokeWidth={1.8} aria-hidden="true" />
    {:else}
      <History class="flex-none" size={14} strokeWidth={1.8} aria-hidden="true" />
    {/if}
    <span class="min-w-0 truncate">{label}</span>
  </button>

  {#if open}
    <div
      id="conversation-picker-panel"
      class="fixed left-[8px] right-[8px] top-[36px] z-50 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--popover)] p-[8px] text-[var(--popover-foreground)] shadow-[0_6px_22px_rgb(0_0_0/28%)]"
      role="dialog"
      aria-label="Load a past conversation"
    >
      <div class="mb-[8px] flex items-center gap-[6px]">
        <button
          class="btn h-[22px] min-w-0 flex-none gap-[6px] rounded-[4px] border-0 bg-transparent px-[6px] text-[11px]! text-[var(--foreground)] hover:enabled:bg-[var(--accent)]"
          data-variant="ghost"
          type="button"
          title="Start a conversation with no stored history"
          disabled={restoring}
          onclick={() => {
            onNewSession()
            onClose()
          }}
        >
          <Plus class="flex-none" size={12} strokeWidth={1.9} aria-hidden="true" />
          <span class="min-w-0 truncate">New conversation</span>
        </button>
        <!-- The two icon controls sit at the far edge, so the row reads as one action on the left and the panel's controls on the right. -->
        <button
          class="btn ml-auto h-[22px] w-[22px] p-0 text-[var(--muted-foreground)] hover:enabled:bg-[var(--accent)] hover:enabled:text-[var(--foreground)]"
          data-variant="ghost"
          data-size="icon"
          type="button"
          title="Refresh the list from Phoenix"
          aria-label="Refresh the list from Phoenix"
          disabled={loading}
          onclick={onRefresh}
        >
          <RefreshCw class={loading ? 'animate-spin' : ''} size={12} strokeWidth={1.9} aria-hidden="true" />
        </button>
        <button
          class="btn h-[22px] w-[22px] p-0 text-[var(--muted-foreground)] hover:enabled:bg-[var(--accent)] hover:enabled:text-[var(--foreground)]"
          data-variant="ghost"
          data-size="icon"
          type="button"
          title="Close the list"
          aria-label="Close the list"
          onclick={onClose}
        >
          <X size={12} strokeWidth={1.9} aria-hidden="true" />
        </button>
      </div>

      <input
        class="h-[24px] w-full rounded-[4px] border border-[var(--border)] bg-[var(--input)] px-[6px] text-[11px] text-[var(--foreground)] outline-none placeholder:text-[var(--muted-foreground)]"
        type="text"
        placeholder="Filter by title, project, or id"
        aria-label="Filter conversations"
        value={query}
        bind:this={input}
        oninput={(event: Event) => onQueryChange((event.currentTarget as HTMLInputElement).value)}
      />

      {#if message !== undefined && message.length > 0}
        <p class="mt-[6px] text-[10px] leading-[1.4] text-[var(--muted-foreground)]" role="status">{message}</p>
      {/if}

      <div class="mt-[6px] grid max-h-[min(320px,calc(100vh-190px))] gap-[6px] overflow-y-auto">
        {#if rows.length === 0}
          <p class="px-[6px] py-[6px] text-[10px] leading-[1.4] text-[var(--muted-foreground)]" role="status">
            {loading
              ? 'Loading…'
              : query.trim().length > 0
                ? `No conversation matches “${query.trim()}”.`
                : loaded
                  ? 'No conversation was read from this Phoenix app.'
                  : 'Open the picker to read the list from Phoenix.'}
          </p>
        {:else}
          {#if sections.pinned.length > 0}
            <div class="grid gap-px" role="group" aria-label="Pinned conversations">
              {@render rowList(sections.pinned)}
            </div>
          {/if}

          <!-- Basecoat accordion: a native disclosure, so the reader collapses the long list
               and the filter opens it again when a match lands inside it. -->
          <section class="accordion">
            <details bind:open={restOpen}>
              <summary
                class="items-center gap-[5px] rounded-[4px] bg-[var(--accent)] px-[6px] py-[4px] text-[9px] uppercase tracking-[.08em] text-[var(--muted-foreground)] no-underline hover:text-[var(--foreground)]"
              >
                All conversations · {sections.rest.length}
                <ChevronDown class="ml-auto" size={11} strokeWidth={2} aria-hidden="true" />
              </summary>
              <section class="mt-[2px] grid gap-px" aria-label="Other conversations">
                {#if sections.rest.length > 0}
                  {@render rowList(sections.rest)}
                {:else}
                  <p class="px-[6px] py-[5px] text-[10px] leading-[1.4] text-[var(--muted-foreground)]" role="status">
                    {query.trim().length > 0 ? `No other conversation matches “${query.trim()}”.` : 'No other conversations.'}
                  </p>
                {/if}
              </section>
            </details>
          </section>
        {/if}
      </div>
    </div>
  {/if}
</div>
