<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf'
  import { fn } from 'storybook/test'
  import MessageRow from '../src/webview/components/MessageRow.svelte'
  import { chatMessages, genUiDismissed, genUiFailed, historyLoadedMessage, longUserMessage, planCommandMessage, planRuleMessage, planRuleOffMessage, questionMessage, uiCardMessage } from './fixtures.js'

  const { Story } = defineMeta({
    title: 'Chat/MessageRow', component: MessageRow,
    args: { message: chatMessages[0], activeSessionId: 'preview', thinking: false, onanswer: fn(), onapprove: fn(), onui: fn(), onopenfile: fn() },
  })
</script>

<Story name="User" />
<!-- A user line read back from a past conversation: it carries the whole element, so it
     starts collapsed. Clicking anywhere in the box opens it, and closes it again. -->
<Story name="User long" args={{ message: longUserMessage }} />
<Story name="Reasoning active" args={{ message: chatMessages[1], thinking: true }} />
<Story name="Assistant" args={{ message: chatMessages[2] }} />
<Story name="Tool" args={{ message: chatMessages[3] }} />
<Story name="Activity" args={{ message: chatMessages[4] }} />
<Story name="Compaction" args={{ message: chatMessages[5] }} />
<Story name="Changes" args={{ message: chatMessages[6] }} />
<Story name="Question" args={{ message: questionMessage }} />
<Story name="Card" args={{ message: uiCardMessage, onui: fn() }} />
<Story name="Card rejected" args={{ message: { ...uiCardMessage, ui: genUiFailed }, onui: fn() }} />
<Story name="Card dismissed" args={{ message: { ...uiCardMessage, ui: genUiDismissed }, onui: fn() }} />
<Story name="Plan command" args={{ message: planCommandMessage }} />
<Story name="Plan mode rule" args={{ message: planRuleMessage }} />
<Story name="Plan mode rule off" args={{ message: planRuleOffMessage }} />
<!-- A conversation read back from Phoenix: a grey rule, collapsed, no report text. -->
<Story name="History loaded" args={{ message: historyLoadedMessage }} />
<!-- The same row with the report opened by a click on the rule. -->
<Story name="History loaded open" args={{ message: { ...historyLoadedMessage, panelOpen: true } }} />
