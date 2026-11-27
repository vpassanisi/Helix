<script lang="ts">
  import { Check } from '@lucide/svelte'
  import {
    OTEL_RESYNC_TRIGGERS,
    type OtelTracingResyncTrigger,
    type OtelTracingSettings,
  } from '../../shared/otel-tracing.js'

  interface Props {
    tracing: OtelTracingSettings
  }

  let { tracing = $bindable<OtelTracingSettings>() }: Props = $props()

  /** Trigger names are camelCase settings keys; the labels are what a reader sees. */
  const TRIGGER_LABELS: Record<OtelTracingResyncTrigger, string> = {
    userMessage: 'User message',
    promptSections: 'Prompt sections',
    toolSet: 'Tool set',
    route: 'Model route',
    compaction: 'Compaction',
    feedback: 'Feedback',
    splice: 'Inbox splice',
    seed: 'End seed',
    surfaceReplace: 'Surface replace',
    runtimeContext: 'Runtime context',
    turnRoot: 'Turn root',
    exportGap: 'Export gap',
    unknownEvent: 'Unknown event',
  }

  /** One line per trigger: what marks the session dirty, and who else catches it. */
  const TRIGGER_HINTS: Record<OtelTracingResyncTrigger, string> = {
    userMessage: 'A user message lands. The next span checkpoints.',
    promptSections: 'A prompt-section hash changed. The structural check also catches it.',
    toolSet: 'The visible tool-set hash changed. The structural check also catches it.',
    route: 'Model or preset selection changed.',
    compaction: 'History compaction rewrote the context.',
    feedback: 'Feedback was recorded on the session.',
    splice: 'An inbox splice replaced surface nodes.',
    seed: 'A session end-seed wrote to the surface.',
    surfaceReplace: 'A surface replace rewrote a range of nodes.',
    runtimeContext: 'A runtime-context snapshot changed: directory, sandbox, approvals, plan mode.',
    turnRoot: 'A new turn opens. On, this checkpoints at every turn.',
    exportGap: 'A counted export shortfall. Entries born since the last checkpoint rebirth.',
    unknownEvent: 'An event outside the DSH catalog, so the safe checkpoint.',
  }

  const MODE_HINTS: Record<OtelTracingSettings['inputMessagesMode'], string> = {
    full: 'Every span repeats the captured context. One dropped span loses that turn only, and most of a long prompt is destroyed by the byte cap.',
    refs: 'Each message publishes once per conversation, as a short content hash, and the input messages attribute stays off. A checkpoint span carries the full ordered list. Vendor dashboards show an empty prompt; a ref resolver rebuilds it from the conversation.',
  }

  /** Entry cap presets: powers of two inside the plugin's 64 to 65536 window. */
  const ENTRY_CAP_PRESETS = [256, 512, 1024, 2048, 4096, 8192, 16384, 32768, 65536]

  /** Every whole number of hex characters the plugin accepts, 8 to 16. */
  const REF_HASH_LENGTH_PRESETS = [8, 9, 10, 11, 12, 13, 14, 15, 16]

  /** An out-of-range stored value is listed as its own option, so the UI never rewrites it. */
  const refHashLengthOptions = $derived(
    REF_HASH_LENGTH_PRESETS.includes(tracing.refHashLength)
      ? REF_HASH_LENGTH_PRESETS
      : [...REF_HASH_LENGTH_PRESETS, tracing.refHashLength].sort((a, b) => a - b),
  )

  /** A stored value outside the presets stays visible as its own option, so the UI never rewrites it. */
  const entryCapOptions = $derived(
    ENTRY_CAP_PRESETS.includes(tracing.messageEntryMaxBytes)
      ? ENTRY_CAP_PRESETS
      : [...ENTRY_CAP_PRESETS, tracing.messageEntryMaxBytes].sort((a, b) => a - b),
  )

  let refsMode = $derived(tracing.inputMessagesMode !== 'full')
  let allTriggers = $derived(tracing.resyncOn.length === OTEL_RESYNC_TRIGGERS.length)

  /** Rebuilds the trigger list in the canonical order so the saved array stays stable. */
  function toggleTrigger(trigger: OtelTracingResyncTrigger, checked: boolean): void {
    const selected = new Set(tracing.resyncOn)
    if (checked) selected.add(trigger)
    else selected.delete(trigger)
    tracing = { ...tracing, resyncOn: OTEL_RESYNC_TRIGGERS.filter((name) => selected.has(name)) }
  }

  function setTriggers(checked: boolean): void {
    tracing = { ...tracing, resyncOn: checked ? [...OTEL_RESYNC_TRIGGERS] : [] }
  }
</script>

<fieldset class="m-0 min-w-0 border-0 border-t border-[var(--border)] p-0 pt-[8px]">
  <legend class="mb-[5px] text-[10px] font-semibold text-[var(--foreground)]">Message content refs</legend>

  <div class="grid gap-[10px]">
    <div class="grid gap-1.5 min-w-0" role="group">
      <label for="otel-input-messages-mode">Input messages</label>
      <small class="text-[var(--muted-foreground)] text-[9px] leading-[1.4]">{MODE_HINTS[tracing.inputMessagesMode]}</small>
      <select id="otel-input-messages-mode" class="select" bind:value={tracing.inputMessagesMode}>
        <option value="full">Full — repeat the context on every span</option>
        <option value="refs">Refs — publish each message once</option>
      </select>
    </div>

    {#if refsMode}
      <div class="grid gap-1.5 min-w-0" role="group">
        <label for="otel-ref-encoding">Ref encoding</label>
        <small class="text-[var(--muted-foreground)] text-[9px] leading-[1.4]">Base64url packs a full list to 8 characters per ref. Hex emits a queryable string array.</small>
        <select id="otel-ref-encoding" class="select" bind:value={tracing.refEncoding}>
          <option value="base64url">Base64url — 8 characters per ref</option>
          <option value="hex">Hex — queryable string array</option>
        </select>
      </div>

      <div class="grid gap-1.5 min-w-0" role="group">
        <label for="otel-resync-cadence">Checkpoint every (spans)</label>
        <small class="text-[var(--muted-foreground)] text-[9px] leading-[1.4]">Chat spans without a checkpoint before a span carries the full ordered ref list again. Counted across the conversation. 0 checkpoints only at session start.</small>
        <input id="otel-resync-cadence" class="input" type="number" min="0" max="100000" step="1" bind:value={tracing.maxSpansBetweenResyncs} />
      </div>

      <div class="grid gap-1.5 min-w-0" role="group">
        <label for="otel-ref-hash-length">Ref hash length</label>
        <small class="text-[var(--muted-foreground)] text-[9px] leading-[1.4]">Hex characters of the truncated SHA-256 ref. Each character carries 4 bits.</small>
        <select id="otel-ref-hash-length" class="select" bind:value={tracing.refHashLength}>
          {#each refHashLengthOptions as chars (chars)}
            <option value={chars}>{chars} hex · {chars * 4} bits</option>
          {/each}
        </select>
      </div>

      <div class="grid gap-1.5 min-w-0" role="group">
        <label for="otel-entry-max-bytes">Entry cap (bytes)</label>
        <small class="text-[var(--muted-foreground)] text-[9px] leading-[1.4]">Cap applied to each entry before hashing, so a ref names exactly the published bytes.</small>
        <select id="otel-entry-max-bytes" class="select" bind:value={tracing.messageEntryMaxBytes}>
          {#each entryCapOptions as bytes (bytes)}
            <option value={bytes}>{bytes}</option>
          {/each}
        </select>
      </div>

      <div class="grid gap-1.5 min-w-0" role="group">
        <label for="otel-watermark-entries">Watermark entries</label>
        <small class="text-[var(--muted-foreground)] text-[9px] leading-[1.4]">Published entries the conversation remembers. The least recently named entry evicts, and an evicted entry republishes at the next span that names it.</small>
        <input id="otel-watermark-entries" class="input" type="number" min="64" max="65536" step="64" bind:value={tracing.watermarkMaxEntries} />
      </div>

      <div class="grid gap-1.5 min-w-0" role="group">
        <small class="text-[var(--muted-foreground)] text-[9px] leading-[1.4]">One user turn is one trace. Each entry publishes once, at its birth span; a checkpoint marks the full context in refs; the conversation's pooled traces rebuild any span's context.</small>
      </div>
    {/if}

    <div class="grid gap-[6px] min-w-0">
      {#if refsMode}
        <div class="flex items-center justify-between gap-2" role="group" data-orientation="horizontal">
          <label for="otel-export-gap-resyncs">Checkpoint after an export gap</label>
          <input id="otel-export-gap-resyncs" class="input h-[14px] w-[24px] min-w-0 flex-none p-0" type="checkbox" role="switch" data-size="sm" bind:checked={tracing.exportGapResyncs} />
        </div>
      {/if}
      <div class="flex items-center justify-between gap-2" role="group" data-orientation="horizontal">
        <label for="otel-capture-prompt-sections">Prompt section refs</label>
        <input id="otel-capture-prompt-sections" class="input h-[14px] w-[24px] min-w-0 flex-none p-0" type="checkbox" role="switch" data-size="sm" bind:checked={tracing.captureSystemPromptSections} />
      </div>
    </div>

    {#if refsMode}
      <div class="grid gap-[6px] min-w-0" role="group" aria-label="Resync triggers">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[10px] font-semibold text-[var(--foreground)]">Resync on</span>
          <span class="flex items-center gap-1">
            <button class="btn px-[6px] text-[9px]" data-variant="ghost" type="button" onclick={() => setTriggers(true)}>All</button>
            <button class="btn px-[6px] text-[9px]" data-variant="ghost" type="button" onclick={() => setTriggers(false)}>None</button>
          </span>
        </div>
        <div class="grid grid-cols-2 gap-x-[8px] gap-y-[8px] [@media(max-width:360px)]:grid-cols-1">
          {#each OTEL_RESYNC_TRIGGERS as trigger (trigger)}
            <div class="flex items-center justify-between gap-2 min-w-0" role="group" data-orientation="horizontal">
              <span class="grid gap-[1px] min-w-0">
                <label for={`otel-resync-${trigger}`}>{TRIGGER_LABELS[trigger]}</label>
                <small class="text-[var(--muted-foreground)] text-[9px] leading-[1.4]">{TRIGGER_HINTS[trigger]}</small>
              </span>
              <input
                id={`otel-resync-${trigger}`}
                class="input h-[14px] w-[24px] min-w-0 flex-none p-0"
                type="checkbox"
                role="switch"
                data-size="sm"
                checked={tracing.resyncOn.includes(trigger)}
                onchange={(event) => toggleTrigger(trigger, (event.currentTarget as HTMLInputElement).checked)}
              />
            </div>
          {/each}
        </div>
        <small class="text-[var(--muted-foreground)] text-[9px] leading-[1.4]">
          {#if allTriggers}
            Every event trigger is on. A checkpoint lands on the earliest span the change allows, and each turn opens one.
          {:else}
            {tracing.resyncOn.length === 0
              ? 'No event triggers. The structural checks and session start still checkpoint, so the guarantee never depends on an event name.'
              : `${tracing.resyncOn.length} of ${OTEL_RESYNC_TRIGGERS.length} event triggers on. The structural checks and session start always checkpoint.`}
          {/if}
        </small>
      </div>
    {/if}

    {#if refsMode && tracing.captureSystemPromptSections && !tracing.capturePrompts}
      <small class="flex items-center gap-1 text-[var(--muted-foreground)] text-[9px] leading-[1.4]"><Check size={10} strokeWidth={1.8} /> Prompt section refs need Captured content → Prompts, otherwise no message is published.</small>
    {/if}
    {#if !refsMode}
      <small class="text-[var(--muted-foreground)] text-[9px] leading-[1.4]">Prompt section refs apply to the refs mode. The Max captured length setting caps this mode.</small>
    {/if}
  </div>
</fieldset>
