<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf'
  import Preview from './previews/ConversationPickerPreview.svelte'
  import { conversationRows, pinnedConversationRows } from './fixtures.js'

  /**
   * Rows the size read answered nothing for. A row draws no size then, and not a
   * zero, because a made-up size is worse than an absent one.
   */
  const unsizedConversationRows = conversationRows.map((row) => ({ ...row, contextTokens: undefined }))

  const { Story } = defineMeta({
    title: 'Chat/ConversationPicker',
    component: Preview,
    args: {
      rows: conversationRows,
      open: true,
      label: conversationRows[0].title,
      activeConversationId: conversationRows[0].conversationId,
      loading: false,
      loaded: true,
      message: undefined,
    },
  })
</script>

<Story name="Populated" />

<!-- Each row's subtitle carries the size of the context when that conversation last asked its model. -->
<Story name="Context sizes" args={{ rows: pinnedConversationRows }} />

<!-- The size read answered nothing: the rows stay, the sizes do not appear. -->
<Story name="No context sizes" args={{ rows: unsizedConversationRows }} />

<!-- Two sections: the pinned rows with the conversation on screen first, the rest collapsed below. -->
<Story
  name="Pinned and the rest"
  args={{
    rows: pinnedConversationRows,
    label: 'SecretStorage migration for the API key',
    activeConversationId: 'd3a8b2c7-6f41-4e9a-8b3d-5c2a1f0e9d8c',
  }}
/>
<!-- The same two sections with the filter applied: each keeps only its matches. -->
<Story
  name="Filtered"
  args={{
    rows: pinnedConversationRows,
    label: 'Two sections in the conversation picker',
    activeConversationId: '9c1f4d0a-2b7e-4a1c-9f3d-6e5c4b3a2918',
    filter: 'helix',
  }}
/>
<Story
  name="Filtered to the rest"
  args={{
    rows: pinnedConversationRows,
    label: 'Two sections in the conversation picker',
    activeConversationId: '9c1f4d0a-2b7e-4a1c-9f3d-6e5c4b3a2918',
    filter: 'cookie',
  }}
/>
<Story name="No match" args={{ rows: pinnedConversationRows, filter: 'zzz' }} />
<Story name="Loading" args={{ rows: [], label: 'New conversation', activeConversationId: '', loading: true, loaded: false }} />
<!--
  A row has been picked and the Host is reading it from Phoenix. The trigger's
  history icon becomes a spinner, and it stays one until the Host reports under
  the loader's command name. Click a row here to watch the spin settle.
-->
<Story
  name="Restoring a conversation"
  args={{
    rows: conversationRows,
    open: false,
    label: conversationRows[0].title,
    activeConversationId: conversationRows[0].conversationId,
    loadingId: conversationRows[1].conversationId,
  }}
/>
<!-- The same read with the panel left open: that row spins and no row starts a second restore. -->
<Story
  name="Restoring, panel open"
  args={{
    rows: pinnedConversationRows,
    open: true,
    label: 'SecretStorage migration for the API key',
    activeConversationId: 'd3a8b2c7-6f41-4e9a-8b3d-5c2a1f0e9d8c',
    loadingId: pinnedConversationRows[1]?.conversationId ?? conversationRows[0].conversationId,
  }}
/>
<!--
  Reload where the read failed: the note the Host publishes rides under the
  filter, and the rows on screen stay. A read in progress publishes nothing.
-->
<Story
  name="Reload failed"
  args={{ rows: conversationRows, message: 'conversations read: fetch failed' }}
/>
<!-- The panel with no data source attached: the shell is drawn, and it says so. -->
<Story
  name="Nothing connected"
  args={{
    rows: [],
    open: true,
    label: 'New conversation',
    activeConversationId: '',
    loading: false,
    loaded: true,
    message: 'Nothing is connected to the conversation picker yet.',
  }}
/>
