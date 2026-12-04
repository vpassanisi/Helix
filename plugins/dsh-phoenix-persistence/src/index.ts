/**
 * The Helix persistence plugin: one bundle, two roles.
 *
 * It provides DSH's `sessionPersistence` service — the shipped JSONL backend is
 * disabled in the patch, and this plugin answers the contract from memory, with no
 * session file anywhere — and it mounts the OpenTelemetry exporter the Helix
 * extension used to inject as its own plugin, with every one of its settings under
 * the same names.
 *
 * The two roles belong in one bundle because they read the same stream: what is
 * appended to the store is what is exported, and the conversation id a Phoenix
 * conversation is addressed by is the DSH session id, so continuing a loaded
 * conversation writes its new spans into the same Phoenix conversation.
 *
 * A conversation this process has never seen is rebuilt from Phoenix when it is
 * opened for writing, so the picker's click and the first prompt that follows
 * both land on the imported history. The system prompt of the imported
 * conversation is never rebuilt: the harness projects its own current prompt into
 * the resumed session. Reload the window and the session is over, by design: the
 * traces are the archive, and the picker is how a past conversation comes back.
 *
 * @module
 */
import type { Context, Plugin } from '@deepseek-ai/cordis'
import { PluginConfigSchema, type PluginConfig } from './config.ts'
import { mountExporter } from './exporter.ts'
import { PhoenixBackedPersistence } from './persistence.ts'

const plugin: Plugin.Object<PluginConfig> = {
  name: 'helix-phoenix-persistence',
  Config: PluginConfigSchema as unknown as NonNullable<Plugin.Object<PluginConfig>['Config']>,
  apply(ctx: Context, config: PluginConfig) {
    // The exporter is an observer: it registers before the service, so a shutdown
    // unwinds in the order spans stop last.
    mountExporter(ctx, config.tracing)
    new PhoenixBackedPersistence(ctx, {
      phoenix: config.phoenix,
      cwd: config.workspaceCwd.length > 0 ? config.workspaceCwd : process.cwd(),
    })
  },
}

export { PluginConfigSchema, type PluginConfig, type PhoenixReadSettings } from './config.ts'
export { PhoenixBackedPersistence, type PersistenceSettings, type ImportRecord } from './persistence.ts'
export { MemoryStore } from './memory-store.ts'
export { mountExporter } from './exporter.ts'
export { readConversationImport, type ConversationImport } from './phoenix-read.ts'
export default plugin
