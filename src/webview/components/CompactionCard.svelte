<script lang="ts">
  import { CircleAlert } from '@lucide/svelte'
  import { compactionDetail, compactionTitle, type CompactionEntry } from '../../shared/compaction-history.js'
  import { exactCount } from '../lib/conversation-format.js'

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
     * The size of the conversation's last prompt, counted by the provider on its
     * last model call. It is the one line under the rule: it says how much context
     * the conversation was carrying, which is what the load reads back.
     */
    contextTokens?: number
  }

  let { variant = 'compaction', entry, subagent = false, label, contextTokens }: Props = $props()

  const active = $derived(variant === 'compaction' && entry?.status === 'running')
  const failed = $derived(variant === 'compaction' && entry?.status === 'failed')
  /**
   * Gold is the colour of the context getting smaller: a running run pulses in
   * gold, a settled summary and a tool-result prune sit in gold. A run that was
   * interrupted, and a restored conversation that sits outside the live context
   * flow, are grey; a failed one is red.
   */
  const compactionColor = $derived(variant === 'history' || entry?.status === 'interrupted' ? 'var(--muted-foreground)'
    : entry?.status === 'failed' ? 'var(--tool-failed-border)' : 'var(--brand-gold)')
  const title = $derived(variant === 'history' ? label ?? 'History loaded' : entry === undefined ? '' : compactionTitle(entry))
  /**
   * The line under the rule. A settled compaction names what the run took; a
   * restored conversation names the size of its last prompt, counted by the
   * provider. That count is exact, and it is what the conversation was carrying
   * when it was read, not a measurement of the messages the load rebuilt.
   */
  const detailText = $derived(variant === 'history'
    ? contextTokens !== undefined && contextTokens > 0 ? `${exactCount(contextTokens)} in its last prompt` : ''
    : entry === undefined || active ? '' : compactionDetail(entry))
  /** The rule: it reaches both edges and fades out, breaking for the words in the middle. */
  const ruleClass = `flex items-center justify-center gap-[9px] text-[9px] font-semibold tracking-[.14em] whitespace-nowrap uppercase before:content-[''] before:flex-1 before:min-w-3 before:h-px before:bg-[linear-gradient(90deg,transparent,color-mix(in_srgb,var(--compaction-color)_42%,var(--border)))] after:content-[''] after:flex-1 after:min-w-3 after:h-px after:bg-[linear-gradient(90deg,color-mix(in_srgb,var(--compaction-color)_42%,var(--border)),transparent)] [.active_&]:before:animate-compaction-rule-pulse [.active_&]:after:animate-compaction-rule-pulse motion-reduce:before:animate-none motion-reduce:after:animate-none`
</script>

<!-- A mode-rule-style marker: the line reaches both edges and fades out, breaking for the
     status label, and one line below names the size of what the rule reports. While compaction
     is running only the pulsing line and title show, and a failed marker keeps a small alert
     icon. The `history` variant is settled and grey from the start. -->
<div
  class="grid gap-[3px] px-2.5 text-[var(--compaction-color,var(--brand-gold))]"
  style={`--compaction-color: ${compactionColor}`}
  class:active
  role="status"
  aria-live="polite"
  aria-busy={active}
>
  <div class={ruleClass}>
    {#if failed}
      <CircleAlert class="text-[var(--compaction-color)]" size={14} strokeWidth={1.8} aria-hidden="true" />
    {/if}
    <span>{title}</span>
    {#if subagent}<span class="font-normal text-[var(--muted-foreground)]">Subagent</span>{/if}
  </div>
  {#if detailText !== ''}
    <span class="text-[10px] font-normal tracking-0 leading-[1.5] text-center text-[var(--muted-foreground)] [overflow-wrap:anywhere]">{detailText}</span>
  {/if}
</div>
