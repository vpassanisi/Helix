<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf'
  import { fn } from 'storybook/test'
  import Masthead from '../src/webview/components/Masthead.svelte'
  import { conversationPickerProps, conversationRows } from './fixtures.js'
  const { Story } = defineMeta({ title: 'Chat/Masthead', component: Masthead, args: { onOpenSettings: fn() } })
</script>

<!-- No picker: the header carries the title and the settings control alone. -->
<Story name="Default" />
<Story
  name="With conversation picker"
  args={{ conversation: conversationPickerProps({ open: true, onToggle: fn(), onLoad: fn(), onNewSession: fn() }) }}
/>
<!-- The row editor carries the copy-id control, so it needs its own story. -->
<Story
  name="Renaming a row"
  args={{
    conversation: conversationPickerProps({
      open: true,
      label: conversationRows[1].title,
      editingId: conversationRows[1].conversationId,
      activeConversationId: conversationRows[1].conversationId,
      onRename: fn(),
      onCancelRename: fn(),
    }),
  }}
/>
