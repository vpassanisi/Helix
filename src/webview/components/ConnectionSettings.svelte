<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { Check, ChevronDown, Trash2 } from '@lucide/svelte'
  import FieldHint from './FieldHint.svelte'
  import type { SandboxMode } from '../types.js'

  interface Props {
    provider: string
    baseUrl: string
    apiKey: string
    clearApiKey: boolean
    sandboxMode: SandboxMode
    apiKeyConfigured: boolean
    settingsRestarting: boolean
    /** True when a field holds an edit the saved settings do not have. */
    dirty: boolean
    onSave: () => void
    onStatus: (text: string, tone: 'success' | 'warning' | '') => void
  }

  let {
    provider = $bindable(),
    baseUrl = $bindable(),
    apiKey = $bindable(''),
    clearApiKey = $bindable(false),
    sandboxMode = $bindable<SandboxMode>('workspace-write'),
    apiKeyConfigured,
    settingsRestarting,
    dirty,
    onSave,
    onStatus,
  }: Props = $props()

  let sandboxPickerElement: HTMLDivElement | undefined

  function sandboxModeLabel(mode: SandboxMode = sandboxMode): string {
    if (mode === 'read-only') return 'Read-only'
    if (mode === 'danger-full-access') return 'Danger full access'
    return 'Workspace write'
  }

  function handleSandboxModeChange(event: Event): void {
    const detail = (event as CustomEvent<{ value?: string }>).detail
    const nextMode = detail?.value
    if (nextMode !== 'read-only' && nextMode !== 'workspace-write' && nextMode !== 'danger-full-access') return
    sandboxMode = nextMode
  }

  function clearStoredKey(): void {
    clearApiKey = true
    apiKey = ''
    onStatus('Save settings to remove the stored key.', 'warning')
  }

  onMount(() => {
    void tick().then(() => {
      const basecoat = (window as Window & { basecoat?: { init?: (component: string) => void } }).basecoat
      basecoat?.init?.('select')
      basecoat?.init?.('popover')
      const picker = sandboxPickerElement as (HTMLDivElement & { refresh?: () => void }) | undefined
      picker?.refresh?.()
    })
  })
</script>

<form class="flex-none grid gap-[15px]" onsubmit={(event) => { event.preventDefault(); if (dirty && !settingsRestarting) onSave() }}>
  <fieldset class="m-0 min-w-0 rounded-[var(--composer-radius)] border border-[var(--border)] bg-[var(--composer)] px-[10px] pt-[9px] pb-[10px]">
    <legend class="px-[4px] text-[11px] font-[650] tracking-[.04em] text-[var(--foreground)]">Provider connection</legend>
    <div class="grid gap-[10px]">
      <div class="grid gap-1.5 min-w-0" role="group">
        <div class="flex items-center gap-1">
          <label for="provider">Provider route</label>
          <FieldHint text="The DSH route name Helix registers at startup. Use a lowercase hyphenated name, such as deepseek-official." />
        </div>
        <input id="provider" class="input" type="text" bind:value={provider} placeholder="deepseek-official" />
      </div>

      {#if provider.trim() === 'deepseek-official'}
        <p class="m-0 rounded-[var(--radius)] border border-[#645432] bg-[#201d17] px-[9px] py-2 text-[10px] leading-[1.45] text-[#e2cf9f]" role="status">The direct <code>deepseek-official</code> route uses DSH’s fixed adapter. Model reasoning formats here require an existing <code>llm-pi-ai</code> route; this route will not apply the format settings.</p>
      {/if}

      <div class="grid gap-1.5 min-w-0" role="group">
        <div class="flex items-center gap-1">
          <label for="base-url">API base URL</label>
          <FieldHint text="The provider endpoint, passed to the Harness as DEEPSEEK_BASE_URL. Leave empty to use the provider default." />
        </div>
        <input id="base-url" class="input" type="url" bind:value={baseUrl} placeholder={provider === 'deepseek-official' ? 'https://api.deepseek.com/anthropic' : 'https://api.example.com/v1'} />
      </div>

      <div class="grid gap-1.5 min-w-0" role="group">
        <div class="flex items-center gap-1">
          <label for="api-key">API key</label>
          <FieldHint text="Stored in VS Code SecretStorage and passed to the Harness as DEEPSEEK_API_KEY. Never written to settings.json." />
        </div>
        <div class="flex min-w-0 items-center gap-[6px]">
          <input id="api-key" class="input min-w-0 flex-1" type="password" bind:value={apiKey} oninput={() => { if (apiKey) clearApiKey = false }} placeholder={apiKeyConfigured ? 'Saved key — enter a new key to replace it' : 'Paste an API key'} autocomplete="off" />
          <button class="btn flex-none h-[30px] w-[30px] p-0 text-[var(--muted-foreground)]" data-variant="ghost" data-size="icon" type="button" aria-label="Clear API key" title="Clear API key" onclick={clearStoredKey} disabled={!apiKeyConfigured && !apiKey}>
            <Trash2 size={13} strokeWidth={1.8} />
          </button>
        </div>
        <small class="flex items-center gap-1 text-[#aaa]! text-[10px] leading-[1.4]">
          {#if clearApiKey}<Trash2 size={11} strokeWidth={1.8} /> The saved key will be removed when you save.
          {:else if apiKeyConfigured}<Check size={11} strokeWidth={1.8} /> A key is currently saved.
          {:else}No key saved yet.{/if}
        </small>
      </div>

      <div class="grid gap-1.5 min-w-0" role="group">
        <div class="flex items-center gap-1">
          <label for="sandbox-picker-trigger">Sandbox permissions</label>
          <FieldHint text="The file access the Harness grants the agent. Read-only allows no writes. Workspace write allows edits inside the workspace. Danger full access allows edits anywhere." />
        </div>
        <div id="sandbox-picker" class="select min-w-0 w-full" bind:this={sandboxPickerElement} data-placeholder="Sandbox permissions" onchange={handleSandboxModeChange}>
          <button id="sandbox-picker-trigger" class="btn flex w-full items-center justify-between gap-2" data-variant="outline" type="button" aria-haspopup="listbox" aria-expanded="false" aria-controls="sandbox-picker-listbox">
            <span>{sandboxModeLabel()}</span>
            <ChevronDown size={13} strokeWidth={1.7} />
          </button>
          <div id="sandbox-picker-popover" class="z-[30] w-max min-w-full max-w-[min(260px,calc(100vw-36px))] p-[5px]" data-popover data-side="bottom" data-align="start" aria-hidden="true">
            <div id="sandbox-picker-listbox" class="grid gap-px" role="listbox" aria-orientation="vertical" aria-labelledby="sandbox-picker-trigger">
              <div class="flex min-w-0 items-center rounded-[4px] px-2 py-[7px] text-[10px] leading-[1.3] text-[var(--muted-foreground)] cursor-pointer hover:bg-[var(--accent)] hover:text-[var(--foreground)] [&.active]:bg-[var(--accent)] [&.active]:text-[var(--foreground)] aria-selected:bg-[var(--accent)] aria-selected:text-[var(--foreground)]" role="option" data-value="read-only" aria-selected={sandboxMode === 'read-only' ? 'true' : undefined}><span>Read-only</span></div>
              <div class="flex min-w-0 items-center rounded-[4px] px-2 py-[7px] text-[10px] leading-[1.3] text-[var(--muted-foreground)] cursor-pointer hover:bg-[var(--accent)] hover:text-[var(--foreground)] [&.active]:bg-[var(--accent)] [&.active]:text-[var(--foreground)] aria-selected:bg-[var(--accent)] aria-selected:text-[var(--foreground)]" role="option" data-value="workspace-write" aria-selected={sandboxMode === 'workspace-write' ? 'true' : undefined}><span>Workspace write</span></div>
              <div class="flex min-w-0 items-center rounded-[4px] px-2 py-[7px] text-[10px] leading-[1.3] text-[var(--muted-foreground)] cursor-pointer hover:bg-[var(--accent)] hover:text-[var(--foreground)] [&.active]:bg-[var(--accent)] [&.active]:text-[var(--foreground)] aria-selected:bg-[var(--accent)] aria-selected:text-[var(--foreground)]" role="option" data-value="danger-full-access" aria-selected={sandboxMode === 'danger-full-access' ? 'true' : undefined}><span>Danger full access</span></div>
            </div>
          </div>
          <input type="hidden" name="sandbox-mode" value={sandboxMode} />
        </div>
      </div>
    </div>
  </fieldset>
</form>
