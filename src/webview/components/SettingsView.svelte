<script lang="ts">
  import { ArrowLeft } from '@lucide/svelte'
  import type { Snippet } from 'svelte'

  interface Props {
    title: string
    status: string
    tone: 'success' | 'warning' | ''
    onClose: () => void
    /**
     * The page's own commands, drawn at the far edge of the sticky header. A
     * page that saves passes Save and Discard here; a page with nothing to save
     * passes nothing, and the header carries only the back button.
     */
    actions?: Snippet
    children: Snippet
  }

  let { title, status, tone, onClose, actions, children }: Props = $props()

  /** The status line keeps its height; a save outcome tints the text. */
  const statusClass = $derived(
    `flex-none min-h-[30px] mt-3.5 text-[10px] leading-[1.45] ${
      tone === 'success' ? 'text-[#cfcfcf]' : tone === 'warning' ? 'text-[#d0d0d0]' : 'text-[var(--muted-foreground)]'
    }`,
  )
</script>

<!-- The page scrolls sideways over nothing: the axis is clipped, so a control
     that cannot shrink at a narrow width stays put instead of adding a second
     scrollbar. Vertical scrolling is untouched. -->
<section class="flex flex-1 min-h-0 flex-col overflow-x-clip overflow-y-auto px-3.5 pb-5" aria-labelledby="settings-heading">
  <!-- The header's border and background run edge to edge. The overhang uses the
       same scale as the section's own padding, so it matches at every font size:
       a fixed pixel overhang on a rem padding leaves a few pixels to scroll
       sideways, and the webview's root font size is not 16px. -->
  <div class="sticky top-0 z-20 flex flex-none items-center gap-[9px] -mx-3.5 mb-[18px] border-b border-[var(--border)] bg-[var(--background)] px-3.5 py-1 [&_h2]:text-[16px] [&_h2]:tracking-[-.025em]">
    <button class="btn h-[27px] w-[28px] flex-none p-0" data-variant="ghost" data-size="icon" type="button" aria-label="Back to chat" title="Back to chat" onclick={onClose}>
      <ArrowLeft size={15} strokeWidth={1.8} />
    </button>
    <div class="min-w-0 flex-1">
      <h2 id="settings-heading" class="truncate" title={title}>{title}</h2>
    </div>
    {#if actions !== undefined}
      <div class="flex flex-none items-center gap-[5px]">
        {@render actions()}
      </div>
    {/if}
  </div>

  {@render children()}

  <p class={statusClass} role="status">{status}</p>
</section>
