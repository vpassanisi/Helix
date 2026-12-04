<script lang="ts">
  import type { ChatMessage } from '../types.js'

  interface Props {
    /** The words of the user line, as it was sent. */
    message: ChatMessage
    /** The box the words sit in, the one an ordinary user line draws. */
    boxClass: string
  }

  let { message, boxClass }: Props = $props()

  /**
   * The length a user line has to pass before it starts collapsed.
   *
   * A line typed in the composer never passes it, and never grows after it is sent,
   * so a live conversation is untouched. A line read back from a past conversation
   * does: a picked browser element arrives with its markup and every computed style
   * on it, which is some fifteen thousand characters for one element.
   */
  const collapseAfterCharacters = 1_200
  /** The words shown while collapsed: enough to tell which line this is. */
  const previewCharacters = 320

  const collapsible = $derived(message.text.length > collapseAfterCharacters)
  /** Collapsed until the reader opens it, as the history rule and the changes panel are. */
  let shown = $state(false)
  const words = $derived(collapsible && !shown
    ? `${message.text.slice(0, previewCharacters).trimEnd()} …`
    : message.text)
  const characters = $derived(new Intl.NumberFormat().format(message.text.length))
  /**
   * A collapsed line is the control: the whole box opens it, so there is nothing
   * extra to aim at under a wall of text. The box keeps its own classes and adds
   * only what a `button` needs to read as the box it replaced, and to point.
   *
   * A `button` sizes to its words, so the width is named: the same box the `div`
   * drew, whose left offset is the third of the row the line is inset by.
   */
  const boxButtonClass = $derived(`${boxClass} block w-[66.6667%] appearance-none text-left cursor-pointer transition-colors hover:border-[var(--ring)]`)
</script>

{#if collapsible}
  <button
    type="button"
    class={boxButtonClass}
    aria-expanded={shown}
    title={shown ? 'Collapse this message to its first lines' : `Show all ${characters} characters of this message`}
    onclick={() => { shown = !shown }}
  >{words}</button>
{:else}
  <div class={boxClass}>{message.text}</div>
{/if}
