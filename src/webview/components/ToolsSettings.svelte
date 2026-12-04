<script lang="ts">
  import { TOOL_BUNDLE_OPTIONS, enabledToolNames, normalizeDisabledToolBundles, type ToolBundleGroup } from '../../shared/tool-bundles.js'
  import FieldHint from './FieldHint.svelte'

  interface Props {
    /** The bundles the page wants left out. */
    disabled: string[]
    saving: boolean
    /** True when the draft differs from the saved list. */
    dirty: boolean
    onSave: () => void
  }

  let { disabled = $bindable(), saving, dirty, onSave }: Props = $props()

  const groupLabels: Record<ToolBundleGroup, string> = {
    files: 'Files and search',
    shell: 'Shell and jobs',
    agents: 'Agents',
    planning: 'Planning',
    context: 'Context',
    web: 'Web',
  }
  /** Only the bundles the reader can switch. Helix locks the rest off for its
      runtime, and a switch that can never move is noise, so those groups are
      not listed at all. */
  const selectable = TOOL_BUNDLE_OPTIONS.filter((option) => option.locked === undefined)
  const groups = (Object.keys(groupLabels) as ToolBundleGroup[])
    .map((id) => ({ id, options: selectable.filter((option) => option.group === id) }))
    .filter((group) => group.options.length > 0)

  const openCount = $derived(enabledToolNames(disabled).length)
  const totalCount = $derived(selectable.reduce((total, option) => total + option.tools.length, 0))

  function isOn(id: string): boolean {
    return !disabled.includes(id)
  }

  function toggle(id: string, enabled: boolean): void {
    const off = new Set(disabled)
    if (enabled) off.delete(id)
    else off.add(id)
    disabled = normalizeDisabledToolBundles([...off])
  }
</script>

<form class="flex-none grid gap-[15px]" onsubmit={(event) => { event.preventDefault(); if (dirty && !saving) onSave() }}>
  <div class="flex items-baseline gap-[10px] text-[10px] leading-[1.4] text-[var(--muted-foreground)]">
    <span class="text-[var(--foreground)] font-[650]" role="status">{openCount} of {totalCount} tools</span>
    <span class="inline-flex flex-none self-center"><FieldHint text="Saving does not restart anything. The saved list applies the next time a session starts." /></span>
  </div>

  {#each groups as group (group.id)}
    <div class="card min-w-0 shadow-none" data-size="sm">
      <header>
        <h3 class="text-[var(--muted-foreground)] text-[10px] tracking-[.08em] uppercase">{groupLabels[group.id]}</h3>
      </header>
      <section class="grid gap-[9px]">
        {#each group.options as option (option.id)}
          {@const rowId = `tool-bundle-${option.id}`}
          <div class="flex min-w-0 items-start gap-[9px]">
            <input
              id={rowId}
              class="input h-[14px] w-[24px] min-w-0 flex-none p-0 mt-[2px]"
              type="checkbox"
              role="switch"
              data-size="sm"
              checked={isOn(option.id)}
              aria-describedby={`${rowId}-hint`}
              onchange={(event) => toggle(option.id, (event.currentTarget as HTMLInputElement).checked)} />
            <div class="grid min-w-0 gap-[3px]">
              <div class="flex flex-wrap items-baseline gap-[7px]">
                <label class="text-[11px] font-[600]" for={rowId}>{option.label}</label>
                {#each option.tools as tool (tool)}
                  <code class="badge px-[5px] py-[1px] text-[9px] leading-[1.4] text-[var(--muted-foreground)]">{tool}</code>
                {/each}
              </div>
              <small id={`${rowId}-hint`} class="text-[var(--muted-foreground)] text-[10px] leading-[1.4]">{option.hint}</small>
            </div>
          </div>
        {/each}
      </section>
    </div>
  {/each}
</form>
