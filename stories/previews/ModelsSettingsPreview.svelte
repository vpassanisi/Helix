<script lang="ts">
  import type { ComponentProps } from 'svelte'
  import ModelsSettings from '../../src/webview/components/ModelsSettings.svelte'
  import SettingsActions from '../../src/webview/components/SettingsActions.svelte'
  import { modelsDraftsDirty } from '../../src/webview/lib/settings-dirty.js'
  import type { ModelEditorDraft } from '../../src/webview/types.js'
  let { args }: { args: ComponentProps<typeof ModelsSettings> } = $props()
  let drafts = $state<ModelEditorDraft[]>([])
  let status = $state('')
  $effect(() => { drafts = structuredClone($state.snapshot(args.modelDrafts)); status = '' })

  // The cards in the args stand in for the saved catalog, so a story opens clean
  // and an edit to a card makes Save available.
  const dirty = $derived(modelsDraftsDirty(args.modelDrafts, drafts))
</script>

<div class="mx-auto grid w-full max-w-[520px] gap-3">
  <div class="flex flex-none items-center gap-[9px] border-b border-[var(--border)] pb-1">
    <h2 class="min-w-0 flex-1 truncate text-[16px] tracking-[-.025em]">Models</h2>
    <SettingsActions
      saveLabel="Save models"
      busyLabel="Saving…"
      busy={args.modelCatalogSaving}
      {dirty}
      onSave={() => { status = 'Models saved.' }}
      onDiscard={() => { drafts = structuredClone($state.snapshot(args.modelDrafts)); status = 'Changes discarded.' }}
    />
  </div>
  <ModelsSettings {...args} bind:modelDrafts={drafts} {dirty}
    onAddModel={(id) => {
      args.onAddModel(id)
      const model = args.discoveredModels.find((entry) => entry.id === id)
      if (!model || drafts.some((entry) => entry.id === id)) return
      const { loaded, ...entry } = model
      drafts = [{ ...entry, key: Math.max(0, ...drafts.map((draft) => draft.key)) + 1,
        reasoningEfforts: entry.reasoningEfforts ?? [], reasoningFormat: 'auto', binaryThinkingMode: 'on',
        acceptsImages: false, chatTemplateKwargsText: '{}', chatTemplateArgsText: '{}', systemInstructions: '' }, ...drafts]
      status = 'Model added.'
    }}
    onStatus={(text, tone) => { args.onStatus(text, tone); status = text }} />
  {#if status}<p class="settings-status" role="status">{status}</p>{/if}
</div>
