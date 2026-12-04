<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf'
  import { fn } from 'storybook/test'
  import type { ComponentProps } from 'svelte'
  import TracingSettings from '../src/webview/components/TracingSettings.svelte'
  import Preview from './previews/TracingSettingsPreview.svelte'
  import { DEFAULT_OTEL_TRACING_SETTINGS } from '../src/shared/otel-tracing.js'
  import { tracingBearerEndpoint, tracingEndpoint, tracingSettings } from './fixtures.js'

  const { Story } = defineMeta({
    title: 'Settings/TracingSettings', component: TracingSettings, render: template,
    args: {
      tracing: { ...DEFAULT_OTEL_TRACING_SETTINGS },
      settingsRestarting: false,
      onSave: fn(),
    },
  })
</script>

{#snippet template(args: ComponentProps<typeof TracingSettings>)}
  <Preview {args} />
{/snippet}

<Story name="Defaults" />
<Story name="Two destinations" args={{ tracing: tracingSettings }} />
<Story name="Export off" args={{ tracing: { ...tracingSettings, enabled: false } }} />
<Story name="Bearer destination" args={{ tracing: { ...tracingSettings, endpoints: [tracingBearerEndpoint] } }} />
<Story name="Legacy headers" args={{ tracing: { ...tracingSettings, endpoints: [{ ...tracingEndpoint, authMethod: 'none', legacyHeadersEnv: 'OTEL_EXPORTER_OTLP_HEADERS' }] } }} />
<Story name="Captured content on" args={{ tracing: { ...tracingSettings, capturePrompts: true, captureResponses: true } }} />
<Story name="Applying settings" args={{ tracing: tracingSettings, settingsRestarting: true }} />
