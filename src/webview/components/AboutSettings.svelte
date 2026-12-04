<script lang="ts">
  import type { ExtensionInfo } from '../../shared/extension-info.js'
  let { info }: { info?: ExtensionInfo } = $props()

  /** The same surface the Connection and Tracing pages use: a composer-tinted card,
      a hairline border, and a small uppercase-tracked title in place of a legend. */
  const cardClass =
    'grid gap-[10px] flex-none min-w-0 rounded-[var(--composer-radius)] border border-[var(--border)]' +
    ' bg-[var(--composer)] px-[10px] pt-[9px] pb-[10px]'
  const titleClass = 'm-0 text-[11px] font-[650] tracking-[.04em] text-[var(--foreground)]'
  const rowClass = 'flex flex-wrap items-baseline justify-between gap-x-[14px] gap-y-[5px] py-[10px] text-[11px]'
  const termClass = 'text-[var(--muted-foreground)]'
  const valueClass = 'min-w-0 m-0 text-[var(--foreground)] [overflow-wrap:anywhere]'
</script>

<div class={cardClass}>
  <header class="grid gap-[5px]">
    <h3 class={titleClass}>{info?.name ?? 'Helix'}</h3>
    <p class="m-0 max-w-[38ch] text-[11px] leading-[1.6] text-[var(--muted-foreground)]">A coding assistant for VS Code, powered by DeepSeek Harness. Works with hosted and local models.</p>
  </header>
  <section>
    <dl class="grid m-0 border-t border-[var(--border)] [&>div+div]:border-t [&>div+div]:border-[var(--border)]">
      <div class={rowClass}><dt class={termClass}>Extension version</dt><dd class={valueClass}>{info?.version ?? 'Unavailable'}</dd></div>
      <div class={rowClass}><dt class={termClass}>VS Code version</dt><dd class={valueClass}>{info?.vscodeVersion ?? 'Unavailable'}</dd></div>
      <div class={rowClass}><dt class={termClass}>Runtime</dt><dd class={valueClass}>DeepSeek Harness</dd></div>
      {#if info?.license}<div class={rowClass}><dt class={termClass}>License</dt><dd class={valueClass}>{info.license}</dd></div>{/if}
    </dl>
  </section>
</div>
