/**
 * Whether a settings page holds an edit the saved settings do not have.
 *
 * The header's Save button is disabled while a page is clean, so the check has
 * to answer one question: would saving this page write anything? Each function
 * projects the page's draft onto the shape the Host receives, and compares that
 * with the saved settings projected the same way. The projection matters: a
 * draft carries fields the payload never sees — an API key typed into the form,
 * the editor key of a model card — and a raw comparison of draft against saved
 * reads every page as dirty from the moment it opens.
 *
 * @module
 */
import {
  DEFAULT_OTEL_TRACING_SETTINGS,
  normalizeOtelTracingSettings,
  persistedOtelTracingSettings,
  type OtelTracingSettings,
} from '../../shared/otel-tracing.js'
import { normalizeDisabledToolBundles } from '../../shared/tool-bundles.js'
import { toMcpServerDraft, toMcpServerMessage, toModelDraft, toModelEditorDraft } from './model-mappers.js'
import type { McpServerDraft, ModelEditorDraft, SandboxMode, SidebarMcpServerSetting, SidebarModel, SidebarSettings } from '../types.js'

/** The connection page's drafts, as one object so the check reads as one line. */
export interface ConnectionDraft {
  provider: string
  baseUrl: string
  sandboxMode: SandboxMode
  apiKey: string
  clearApiKey: boolean
  /** The tracing draft, which the connection page sends with its own fields. */
  tracing: OtelTracingSettings
}

function sameProjection(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}

/** The saved tracing settings, in the shape the page's draft is loaded from. */
function tracingBaseline(saved: OtelTracingSettings | undefined): OtelTracingSettings {
  return normalizeOtelTracingSettings({ ...DEFAULT_OTEL_TRACING_SETTINGS, ...saved })
}

/** True when a tracing draft differs from the settings it was loaded from. */
export function tracingDirty(baseline: OtelTracingSettings | undefined, draft: OtelTracingSettings): boolean {
  const saved = tracingBaseline(baseline)
  if (!sameProjection(persistedOtelTracingSettings(saved), persistedOtelTracingSettings(draft))) return true
  // A credential is a write on its own: it lives in SecretStorage, not in the
  // persisted settings object, so the projection above cannot see it.
  return draft.endpoints.some((endpoint) =>
    endpoint.credentialDraft.trim() !== '' ||
    (endpoint.clearCredential && !saved.endpoints.some((savedEndpoint) => savedEndpoint.id === endpoint.id && savedEndpoint.clearCredential)))
}

/** True when the connection page differs from the saved settings. */
export function connectionDirty(saved: SidebarSettings, draft: ConnectionDraft): boolean {
  return draft.provider !== saved.provider ||
    draft.baseUrl !== saved.baseUrl ||
    draft.sandboxMode !== saved.sandboxMode ||
    // A key in the box is a write, and so is the flag that says drop the stored one.
    draft.apiKey.trim() !== '' ||
    draft.clearApiKey ||
    tracingDirty(saved.tracing, draft.tracing)
}

/**
 * One MCP server as the Host sees it, with the secret reduced to a flag. The
 * saved settings carry no secret value, only that one is stored, so a value
 * typed into the form is compared as "a value is present".
 */
function mcpServerProjection(server: McpServerDraft): unknown {
  const { env, ...rest } = toMcpServerMessage(server)
  return {
    ...rest,
    env: env.map((entry) => ({
      name: entry.name,
      configured: entry.configured === true,
      typed: (entry.value ?? '').trim() !== '',
    })),
  }
}

function mcpProjections(servers: readonly McpServerDraft[]): unknown[] {
  return servers.map(mcpServerProjection)
}

/** True when the MCP drafts differ from the saved servers. */
export function mcpDirty(saved: SidebarSettings, drafts: readonly McpServerDraft[]): boolean {
  return !sameProjection(mcpProjections(saved.mcpServers.map(toMcpServerDraft)), mcpProjections(drafts))
}

/** True when the MCP drafts differ from an earlier copy of themselves. */
export function mcpDraftsDirty(baseline: readonly McpServerDraft[], drafts: readonly McpServerDraft[]): boolean {
  return !sameProjection(mcpProjections(baseline), mcpProjections(drafts))
}

/**
 * One model card as the payload sees it. A chat-template box that holds invalid
 * JSON projects to `null`, so an unparsable edit reads as dirty: the page has
 * something the saved catalog cannot carry.
 */
function modelProjection(draft: ModelEditorDraft): unknown {
  try {
    return toModelDraft(draft)
  } catch {
    return null
  }
}

/** True when the model drafts differ from the saved catalog. */
export function modelsDirty(saved: readonly SidebarModel[], drafts: readonly ModelEditorDraft[]): boolean {
  const baseline = saved.map((model, index) => modelProjection(toModelEditorDraft(model, index)))
  const current = drafts.map(modelProjection)
  return !sameProjection(baseline, current)
}

/** True when the model drafts differ from an earlier copy of themselves. */
export function modelsDraftsDirty(baseline: readonly ModelEditorDraft[], drafts: readonly ModelEditorDraft[]): boolean {
  return !sameProjection(baseline.map(modelProjection), drafts.map(modelProjection))
}

/** True when the tool-bundle draft differs from the saved list. */
export function toolsDirty(saved: readonly string[], draft: readonly string[]): boolean {
  return normalizeDisabledToolBundles(draft).join('|') !== normalizeDisabledToolBundles(saved).join('|')
}
