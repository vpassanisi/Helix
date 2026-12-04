/**
 * Which DSH plugins a launch installs, and what each is told.
 *
 * Helix's own session backend is installed on every launch, because it is what
 * keeps sessions off the disk: it answers DSH's session service from memory, and
 * with tracing on it also exports spans and rebuilds a past conversation from the
 * traces. With tracing off there is nothing to export and nothing to read, so a
 * session lives in the window and the picker reports that Phoenix holds nothing.
 *
 * @module
 */
import * as vscode from 'vscode'
import { configuredPluginBundles, createHelixPersistencePlugin } from '../runtime/plugins.js'
import type { RuntimePluginBundle } from '../runtime/types.js'
import { phoenixSource } from './phoenix-endpoint.js'
import { buildRuntimeTracingConfig } from './tracing-settings.js'

/**
 * The plugin config Helix's session backend starts with: the exporter's settings
 * under `tracing`, with every destination and capture switch resolved, and the
 * Phoenix read under `phoenix`, resolved from the tracing destination. Tracing off
 * leaves the endpoint empty, so the store answers from memory and reads nothing.
 */
export async function buildRuntimePersistenceConfig(secrets: vscode.SecretStorage): Promise<Record<string, unknown>> {
  const tracing = await buildRuntimeTracingConfig(secrets)
  const source = await phoenixSource(secrets)
  return {
    tracing,
    phoenix: {
      endpoint: source.endpoint,
      project: source.project,
      headers: source.headers,
    },
  }
}

/**
 * The bundles this launch injects: Helix's session backend, then the user's own
 * plugin paths. The backend is not conditional on tracing — a session is kept in
 * memory whether or not it is exported, so no launch writes a session log.
 */
export async function runtimePluginBundles(
  secrets: vscode.SecretStorage,
  extensionPath: string,
  configuration: vscode.WorkspaceConfiguration,
): Promise<RuntimePluginBundle[]> {
  const own: RuntimePluginBundle[] = [createHelixPersistencePlugin(extensionPath, await buildRuntimePersistenceConfig(secrets))]
  return [...own, ...configuredPluginBundles(configuration.get<unknown>('plugins', []), extensionPath)]
}
