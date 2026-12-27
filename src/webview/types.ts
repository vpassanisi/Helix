import type { RequestPreviewResult } from '../runtime/control-protocol.js'
import type { BinaryThinkingMode, ChatTemplateValue, ReasoningFormat } from '../runtime/model-catalog.js'
import type { BrowserContextState } from '../shared/browser-context.js'
import type { PendingUserQuestion, UserQuestionAnswer, UserQuestionView } from '../shared/user-question.js'
import type { GenUiAction, GenUiView } from '../shared/gen-ui.js'
import type { ExtensionInfo } from '../shared/extension-info.js'
import type { OtelTracingSettings } from '../shared/otel-tracing.js'
import type { CompactionEntry } from '../shared/compaction-history.js'
import type { CommandCatalog } from '../shared/commands.js'
import type { CodeChange, CodeChangeKind } from '../shared/code-changes.js'
import type { ToolPresentation } from '../shared/tool-presentation.js'
import type { ConversationSummary } from './lib/conversation-rows.js'
import type { TranscriptRow } from '../shared/phoenix-reconstruct.js'
export type { RequestPreviewResult } from '../runtime/control-protocol.js'
export type { CodeChange, CodeChangeKind }
export type { ToolPresentation, ToolPresentationCard, ToolPresentationKind } from '../shared/tool-presentation.js'
export type { ConversationSummary, ConversationTitleSource } from './lib/conversation-rows.js'

/**
 * The Masthead conversation picker: the rows to draw and what each control means.
 *
 * Every action is a callback. The component draws and reports, and the owner of
 * the state decides what a click does, so a data source attaches to the picker
 * without the picker knowing anything about it.
 */
export interface ConversationPickerProps {
  /** The trigger's label: the conversation on screen, or `New conversation`. */
  label: string
  /** Rows the filter leaves, in the order to show them. */
  rows: ConversationSummary[]
  open: boolean
  query: string
  /** The row whose title is being edited. */
  editingId: string | undefined
  loading: boolean
  /** True once a read has answered, so an empty list reads as empty and not as unread. */
  loaded: boolean
  /** What the panel says about the list, `undefined` for nothing to say. */
  message: string | undefined
  /** The conversation the composer shows, which is the row marked. */
  activeConversationId: string
  /**
   * The conversation being restored, `undefined` when nothing is. The trigger
   * spins, and that row spins, while the Host reads it from Phoenix.
   */
  loadingId: string | undefined
  onNewSession: () => void
  onToggle: () => void
  onClose: () => void
  onQueryChange: (query: string) => void
  onRefresh: () => void
  onLoad: (conversationId: string) => void
  onRename: (conversationId: string, title: string, pinned?: boolean) => void
  onStartRename: (conversationId: string) => void
  onCancelRename: () => void
}

export type RuntimeState = 'stopped' | 'starting' | 'ready' | 'error'
export type SandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access'
export type SettingsPage = 'connection' | 'models' | 'tools' | 'mcp' | 'tracing' | 'preview' | 'about'

export interface ApprovalView {
  requestId: string
  reason?: string
  status: 'pending' | 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'
  decisionPending?: boolean
}

export interface ToolCallView {
  callId: string
  name: string
  arguments: string
  /** One line the model gave about what the call is for, when the tool takes a description argument. */
  description?: string
  /** The tool's own card words, projected from its presenter in the runtime. Absent when the tool declares none. */
  presentation?: ToolPresentation
  result?: string
  meta?: string
  error?: string
  status: 'preparing' | 'running' | 'completed' | 'error'
  approval?: ApprovalView
  question?: UserQuestionView
}

/**
 * `history` is the marker for a conversation read back from Phoenix. The
 * `CompactionCard`'s `history` variant draws it, grey, with the loader's report
 * on the lines below the rule.
 */
export type ChatRole = 'user' | 'assistant' | 'reasoning' | 'activity' | 'tool' | 'compaction' | 'changes' | 'divider' | 'ui' | 'history'

export interface ChatMessage {
  id: number
  role: ChatRole
  label: string
  text: string
  /** A user line that ran a slash command, as safe markup: the `/name` token is gold. */
  html?: string
  context?: SelectionMetadata
  browserLabels?: string[]
  tool?: ToolCallView
  /** A card the agent drew with `show_ui`, rendered from its catalog spec. */
  ui?: GenUiView
  compaction?: CompactionEntry
  changes?: CodeChange[]
  panelOpen?: boolean
  /** The size of a restored history, shown under the rule that reports it. */
  contextTokens?: number
}

export interface SelectionMetadata {
  fileLabel: string
  languageId: string
  ranges: Array<{
    startLine: number
    startColumn: number
    endLine: number
    endColumn: number
  }>
}

export interface SidebarSettings {
  provider: string
  model: string
  contextWindow: number
  baseUrl: string
  dshHome: string
  apiKeyConfigured: boolean
  sandboxMode: SandboxMode
  tracing?: OtelTracingSettings
  mcpServers: SidebarMcpServerSetting[]
  /** Tool bundles left out of the runtime; applied when the next runtime starts. */
  disabledToolBundles?: string[]
}

export type SidebarMcpTransport = 'stdio' | 'streamable-http'

export interface SidebarMcpEnvironment {
  name: string
  value?: string
  configured?: boolean
}

export interface SidebarMcpServer {
  serverName: string
  transport: SidebarMcpTransport
  command: string
  args: string[]
  url: string
  env: SidebarMcpEnvironment[]
  /** Absent means enabled. */
  enabled?: boolean
}

export interface SidebarMcpServerSetting extends Omit<SidebarMcpServer, 'env' | 'enabled'> {
  env: Array<{ name: string; configured: boolean }>
  /** False keeps the saved server configured but leaves its runtime entry switched off. */
  enabled: boolean
}

export interface McpEnvironmentDraft {
  name: string
  value: string
  configured: boolean
}

export interface McpServerDraft {
  serverName: string
  transport: SidebarMcpTransport
  command: string
  argsText: string
  url: string
  env: McpEnvironmentDraft[]
  /** The state of the card switch. */
  enabled: boolean
}

export interface SidebarModel {
  id: string
  displayName?: string
  contextWindow?: number
  acceptsImages?: boolean
  reasoningEfforts?: string[]
  reasoningFormat?: ReasoningFormat
  binaryThinkingMode?: BinaryThinkingMode
  chatTemplateKwargs?: Record<string, ChatTemplateValue>
  chatTemplateArgs?: Record<string, ChatTemplateValue>
  systemInstructions?: string
}

export interface SidebarDiscoveredModel extends SidebarModel {
  loaded?: boolean
}

export interface ModelEditorDraft extends Omit<SidebarModel, 'reasoningEfforts' | 'chatTemplateKwargs' | 'chatTemplateArgs' | 'systemInstructions'> {
  key: number
  sourceId?: string
  reasoningEfforts: string[]
  chatTemplateKwargsText: string
  chatTemplateArgsText: string
  systemInstructions: string
}

export interface ModelDraft extends SidebarModel {
  sourceId?: string
}

export type SidebarMessage =
  | { type: 'loadCommands'; sessionId: string }
  | { type: 'runCommand'; sessionId: string; name: string; args: string }
  | { type: 'ready' }
  | { type: 'openSettings' }
  | {
      type: 'saveSettings'
      provider: string
      baseUrl: string
      apiKey?: string
      clearApiKey: boolean
      sandboxMode: SandboxMode
      tracing?: OtelTracingSettings
    }
  | { type: 'saveMcpServers'; mcpServers: SidebarMcpServer[] }
  | { type: 'saveTools'; disabledToolBundles: string[] }
  | { type: 'submit'; prompt: string; includeSelection: boolean; reasoningEffort?: string | null; sessionId?: string; browserAttachmentIds?: string[] }
  | { type: 'toggleBrowserPicker' }
  | { type: 'removeBrowserAttachment'; sessionId: string; id: string }
  | { type: 'newSession' }
  | { type: 'conversationsRefresh'; before?: string }
  | { type: 'conversationLoad'; conversationId: string }
  | { type: 'conversationRename'; conversationId: string; title: string; pinned?: boolean }
  | { type: 'refreshModels' }
  | { type: 'loadModelCatalog' }
  | { type: 'saveModelCatalog'; models: ModelDraft[] }
  | { type: 'selectModel'; model: string }
  | { type: 'setSandboxMode'; sandboxMode: SandboxMode }
  | { type: 'cancelTurn' }
  | { type: 'previewRequest'; prompt: string }
  | { type: 'cancelRequestPreview' }
  | { type: 'approvalDecision'; sessionId: string; requestId: string; outcome: 'allowed-once' | 'rejected' }
  | { type: 'questionAnswer'; sessionId: string; requestId: string; answer: UserQuestionAnswer }
  | { type: 'uiAction'; sessionId: string; callId: string; action: GenUiAction }

export interface WebviewApi {
  postMessage(message: SidebarMessage): void
}

export type IncomingMessage =
  | { type: 'commandCatalog'; sessionId: string; catalog: CommandCatalog; error?: string }
  | { type: 'commandResult'; sessionId: string; name: string; kind: 'success' | 'error'; text?: string; contextTokens?: number }
  | { type: 'conversationsList'; rows: ConversationSummary[]; message?: string }
  | { type: 'transcriptSeed'; sessionId: string; messages: TranscriptRow[] }
  | { type: 'submitFailed'; sessionId: string; message: string }
  | { type: 'questionRequest'; request: PendingUserQuestion }
  | { type: 'questionResolved'; sessionId: string; requestId: string; status: 'answered' | 'cancelled' | 'unavailable'; answer?: UserQuestionAnswer }
  | { type: 'questionAnswerFailed'; sessionId: string; requestId: string; message: string }
  | { type: 'browserContext'; state: BrowserContextState }
  | { type: 'browserSubmitFailed'; sessionId: string; message: string }
  | { type: 'state'; state: { activeSessionId: string; runtimeState: RuntimeState; extensionInfo?: ExtensionInfo; reasoningEffort?: string; selection?: SelectionMetadata; browserContext?: BrowserContextState; pendingQuestions?: PendingUserQuestion[] }; resetTranscript?: boolean }
  | { type: 'settings'; settings: SidebarSettings }
  | { type: 'settingsSaved'; settings: SidebarSettings; restarting: boolean }
  | { type: 'selection'; selection?: SelectionMetadata }
  | { type: 'codeChanges'; sessionId: string; changes: CodeChange[]; active: boolean }
  | { type: 'notification'; sessionId: string; notification: unknown }
  | { type: 'assistantStream'; sessionId: string; agentSessionId: string; frame: unknown }
  | { type: 'toolPresentation'; sessionId: string; callId: string; view: ToolPresentation }
  | { type: 'error'; message: string }
  | { type: 'accepted'; sessionId: string; modelId: string; reasoningEffort?: string }
  | { type: 'discoveredModels'; models: SidebarDiscoveredModel[]; error?: string }
  | { type: 'modelCatalog'; models: SidebarModel[]; reasoningHistory: Record<string, string>; error?: string }
  | { type: 'modelCatalogSaved'; models: SidebarModel[]; reasoningHistory: Record<string, string>; runtimeRestarting: boolean }
  | { type: 'requestPreviewState'; state: 'loading' | 'success' | 'error' | 'cancelled'; preview?: RequestPreviewResult; message?: string }
  | {
      type: 'approvalRequest'
      sessionId: string
      agentSessionId: string
      requestId: string
      toolCallId?: string
      toolName: string
      reason?: string
    }
  | {
      type: 'approvalResolved'
      sessionId: string
      requestId: string
      outcome: 'allowed-once' | 'rejected' | 'cancelled' | 'unavailable'
    }

export interface HarnessNotification {
  method?: string
  params?: Record<string, unknown>
}

export interface HarnessEvent {
  type?: string
  data?: Record<string, unknown>
}
