<script lang="ts">
  import { Info } from '@lucide/svelte'

  interface Props {
    /** The hint. It opens in the bubble on hover and is read to assistive technology. */
    text: string
    /** Which side of the icon the bubble opens on. */
    side?: 'top' | 'bottom' | 'left' | 'right'
    /** Where the bubble sits along that side. */
    align?: 'start' | 'center' | 'end'
  }

  let { text, side = 'bottom', align = 'start' }: Props = $props()

  /** Basecoat's tooltip is one truncated line. These overrides wrap it into a
      bounded bubble and paint it like the other floating surfaces, so a two
      sentence hint stays readable inside the narrow sidebar. */
  const bubbleClass =
    'before:w-max before:max-w-[min(11.5rem,calc(100vw-24px))] before:h-auto before:whitespace-normal' +
    ' before:overflow-visible before:[text-overflow:clip] before:rounded-[var(--radius-md)] before:border' +
    ' before:border-[var(--border)] before:bg-[var(--popover)] before:text-[var(--popover-foreground)]' +
    ' before:px-[7px] before:py-[5px] before:text-[9.5px] before:leading-[1.45] before:font-normal' +
    ' before:text-start before:shadow-[0_10px_26px_-14px_rgb(0_0_0/0.75)]'
</script>

<span class="relative inline-flex flex-none items-center align-middle text-[11px] leading-none text-[var(--muted-foreground)] transition-colors hover:text-[var(--foreground)]">
  <span class="sr-only">{text}</span>
  <span class={bubbleClass} data-tooltip={text} data-side={side} data-align={align} aria-hidden="true">
    <Info size={11} strokeWidth={1.8} />
  </span>
</span>
