<script lang="ts">
  import { untrack } from 'svelte'
  import ToolsSettings from '../../src/webview/components/ToolsSettings.svelte'
  import SettingsActions from '../../src/webview/components/SettingsActions.svelte'
  import { toolsDirty } from '../../src/webview/lib/settings-dirty.js'

  interface Props {
    /** The bundles the story opens with. */
    disabled?: string[]
    /** The list treated as saved, so a story that opens with an edit reads dirty. */
    saved?: string[]
    saving?: boolean
    onSave?: () => void
  }

  let { disabled = [], saved = [], saving = false, onSave = () => {} }: Props = $props()
  let draft = $state<string[]>([])

  // Replays the story args into a local draft; untrack keeps the write from
  // re-triggering this effect.
  $effect(() => {
    const snapshot = $state.snapshot(disabled)
    untrack(() => { draft = [...snapshot] })
  })

  // The saved list is the baseline: a story that opens with an edit reads as
  // dirty, and one that matches the saved list reads as clean.
  const dirty = $derived(toolsDirty(saved, draft))
</script>

<div class="settings-view h-[620px]">
  <div class="mb-[14px] flex flex-none items-center gap-[9px] border-b border-[var(--border)] pb-1">
    <h2 class="min-w-0 flex-1 truncate text-[16px] tracking-[-.025em]">Tools</h2>
    <SettingsActions
      saveLabel="Save tools"
      busyLabel="Saving…"
      busy={saving}
      {dirty}
      {onSave}
      onDiscard={() => { draft = [...saved] }}
    />
  </div>
  <ToolsSettings bind:disabled={draft} {saving} {dirty} {onSave} />
</div>
