<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf'
  import CompactionCard from '../src/webview/components/CompactionCard.svelte'
  import { historyLoadedMessage } from './fixtures.js'
  const entry = { key: 'preview', sessionId: 'preview', kind: 'summary' as const, status: 'completed' as const, historyItems: 24, shadowedTokens: 18000 }
  const { Story } = defineMeta({ title: 'Chat/CompactionCard', component: CompactionCard, args: { entry, subagent: false } })
</script>

<Story name="Completed" />
<Story name="Running" args={{ entry: { ...entry, status: 'running' } }} />
<Story name="Failed" args={{ entry: { ...entry, status: 'failed', error: 'The summary could not be created.' } }} />
<Story name="Interrupted" args={{ entry: { ...entry, status: 'interrupted' } }} />
<Story name="Pruned" args={{ entry: { ...entry, kind: 'prune', pruneCount: 3 } }} />
<Story name="Subagent" args={{ subagent: true }} />
<!-- A conversation read back from Phoenix: the same rule, grey, and its report starts collapsed. -->
<Story name="History loaded" args={{ variant: 'history', entry: undefined, label: 'History loaded', detail: historyLoadedMessage.text, open: false }} />
<!-- The same rule with the report open, which is what one click on it does. -->
<Story name="History loaded open" args={{ variant: 'history', entry: undefined, label: 'History loaded', detail: historyLoadedMessage.text, open: true }} />
