import { DEFAULT_OTEL_TRACING_SETTINGS, type OtelTracingSettings } from '../../shared/otel-tracing.js'
import { connectionDirty, mcpDirty, tracingDirty } from './settings-dirty.js'
import { toMcpServerDraft, toMcpServerMessage } from './model-mappers.js'
import type { McpServerDraft, SandboxMode, SettingsPage, SidebarMessage, SidebarSettings } from '../types.js'

export type StatusTone = 'success' | 'warning' | ''

const PAGE_TITLES: Record<SettingsPage, string> = {
  connection: 'Connection Settings',
  models: 'Models',
  tools: 'Tools',
  mcp: 'MCP Servers',
  tracing: 'Tracing',
  preview: 'Request Previewer',
  about: 'About Helix',
}

/**
 * The settings page: which page is open, the one-line status the pages report
 * into, restart flags, and the editable drafts for connection and MCP servers.
 */
export class SettingsPageState {
  page = $state<SettingsPage | undefined>()
  status = $state('')
  tone = $state<StatusTone>('')
  restarting = $state(false)
  mcpSaving = $state(false)

  provider = $state('')
  baseUrl = $state('')
  apiKey = $state('')
  clearApiKey = $state(false)
  sandboxMode = $state<SandboxMode>('workspace-write')
  tracing = $state<OtelTracingSettings>({ ...DEFAULT_OTEL_TRACING_SETTINGS })
  mcpServers = $state<McpServerDraft[]>([])

  setStatus(text: string, tone: StatusTone): void {
    this.status = text
    this.tone = tone
  }

  title(page: SettingsPage): string {
    return PAGE_TITLES[page]
  }

  open(page: SettingsPage): void {
    this.page = page
    this.setStatus('', '')
  }

  close(): void {
    this.page = undefined
    this.setStatus('', '')
  }

  loadConnection(next: SidebarSettings): void {
    this.provider = next.provider
    this.baseUrl = next.baseUrl
    this.sandboxMode = next.sandboxMode
    this.loadTracing(next)
    this.apiKey = ''
    this.clearApiKey = false
  }

  /** One saved-settings read for both pages that carry the tracing draft: the
      connection page sends it, the tracing page edits it. */
  loadTracing(next: SidebarSettings): void {
    this.tracing = { ...DEFAULT_OTEL_TRACING_SETTINGS, ...next.tracing }
  }

  loadMcp(next: SidebarSettings): void {
    this.mcpServers = next.mcpServers.map(toMcpServerDraft)
  }

  /** Drops the key drafts so a fresh page shows the saved state, not a half-typed edit. */
  resetDrafts(page: SettingsPage, saved: SidebarSettings | undefined): void {
    if (saved === undefined) return
    if (page === 'connection') this.loadConnection(saved)
    if (page === 'tracing') this.loadTracing(saved)
    if (page === 'mcp') this.loadMcp(saved)
  }

  /**
   * Whether this page holds an edit the saved settings do not have. The header's
   * Save and Discard are disabled while it answers false, so a page with nothing
   * to write cannot be saved. The Models and Tools pages own their own drafts, so
   * their callers ask `ModelCatalogState` and `ToolBundlesState` instead.
   */
  dirty(page: SettingsPage, saved: SidebarSettings | undefined): boolean {
    if (saved === undefined) return false
    if (page === 'connection') {
      return connectionDirty(saved, {
        provider: this.provider,
        baseUrl: this.baseUrl,
        sandboxMode: this.sandboxMode,
        apiKey: this.apiKey,
        clearApiKey: this.clearApiKey,
        tracing: this.tracing,
      })
    }
    if (page === 'tracing') return tracingDirty(saved.tracing, this.tracing)
    if (page === 'mcp') return mcpDirty(saved, this.mcpServers)
    return false
  }

  beginSave(): void {
    this.restarting = true
    this.setStatus('Applying settings…', 'warning')
  }

  beginMcpSave(): void {
    this.mcpSaving = true
    this.restarting = true
    this.setStatus('Applying MCP server settings…', 'warning')
  }

  saveRejected(reason: string): void {
    this.restarting = false
    this.setStatus(`Could not send connection settings: ${reason}`, 'warning')
  }

  buildSaveMessage(): Extract<SidebarMessage, { type: 'saveSettings' }> {
    return {
      type: 'saveSettings',
      provider: this.provider,
      baseUrl: this.baseUrl,
      apiKey: this.apiKey,
      clearApiKey: this.clearApiKey,
      sandboxMode: this.sandboxMode,
      tracing: this.tracing,
    }
  }

  buildMcpMessage(): Extract<SidebarMessage, { type: 'saveMcpServers' }> {
    return { type: 'saveMcpServers', mcpServers: this.mcpServers.map(toMcpServerMessage) }
  }
}
