/**
 * The persistence seam of the runtime patch.
 *
 * Helix's own plugin replaces DSH's shipped session backend: the shipped entry is
 * disabled and the plugin is inserted. The plugin keeps sessions in memory, so it
 * is given no root. A root is named only for the shipped backend, which the
 * short-lived tooling runtimes point at a temporary directory.
 *
 * @module
 */
import type { RuntimeOptions, RuntimePluginBundle } from './types.js'

/** The plugin id Helix installs its session backend and exporter under. */
export const HELIX_PERSISTENCE_PLUGIN_ID = 'helix-phoenix-persistence'

/** DSH's shipped session backend, which the plugin replaces. */
export const SHIPPED_PERSISTENCE_ENTRY = 'session-persistence-jsonl'

/** Whether this launch runs on Helix's plugin instead of DSH's shipped backend. */
export function installsHelixPersistence(options: RuntimeOptions): boolean {
  return (options.plugins ?? []).some((plugin) => plugin.id === HELIX_PERSISTENCE_PLUGIN_ID)
}

/**
 * The plugin list with the workspace written into the persistence plugin's config,
 * so a rebuilt conversation's header records where it is being resumed.
 *
 * The plugin's store has no root to name: it answers from memory. A root is named
 * only for DSH's shipped backend, which a short-lived tooling runtime points at a
 * temporary directory.
 */
export function withPersistenceStore(options: RuntimeOptions): RuntimePluginBundle[] {
  return (options.plugins ?? []).map((plugin) => plugin.id === HELIX_PERSISTENCE_PLUGIN_ID
    ? { ...plugin, config: { ...plugin.config, workspaceCwd: options.cwd } }
    : plugin)
}

/**
 * The patch rows about DSH's shipped session backend.
 *
 * With Helix's plugin installed, the shipped entry is disabled: that releases
 * the service, so the plugin's own provider is accepted and every dependent
 * wakes when it appears. Without it, a short-lived runtime still gets its
 * isolated root, by naming the root on the shipped entry.
 */
export function persistencePatchLines(options: RuntimeOptions): string[] {
  if (installsHelixPersistence(options)) {
    return [
      `- id: ${SHIPPED_PERSISTENCE_ENTRY}`,
      '  disabled: true',
    ]
  }
  if (options.sessionStorageRoot === undefined) return []
  return [
    `- id: ${SHIPPED_PERSISTENCE_ENTRY}`,
    '  config:',
    `    root: ${JSON.stringify(options.sessionStorageRoot)}`,
  ]
}
