<script lang="ts">
  import type { ComponentProps } from 'svelte'
  import McpSettings from '../../src/webview/components/McpSettings.svelte'
  import SettingsActions from '../../src/webview/components/SettingsActions.svelte'
  import { mcpDraftsDirty } from '../../src/webview/lib/settings-dirty.js'
  import type { McpServerDraft } from '../../src/webview/types.js'
  let { args }: { args: ComponentProps<typeof McpSettings> } = $props()
  let servers = $state<McpServerDraft[]>([])
  $effect(() => { servers = structuredClone($state.snapshot(args.mcpServers)) })

  // The servers in the args are the saved list, so a story opens clean and an
  // edit to a field makes Save available.
  const dirty = $derived(mcpDraftsDirty(args.mcpServers, servers))
</script>

<div class="mx-auto grid w-full max-w-[520px] gap-3">
  <div class="flex flex-none items-center gap-[9px] border-b border-[var(--border)] pb-1">
    <h2 class="min-w-0 flex-1 truncate text-[16px] tracking-[-.025em]">MCP Servers</h2>
    <SettingsActions
      saveLabel="Save MCP servers"
      busyLabel="Applying…"
      busy={args.mcpSaving || args.settingsRestarting}
      {dirty}
      onSave={() => args.onSave()}
      onDiscard={() => { servers = structuredClone($state.snapshot(args.mcpServers)) }}
    />
  </div>
  <McpSettings {...args} bind:mcpServers={servers} {dirty} />
</div>
