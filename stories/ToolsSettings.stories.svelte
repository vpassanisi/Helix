<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf'
  import { fn } from 'storybook/test'
  import type { ComponentProps } from 'svelte'
  import Preview from './previews/ToolsSettingsPreview.svelte'

  const groupsOff = ['tool-subagent-fork', 'tool-workflow', 'tool-jobs']

  const args: ComponentProps<typeof Preview> = { disabled: [], saved: [], saving: false, onSave: fn() }

  const { Story } = defineMeta({ title: 'Settings/ToolsSettings', component: Preview, args })
</script>

<Story name="All tools on" />
<Story name="Agent tools off" args={{ disabled: groupsOff, saved: groupsOff }} />
<!-- The saved list is empty, so the draft opens ahead of it and the header actions unlock. -->
<Story name="Unsaved changes" args={{ disabled: ['tool-fs-search'], saved: [] }} />
<Story name="Saving" args={{ disabled: groupsOff, saved: groupsOff, saving: true }} />
