<script lang="ts">
  import { onMount, tick } from 'svelte'
  import { Check, Plus, Trash2 } from '@lucide/svelte'
  import FieldHint from './FieldHint.svelte'
  import OtelMessageRefsSettings from './OtelMessageRefsSettings.svelte'
  import { DEFAULT_OTEL_TRACING_ENDPOINT, type OtelTracingSettings } from '../../shared/otel-tracing.js'

  interface Props {
    tracing: OtelTracingSettings
    settingsRestarting: boolean
    /** True when the draft differs from the saved tracing settings. */
    dirty: boolean
    onSave: () => void
  }

  let {
    tracing = $bindable<OtelTracingSettings>(),
    settingsRestarting,
    dirty,
    onSave,
  }: Props = $props()

  function addOtelEndpoint(): void {
    const id = globalThis.crypto?.randomUUID?.() ?? `endpoint-${Date.now()}-${Math.random().toString(36).slice(2)}`
    tracing = { ...tracing, endpoints: [...tracing.endpoints, { ...DEFAULT_OTEL_TRACING_ENDPOINT, id }] }
  }

  function removeOtelEndpoint(index: number): void {
    tracing = { ...tracing, endpoints: tracing.endpoints.filter((_, endpointIndex) => endpointIndex !== index) }
  }

  function changeOtelAuthMethod(endpoint: OtelTracingSettings['endpoints'][number], event: Event): void {
    const value = (event.currentTarget as HTMLSelectElement).value
    if (value !== 'none' && value !== 'bearer' && value !== 'api-key') return
    endpoint.authMethod = value
    if (value === 'none') {
      endpoint.credentialDraft = ''
      endpoint.clearCredential = false
    }
  }

  function clearOtelCredential(endpoint: OtelTracingSettings['endpoints'][number]): void {
    endpoint.credentialDraft = ''
    endpoint.clearCredential = endpoint.credentialConfigured
  }

  /** Every destination and reference control is a Basecoat select, so the page
      initializes them once its own markup is mounted. */
  onMount(() => {
    void tick().then(() => {
      const basecoat = (window as Window & { basecoat?: { init?: (component: string) => void } }).basecoat
      basecoat?.init?.('select')
    })
  })
</script>

<form class="flex-none grid gap-[15px]" onsubmit={(event) => { event.preventDefault(); if (dirty && !settingsRestarting) onSave() }}>
  <fieldset class="m-0 min-w-0 rounded-[var(--composer-radius)] border border-[var(--border)] bg-[var(--composer)] px-[10px] pt-[9px] pb-[10px]">
    <legend class="px-[4px] text-[11px] font-[650] tracking-[.04em] text-[var(--foreground)]">OpenTelemetry tracing</legend>
    <div class="grid gap-[10px]">
      <div class="flex items-center gap-2" role="group" data-orientation="horizontal">
        <span class="flex items-center gap-1">
          <label for="otel-enabled">Export runtime traces</label>
          <FieldHint align="center" text="Send DSH traces to an OTLP collector." />
        </span>
        <input id="otel-enabled" class="input h-[14px] w-[24px] min-w-0 flex-none p-0" type="checkbox" role="switch" data-size="sm" bind:checked={tracing.enabled} />
      </div>

      <div class="grid gap-[7px]">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[10px] font-semibold text-[var(--foreground)]">Destinations</span>
          <button class="btn inline-flex h-[26px] items-center gap-1 px-[7px] text-[10px]" data-variant="outline" type="button" onclick={addOtelEndpoint}>
            <Plus size={12} strokeWidth={1.8} /> Add endpoint
          </button>
        </div>
        {#if tracing.endpoints.length === 0}
          <small class="text-[var(--muted-foreground)] text-[10px] leading-[1.4]">Add one or more OTLP destinations. Each trace is sent to every destination.</small>
        {/if}
        {#each tracing.endpoints as endpoint, index (index)}
          <section class="grid min-w-0 gap-[8px] rounded-[var(--composer-radius)] border border-[var(--border)] px-[9px] py-[8px]" aria-label={`OTLP destination ${index + 1}`}>
            <div class="flex items-center justify-between gap-2">
              <span class="flex items-center gap-1 text-[10px] font-semibold text-[var(--foreground)]">Destination {index + 1}
                <FieldHint text="HTTP URLs include /v1/traces. Credentials are kept in VS Code SecretStorage and sent only to this destination." />
              </span>
              <button class="btn flex h-[26px] w-[26px] items-center justify-center p-0 text-[var(--muted-foreground)]" data-variant="ghost" data-size="icon" type="button" aria-label={`Remove destination ${index + 1}`} title={`Remove destination ${index + 1}`} onclick={() => removeOtelEndpoint(index)}>
                <Trash2 size={12} strokeWidth={1.8} />
              </button>
            </div>
            <div class="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-start gap-[9px] [@media(max-width:360px)]:grid-cols-1">
              <div class="grid gap-1.5 min-w-0" role="group">
                <label for={`otel-endpoint-${index}`}>Endpoint</label>
                <input id={`otel-endpoint-${index}`} class="input" type="text" bind:value={endpoint.url} placeholder="https://collector.example/v1/traces or collector:4317" autocomplete="off" spellcheck="false" />
              </div>
              <div class="grid gap-1.5 min-w-0" role="group">
                <label for={`otel-protocol-${index}`}>Protocol</label>
                <select id={`otel-protocol-${index}`} class="select w-full min-w-0" bind:value={endpoint.protocol}>
                  <option value="http/protobuf">HTTP / Protobuf</option>
                  <option value="grpc">gRPC</option>
                </select>
              </div>
            </div>
            <div class="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-start gap-[9px] [@media(max-width:360px)]:grid-cols-1">
              <div class="grid gap-1.5 min-w-0" role="group">
                <label for={`otel-auth-${index}`}>Authentication</label>
                <select id={`otel-auth-${index}`} class="select w-full min-w-0" value={endpoint.authMethod} onchange={(event) => changeOtelAuthMethod(endpoint, event)}>
                  <option value="none">None</option>
                  <option value="bearer">Bearer token</option>
                  <option value="api-key">API key header</option>
                </select>
              </div>
              <div class="grid gap-1.5 min-w-0" role="group">
                <label for={`otel-timeout-${index}`}>Export timeout (ms)</label>
                <input id={`otel-timeout-${index}`} class="input" type="number" min="100" max="120000" step="100" bind:value={endpoint.timeoutMs} />
              </div>
            </div>
            {#if endpoint.authMethod === 'api-key'}
              <div class="grid grid-cols-[minmax(0,0.7fr)_minmax(0,1.3fr)] items-start gap-[9px] [@media(max-width:360px)]:grid-cols-1">
                <div class="grid gap-1.5 min-w-0" role="group">
                  <label for={`otel-header-name-${index}`}>Header name</label>
                  <input id={`otel-header-name-${index}`} class="input" type="text" bind:value={endpoint.headerName} placeholder="x-api-key" autocomplete="off" spellcheck="false" />
                </div>
                <div class="grid gap-1.5 min-w-0" role="group">
                  <label for={`otel-credential-${index}`}>API key</label>
                  <div class="flex min-w-0 items-center gap-[6px]">
                    <input id={`otel-credential-${index}`} class="input min-w-0 flex-1" type="password" value={endpoint.credentialDraft} oninput={(event) => { endpoint.credentialDraft = (event.currentTarget as HTMLInputElement).value; endpoint.clearCredential = false }} placeholder={endpoint.credentialConfigured ? 'Saved key — enter to replace' : 'Paste an API key'} autocomplete="new-password" />
                    <button class="btn flex-none h-[30px] w-[30px] p-0 text-[var(--muted-foreground)]" data-variant="ghost" data-size="icon" type="button" aria-label={`Clear API key for destination ${index + 1}`} title="Clear saved API key" onclick={() => clearOtelCredential(endpoint)} disabled={!endpoint.credentialConfigured && !endpoint.credentialDraft}>
                      <Trash2 size={12} strokeWidth={1.8} />
                    </button>
                  </div>
                  {#if endpoint.clearCredential}<small class="text-[var(--muted-foreground)] text-[9px]">Saved key will be removed when you save.</small>
                  {:else if endpoint.credentialConfigured}<small class="flex items-center gap-1 text-[var(--muted-foreground)] text-[9px]"><Check size={10} strokeWidth={1.8} /> Key stored securely.</small>
                  {:else}<small class="text-[var(--muted-foreground)] text-[9px]">Key is stored securely after saving.</small>{/if}
                </div>
              </div>
            {:else if endpoint.authMethod === 'bearer'}
              <div class="grid gap-1.5 min-w-0" role="group">
                <label for={`otel-credential-${index}`}>Bearer token</label>
                <div class="flex min-w-0 items-center gap-[6px]">
                  <input id={`otel-credential-${index}`} class="input min-w-0 flex-1" type="password" value={endpoint.credentialDraft} oninput={(event) => { endpoint.credentialDraft = (event.currentTarget as HTMLInputElement).value; endpoint.clearCredential = false }} placeholder={endpoint.credentialConfigured ? 'Saved token — enter to replace' : 'Paste a bearer token'} autocomplete="new-password" />
                  <button class="btn flex-none h-[30px] w-[30px] p-0 text-[var(--muted-foreground)]" data-variant="ghost" data-size="icon" type="button" aria-label={`Clear bearer token for destination ${index + 1}`} title="Clear saved bearer token" onclick={() => clearOtelCredential(endpoint)} disabled={!endpoint.credentialConfigured && !endpoint.credentialDraft}>
                    <Trash2 size={12} strokeWidth={1.8} />
                  </button>
                </div>
                {#if endpoint.clearCredential}<small class="text-[var(--muted-foreground)] text-[9px]">Saved token will be removed when you save.</small>
                {:else if endpoint.credentialConfigured}<small class="flex items-center gap-1 text-[var(--muted-foreground)] text-[9px]"><Check size={10} strokeWidth={1.8} /> Token stored securely.</small>
                {:else}<small class="text-[var(--muted-foreground)] text-[9px]">Token is stored securely after saving.</small>{/if}
              </div>
            {/if}
            {#if endpoint.authMethod === 'none' && endpoint.legacyHeadersEnv}
              <div class="flex items-center justify-between gap-2 rounded-[4px] border border-[var(--border)] px-[7px] py-[5px]">
                <small class="text-[var(--muted-foreground)] text-[9px] leading-[1.4]">Legacy headers from {endpoint.legacyHeadersEnv} are still active.</small>
                <button class="btn flex-none px-[6px] text-[9px]" data-variant="ghost" type="button" onclick={() => { endpoint.legacyHeadersEnv = '' }}>Stop using</button>
              </div>
            {/if}
          </section>
        {/each}
      </div>

      <div class="grid grid-cols-2 gap-[9px] [@media(max-width:360px)]:grid-cols-1">
        <div class="grid gap-1.5 min-w-0" role="group">
          <label for="otel-service-name">Service name</label>
          <input id="otel-service-name" class="input" bind:value={tracing.serviceName} placeholder="helix" autocomplete="off" />
        </div>
        <div class="grid gap-1.5 min-w-0" role="group">
          <label for="otel-max-content">Max captured length</label>
          <input id="otel-max-content" class="input" type="number" min="64" max="65536" step="64" bind:value={tracing.maxContentLength} />
        </div>
      </div>

      <div class="grid gap-1.5 min-w-0" role="group">
        <label for="otel-phoenix-url">Conversation history URL</label>
        <input id="otel-phoenix-url" class="input" bind:value={tracing.phoenixUrl} placeholder="http://localhost:6006/graphql" autocomplete="off" />
      </div>

      <fieldset class="m-0 min-w-0 border-0 border-t border-[var(--border)] p-0 pt-[8px]">
        <legend class="mb-[5px] flex items-center gap-1 text-[10px] font-semibold text-[var(--foreground)]">Captured content
          <FieldHint text="Captured content can contain sensitive data. These options are off by default." />
        </legend>
        <div class="grid gap-[6px]">
          <div class="grid grid-cols-[100px_max-content] items-center gap-x-2" role="group" data-orientation="horizontal">
            <label class="min-w-0 truncate" for="otel-capture-prompts">Prompts</label>
            <input id="otel-capture-prompts" class="input h-[14px] w-[24px] min-w-0 p-0" type="checkbox" role="switch" data-size="sm" bind:checked={tracing.capturePrompts} />
          </div>
          <div class="grid grid-cols-[100px_max-content] items-center gap-x-2" role="group" data-orientation="horizontal">
            <label class="min-w-0 truncate" for="otel-capture-responses">Responses</label>
            <input id="otel-capture-responses" class="input h-[14px] w-[24px] min-w-0 p-0" type="checkbox" role="switch" data-size="sm" bind:checked={tracing.captureResponses} />
          </div>
          <div class="grid grid-cols-[100px_max-content] items-center gap-x-2" role="group" data-orientation="horizontal">
            <label class="min-w-0 truncate" for="otel-capture-tool-arguments">Tool arguments</label>
            <input id="otel-capture-tool-arguments" class="input h-[14px] w-[24px] min-w-0 p-0" type="checkbox" role="switch" data-size="sm" bind:checked={tracing.captureToolArguments} />
          </div>
        </div>
      </fieldset>

      <OtelMessageRefsSettings bind:tracing />
    </div>
  </fieldset>
</form>
