<script lang="ts">
  import { ChevronDown, CircleAlert } from '@lucide/svelte'
  import { compactionDetail, compactionTitle, type CompactionEntry } from '../../shared/compaction-history.js'

  interface Props {
    /**
     * The marker's kind. `compaction` is a run the context did; `history` is a
     * conversation read back from Phoenix, which the rule marks in grey.
     */
    variant?: 'compaction' | 'history'
    /** The compaction run. Required for the `compaction` variant. */
    entry?: CompactionEntry
    subagent?: boolean
    /** The words in the rule, for the `history` variant. */
    label?: string
    /**
     * The report under the rule, for the `history` variant. It starts collapsed,
     * as the changes panel does: the rule is the marker, the report is one click away.
     */
    detail?: string
    /**
     * Whether the report starts shown. The card owns the open state from then on,
     * so a click does not write to the row that rendered it.
     */
    open?: boolean
  }

  let { variant = 'compaction', entry, subagent = false, label, detail, open = false }: Props = $props()

  /**
   * Collapsed until the reader clicks the rule, as the changes panel is. The prop
   * seeds this on purpose: from then the card owns the open state, so a click
   * never writes to the row that rendered it.
   */
  // svelte-ignore state_referenced_locally
  let shown = $state(open)

  const active = $derived(variant === 'compaction' && entry?.status === 'running')
  const failed = $derived(variant === 'compaction' && entry?.status === 'failed')
  /** A restored conversation sits outside the live context flow, so it is grey. */
  const compactionColor = $derived(variant === 'history' ? 'var(--muted-foreground)'
    : entry?.status === 'running' ? 'var(--brand-gold)'
      : entry?.status === 'failed' ? 'var(--tool-failed-border)'
        : entry?.status === 'interrupted' ? 'var(--muted-foreground)' : 'var(--thinking-border)')
  const title = $derived(variant === 'history' ? label ?? 'History loaded' : entry === undefined ? '' : compactionTitle(entry))
  const detailText = $derived(variant === 'history' ? detail ?? '' : entry === undefined ? '' : compactionDetail(entry))
  /** The rule: it reaches both edges and fades out, breaking for the words in the middle. */
  const ruleClass = `flex items-center justify-center gap-[9px] text-[9px] font-semibold tracking-[.14em] whitespace-nowrap uppercase before:content-[''] before:flex-1 before:min-w-3 before:h-px before:bg-[linear-gradient(90deg,transparent,color-mix(in_srgb,var(--compaction-color)_42%,var(--border)))] after:content-[''] after:flex-1 after:min-w-3 after:h-px after:bg-[linear-gradient(90deg,color-mix(in_srgb,var(--compaction-color)_42%,var(--border)),transparent)] [.active_&]:before:animate-compaction-rule-pulse [.active_&]:after:animate-compaction-rule-pulse motion-reduce:before:animate-none motion-reduce:after:animate-none`
  /** The chevron turns with the report, as the changes panel's does. */
  const chevronClass = $derived(`flex-none transition-transform duration-[180ms] ease-[ease] motion-reduce:transition-none ${shown ? 'rotate-180' : ''}`)
</script>

<!-- A mode-rule-style marker: the line reaches both edges and fades out, breaking for the
     status label; the detail sits on its own line below once the run settles. While compaction is
     running only the pulsing line and title show, and a failed marker keeps a small alert icon.
     The `history` variant is settled and grey from the start, and its report opens on a click. -->
<div
  class="grid gap-[3px] px-2.5 text-[var(--compaction-color,var(--thinking-border))]"
  style={`--compaction-color: ${compactionColor}`}
  class:active
  role="status"
  aria-live="polite"
  aria-busy={active}
>
  {#if variant === 'history'}
    <button
      class={`btn border-0 bg-transparent px-0 hover:enabled:text-[var(--foreground)] ${ruleClass}`}
      data-variant="ghost"
      type="button"
      aria-expanded={shown}
      title={shown ? 'Hide what was loaded' : 'Show what was loaded'}
      onclick={() => { shown = !shown }}
    >
      <span>{title}</span>
      <ChevronDown class={chevronClass} size={11} strokeWidth={2} aria-hidden="true" />
    </button>
    <div class="grid [transition:grid-template-rows_.2s_ease,opacity_.15s_ease] motion-reduce:transition-none {shown ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'}">
      <div class="min-h-0 overflow-hidden">
        {#if detailText !== ''}
          <span class="block pt-[2px] text-[10px] font-normal tracking-0 leading-[1.5] whitespace-pre-line text-left text-[var(--muted-foreground)] [overflow-wrap:anywhere]">{detailText}</span>
        {/if}
      </div>
    </div>
  {:else}
    <div class={ruleClass}>
      {#if failed}
        <CircleAlert class="text-[var(--compaction-color)]" size={14} strokeWidth={1.8} aria-hidden="true" />
      {/if}
      <span>{title}</span>
      {#if subagent}<span class="font-normal text-[var(--muted-foreground)]">Subagent</span>{/if}
    </div>
    {#if !active && detailText !== ''}
      <span class="text-[10px] font-normal tracking-0 leading-[1.5] text-center text-[var(--muted-foreground)] [overflow-wrap:anywhere]">{detailText}</span>
    {/if}
  {/if}
</div>
