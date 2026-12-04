<script lang="ts">
  import type { ComponentProps } from 'svelte'
  import ConnectionSettings from '../../src/webview/components/ConnectionSettings.svelte'
  import SettingsActions from '../../src/webview/components/SettingsActions.svelte'
  import { connectionDirty } from '../../src/webview/lib/settings-dirty.js'
  import { DEFAULT_OTEL_TRACING_SETTINGS } from '../../src/shared/otel-tracing.js'
  import type { SandboxMode, SidebarSettings } from '../../src/webview/types.js'
  import { hostSettings } from '../fixtures.js'

  let { args }: { args: ComponentProps<typeof ConnectionSettings> } = $props()
  let provider = $state('')
  let baseUrl = $state('')
  let apiKey = $state('')
  let clearApiKey = $state(false)
  let sandboxMode = $state<SandboxMode>('workspace-write')
  let statusText = $state('')
  let statusTone = $state<'success' | 'warning' | ''>('')

  $effect(() => {
    provider = args.provider
    baseUrl = args.baseUrl
    apiKey = args.apiKey
    clearApiKey = args.clearApiKey
    sandboxMode = args.sandboxMode
  })

  // The args are the saved settings the page was loaded from, so a story opens
  // clean and one typed edit makes Save available.
  const saved = $derived<SidebarSettings>({ ...hostSettings, provider: args.provider, baseUrl: args.baseUrl, sandboxMode: args.sandboxMode, tracing: undefined })
  const dirty = $derived(connectionDirty(saved, { provider, baseUrl, sandboxMode, apiKey, clearApiKey, tracing: DEFAULT_OTEL_TRACING_SETTINGS }))

  function handleStatus(text: string, tone: 'success' | 'warning' | ''): void {
    statusText = text
    statusTone = tone
    args.onStatus(text, tone)
  }

  function discard(): void {
    provider = args.provider
    baseUrl = args.baseUrl
    apiKey = ''
    clearApiKey = false
    sandboxMode = args.sandboxMode
    statusText = 'Changes discarded.'
    statusTone = ''
  }
</script>

<div class="mx-auto grid w-full max-w-[520px] gap-3">
  <div class="flex flex-none items-center gap-[9px] border-b border-[var(--border)] pb-1">
    <h2 class="min-w-0 flex-1 truncate text-[16px] tracking-[-.025em]">Connection Settings</h2>
    <SettingsActions
      saveLabel="Save connection settings"
      busyLabel="Applying…"
      busy={args.settingsRestarting}
      {dirty}
      onSave={() => args.onSave()}
      onDiscard={discard}
    />
  </div>
  <ConnectionSettings
    {...args}
    bind:provider
    bind:baseUrl
    bind:apiKey
    bind:clearApiKey
    bind:sandboxMode
    {dirty}
    onStatus={handleStatus}
  />
  <p class="m-0 min-h-4 text-[10px] text-[var(--muted-foreground)]" class:success={statusTone === 'success'} class:warning={statusTone === 'warning'} role="status">{statusText}</p>
</div>
