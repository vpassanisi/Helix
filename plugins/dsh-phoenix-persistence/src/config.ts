/**
 * The settings of the Helix persistence plugin.
 *
 * The plugin plays two roles, and each keeps its own settings block:
 *
 * - `tracing` is the bundled OpenTelemetry exporter's schema, taken from
 *   `plugins/dsh-otel-plugin` unchanged. Every destination, capture switch, ref
 *   setting, and resync rule the exporter had is here, under the same names.
 * - `phoenix` names where past conversations are read from. The session store has
 *   no setting of its own: it is memory, so there is no root to name and no
 *   encoding to choose.
 *
 * @module
 */
import Schema from '@deepseek-ai/schemastery'
import { ConfigSchema as TracingConfigSchema, type TracingConfig } from '../../dsh-otel-plugin/src/config.ts'

const PhoenixSchema = Schema.object({
  /** The Phoenix GraphQL endpoint, e.g. `http://127.0.0.1:6006/graphql`. */
  endpoint: Schema.string().default(''),
  /** The project the conversation lives in. */
  project: Schema.string().default(''),
  /** Headers sent to the read, the same credentials the OTLP destination uses. */
  headers: Schema.dict(Schema.string()).default({}),
  /** One read of one conversation, in milliseconds. */
  timeoutMs: Schema.natural().min(500).max(600_000).default(45_000),
  /** Spans asked for per trace, in one read. A longer trace is followed by cursor. */
  spansFirst: Schema.natural().min(1).max(2_000).default(200),
  /** Spans a conversation may total before the read stops. */
  maxSpans: Schema.natural().min(1).max(500_000).default(20_000),
  /** Turn the import off, keeping only the export. */
  importEnabled: Schema.boolean().default(true),
})

export const PluginConfigSchema = Schema.object({
  /** The exporter's settings, under the names the exporter has always used. */
  tracing: TracingConfigSchema.default({} as TracingConfig),
  /** Where a loaded conversation's traces are read from. */
  phoenix: PhoenixSchema.default({} as PhoenixReadSettings),
  /** The workspace a rebuilt session runs in, which its header records. */
  workspaceCwd: Schema.string().default(''),
})

export type PhoenixReadSettings = Schemastery.TypeT<typeof PhoenixSchema>
export type PluginConfig = Schemastery.TypeT<typeof PluginConfigSchema>
export type { TracingConfig }
