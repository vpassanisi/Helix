<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf'
  import type { ComponentProps } from 'svelte'
  import Preview from './previews/SettingsViewPreview.svelte'

  const args: ComponentProps<typeof Preview> = { page: 'about', status: '', tone: '', edited: false }

  const { Story } = defineMeta({ title: 'Settings/SettingsView', component: Preview, args })
</script>

<Story name="About page" />
<!-- A page that matches what the Host saved keeps Save and Discard disabled. -->
<Story name="Connection drafts" args={{ page: 'connection' }} />
<Story name="Connection unsaved" args={{ page: 'connection', edited: true }} />
<Story name="Model catalog drafts" args={{ page: 'models' }} />
<Story name="Models unsaved" args={{ page: 'models', edited: true }} />
<Story name="Tracing drafts" args={{ page: 'tracing' }} />
<Story name="Tracing unsaved" args={{ page: 'tracing', edited: true }} />
<Story name="Models saving" args={{ page: 'models', status: 'Saving models…', tone: 'warning' }} />
<Story name="Saving" args={{ page: 'connection', status: 'Applying settings…', tone: 'warning', edited: true }} />
<Story name="Saved" args={{ page: 'about', status: 'Saved.', tone: 'success' }} />
<Story name="Failed" args={{ page: 'connection', status: 'Runtime failed to restart.', tone: 'warning', edited: true }} />
