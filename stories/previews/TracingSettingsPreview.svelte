<script lang="ts">
  import type { ComponentProps } from 'svelte'
  import TracingSettings from '../../src/webview/components/TracingSettings.svelte'
  import SettingsActions from '../../src/webview/components/SettingsActions.svelte'
  import { tracingDirty } from '../../src/webview/lib/settings-dirty.js'
  import { DEFAULT_OTEL_TRACING_SETTINGS, type OtelTracingSettings } from '../../src/shared/otel-tracing.js'

  let { args }: { args: ComponentProps<typeof TracingSettings> } = $props()
  let tracing = $state<OtelTracingSettings>({ ...DEFAULT_OTEL_TRACING_SETTINGS })
  let statusText = $state('')

  $effect(() => {
    tracing = structuredClone($state.snapshot(args.tracing))
  })

  // The tracing in the args is what the Host reports as saved, so a story opens
  // clean and a change to a control makes Save available.
  const dirty = $derived(tracingDirty(args.tracing, tracing))

  function handleSave(): void {
    // The card owns the draft, so the story reports what the save would carry.
    const destinations = tracing.endpoints.length
    statusText = `Save queued for ${destinations} destination${destinations === 1 ? '' : 's'}, export ${tracing.enabled ? 'on' : 'off'}.`
    args.onSave()
  }

  function discard(): void {
    tracing = structuredClone($state.snapshot(args.tracing))
    statusText = 'Changes discarded.'
  }
</script>

<div class="mx-auto grid w-full max-w-[520px] gap-3">
  <div class="flex flex-none items-center gap-[9px] border-b border-[var(--border)] pb-1">
    <h2 class="min-w-0 flex-1 truncate text-[16px] tracking-[-.025em]">Tracing</h2>
    <SettingsActions
      saveLabel="Save tracing settings"
      busyLabel="Applying…"
      busy={args.settingsRestarting}
      {dirty}
      onSave={handleSave}
      onDiscard={discard}
    />
  </div>
  <TracingSettings {...args} bind:tracing {dirty} onSave={handleSave} />
  <p class="m-0 min-h-4 text-[10px] text-[var(--muted-foreground)]" role="status">{statusText}</p>
</div>
