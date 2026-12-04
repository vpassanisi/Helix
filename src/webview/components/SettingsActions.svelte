<script lang="ts">
  import { Check, LoaderCircle, RotateCcw } from '@lucide/svelte'

  interface Props {
    /** The full label of the save, for the tooltip: `Save connection settings`. */
    saveLabel: string
    /** True when the page holds an edit the saved settings do not have. */
    dirty: boolean
    /** True while a save is running. */
    busy: boolean
    /** What the save button says while it runs: `Applying…`, `Saving…`. */
    busyLabel: string
    onSave: () => void
    onDiscard: () => void
    /** The full label of the discard, for the tooltip. */
    discardLabel?: string
  }

  let { saveLabel, dirty, busy, busyLabel, onSave, onDiscard, discardLabel = 'Discard changes' }: Props = $props()

  const saveTitle = $derived(busy ? busyLabel : dirty ? saveLabel : `${saveLabel} — no changes to save`)
  const compact = 'btn inline-flex h-[24px] flex-none items-center gap-[5px] px-[7px] py-0 text-[10px]!'
</script>

<button
  class={`${compact} text-[var(--muted-foreground)] hover:enabled:text-[var(--foreground)]`}
  data-variant="ghost"
  type="button"
  title={discardLabel}
  aria-label={discardLabel}
  onclick={onDiscard}
  disabled={!dirty || busy}
>
  <RotateCcw size={12} strokeWidth={1.9} aria-hidden="true" />Discard
</button>
<button
  class={`${compact} border-0 bg-[var(--primary)] font-[650]! text-[var(--primary-foreground)]!`}
  type="button"
  title={saveTitle}
  aria-label={saveLabel}
  onclick={onSave}
  disabled={!dirty || busy}
>
  {#if busy}<LoaderCircle class="animate-spin motion-reduce:animate-none" size={12} strokeWidth={1.9} aria-hidden="true" />{busyLabel}{:else}Save <Check size={12} strokeWidth={1.9} aria-hidden="true" />{/if}
</button>
