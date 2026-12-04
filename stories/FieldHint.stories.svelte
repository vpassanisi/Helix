<script module lang="ts">
  import { defineMeta } from '@storybook/addon-svelte-csf'
  import type { ComponentProps } from 'svelte'
  import FieldHint from '../src/webview/components/FieldHint.svelte'

  const { Story } = defineMeta({
    title: 'Components/FieldHint', component: FieldHint, render: template,
    args: {
      text: 'The DSH route name Helix registers at startup. Use a lowercase hyphenated name, such as deepseek-official.',
      side: 'bottom',
      align: 'start',
    },
  })
</script>

{#snippet template(args: ComponentProps<typeof FieldHint>)}
  <!-- The hint has no surface of its own, so every story reads it against a label. -->
  <div class="mx-auto grid w-full max-w-[300px] gap-1.5 pt-12">
    <div class="flex items-center gap-1">
      <label class="text-[11px] text-[var(--foreground)]" for="story-provider">Provider route</label>
      <FieldHint {...args} />
    </div>
    <input id="story-provider" class="input" value="deepseek-official" />
  </div>
{/snippet}

<Story name="Opens below" />
<Story name="Opens above" args={{ side: 'top' }} />
<Story name="Short text" args={{ text: 'Send DSH traces to an OTLP collector.' }} />
<Story name="Centered" args={{ side: 'top', align: 'center' }} />
