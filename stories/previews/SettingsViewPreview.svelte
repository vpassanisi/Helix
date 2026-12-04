<script lang="ts">
  import SettingsView from '../../src/webview/components/SettingsView.svelte'
  import SettingsActions from '../../src/webview/components/SettingsActions.svelte'
  import AboutSettings from '../../src/webview/components/AboutSettings.svelte'
  import ConnectionSettings from '../../src/webview/components/ConnectionSettings.svelte'
  import ModelsSettings from '../../src/webview/components/ModelsSettings.svelte'
  import TracingSettings from '../../src/webview/components/TracingSettings.svelte'
  import { SettingsPageState } from '../../src/webview/lib/settings-page.svelte.js'
  import { ModelCatalogState } from '../../src/webview/lib/model-catalog.svelte.js'
  import type { SettingsPage } from '../../src/webview/types.js'
  import { discoveredModels as discoveredFixture, hostSettings, modelOptionLabel, models } from '../fixtures.js'
  import manifest from '../../package.json'

  interface Props {
    page: SettingsPage
    status: string
    tone: 'success' | 'warning' | ''
    /** Seeds one edit, so a story can show the header's Save enabled. */
    edited: boolean
  }

  let { page, status = '', tone = '', edited = false }: Props = $props()

  // The connection page is driven by the real controller, so the story exercises
  // the same bindings App uses: page title, status line, header actions, and draft
  // round-trips against the settings the Host reports as saved.
  const state = new SettingsPageState()
  const catalog = new ModelCatalogState()
  catalog.applyCatalog(models)
  catalog.applyDiscovered(discoveredFixture)
  $effect(() => {
    state.loadConnection(hostSettings)
    if (edited) {
      if (page === 'connection') state.provider = `${hostSettings.provider}-edited`
      if (page === 'tracing') state.tracing = { ...state.tracing, enabled: true, serviceName: 'helix-dev' }
      if (page === 'models') catalog.drafts = catalog.drafts.map((draft, index) => index === 0 ? { ...draft, systemInstructions: 'Prefer the grep tool over reading whole files.' } : draft)
    }
    state.open(page)
    state.setStatus(status, tone)
  })

  /** The header actions for the open page: Save only where a save would write. */
  interface HeaderActions {
    saveLabel: string
    busyLabel: string
    busy: boolean
    dirty: boolean
    onSave: () => void
    onDiscard: () => void
  }

  const headerActions = $derived.by((): HeaderActions | undefined => {
    if (page === 'about') return undefined
    const discard = () => {
      state.resetDrafts(page, hostSettings)
      if (page === 'models') catalog.resetDrafts()
      state.setStatus('Changes discarded.', '')
    }
    if (page === 'models') return { saveLabel: 'Save models', busyLabel: 'Saving…', busy: catalog.catalogSaving, dirty: catalog.dirty, onSave: () => state.setStatus(`Saving ${catalog.drafts.length} models…`, 'warning'), onDiscard: discard }
    if (page === 'tracing') return { saveLabel: 'Save tracing settings', busyLabel: 'Applying…', busy: state.restarting, dirty: state.dirty(page, hostSettings), onSave: () => state.setStatus(`Save queued: export ${state.tracing.enabled ? 'on' : 'off'}, ${state.tracing.endpoints.length} destinations.`, 'success'), onDiscard: discard }
    return { saveLabel: 'Save connection settings', busyLabel: 'Applying…', busy: state.restarting, dirty: state.dirty(page, hostSettings), onSave: () => state.setStatus(`Save queued for ${state.provider || 'the empty route'}.`, 'success'), onDiscard: discard }
  })

  const info = { name: manifest.displayName, version: manifest.version, vscodeVersion: '1.100.0', license: manifest.license }
</script>

<div class="shell">
  <SettingsView title={state.title(page)} status={state.status} tone={state.tone} onClose={() => {}}>
    {#snippet actions()}
      {#if headerActions !== undefined}
        <SettingsActions {...headerActions} />
      {/if}
    {/snippet}
    {#if page === 'connection'}
      <ConnectionSettings
        bind:provider={state.provider}
        bind:baseUrl={state.baseUrl}
        bind:apiKey={state.apiKey}
        bind:clearApiKey={state.clearApiKey}
        bind:sandboxMode={state.sandboxMode}
        apiKeyConfigured={hostSettings.apiKeyConfigured}
        settingsRestarting={state.restarting}
        dirty={state.dirty(page, hostSettings)}
        onSave={() => headerActions?.onSave()}
        onStatus={(text, tone) => state.setStatus(text, tone)}
      />
    {:else if page === 'tracing'}
      <TracingSettings
        bind:tracing={state.tracing}
        settingsRestarting={state.restarting}
        dirty={state.dirty(page, hostSettings)}
        onSave={() => headerActions?.onSave()}
      />
    {:else if page === 'models'}
      <ModelsSettings
        bind:modelDrafts={catalog.drafts}
        discoveredModels={catalog.discovered}
        modelsLoading={catalog.loading}
        modelsError={catalog.error}
        modelCatalogLoading={catalog.catalogLoading}
        modelCatalogSaving={catalog.catalogSaving}
        modelCatalogError={catalog.catalogError}
        dirty={catalog.dirty}
        {modelOptionLabel}
        onAddModel={(id) => {
          const result = catalog.addDiscovered(id)
          if (result.outcome === 'exists') state.setStatus(`Model "${result.label}" is already in the catalog.`, 'warning')
          if (result.outcome === 'added') state.setStatus(`Added ${result.label}. Edit its details, then save models.`, 'success')
        }}
        onRefreshModels={() => {
          catalog.beginRefresh()
          catalog.applyDiscovered(discoveredFixture)
        }}
        onStatus={(text, tone) => state.setStatus(text, tone)}
      />
    {:else}
      <AboutSettings {info} />
    {/if}
  </SettingsView>
</div>
