import { randomUUID } from 'node:crypto'
import type { ChangeTracker } from '../runtime/change-tracker.js'
import { ControlBridgeError, type ControlEvent } from '../runtime/control-bridge.js'
import type { HarnessRuntime } from '../runtime/harness-runtime.js'
import { buildPromptContent, type EditorContext } from '../runtime/prompt-context.js'
import { isControlApprovalResult } from '../runtime/control-protocol.js'
import type { RoutedNotification, RuntimeOptions, RuntimeState } from '../runtime/types.js'
import { SessionHierarchy } from '../runtime/session-hierarchy.js'
import { stringValue } from '../shared/value-utils.js'
import { isToolPresentation } from '../shared/tool-presentation.js'
import type { BrowserElementContext } from '../shared/browser-context.js'
import { validateUserQuestion, validatePlanReviewQuestion, validateQuestionAnswer, isPlanReview, type PendingUserQuestion } from '../shared/user-question.js'
import type { GenUiAction } from '../shared/gen-ui.js'
import type {
  SidebarProvider,
  SidebarMessage,
  SidebarOutgoingMessage,
} from '../sidebar/sidebar-provider.js'

const APPROVAL_LINEAGE_TIMEOUT_MS = 2_000

interface PendingApproval {
  rootSessionId: string
  agentSessionId: string
  toolCallId?: string
  toolName: string
  reason?: string
  state: 'pending' | 'resolving'
}

interface BufferedApproval {
  event: ControlEvent
  timer: ReturnType<typeof setTimeout>
}

interface SessionCompletionWait {
  pending: number
  deferredStatus?: RoutedNotification
}

export interface SessionControllerOptions {
  runtime: HarnessRuntime
  sidebar: SidebarProvider
  changeTracker: ChangeTracker
  getRuntimeState: () => RuntimeState
  getRuntimeOptions: () => Promise<RuntimeOptions>
  getEditorContext: (includeSelection: boolean) => EditorContext | undefined
  getMaxSelectionCharacters: () => number
  getSelectedModelId: () => string
  resolveReasoningEffort: (selection: string | null, modelId: string) => Promise<string | undefined>
  getModelInstructions: (modelId: string) => Promise<string | undefined>
  rememberReasoningEffort: (modelId: string, effort: string | undefined) => Promise<void>
  onError: (error: unknown) => void
  onStateChanged: (resetTranscript?: boolean) => void
  onRunStatus?: (running: boolean) => void
}

export class SessionController {
  private activeSessionId = randomUUID()
  private sessionRoute: { dispose(): void } | undefined
  private readonly sessionHierarchy = new SessionHierarchy()
  private readonly pendingApprovals = new Map<string, PendingApproval>()
  private readonly bufferedApprovals = new Map<string, BufferedApproval>()
  private readonly pendingQuestions = new Map<string, PendingUserQuestion & { resolving: boolean }>()
  private readonly completionWaits = new Map<string, SessionCompletionWait>()
  private promptGeneration = 0
  private disposed = false
  private activeReasoningEffort: string | undefined

  constructor(private readonly options: SessionControllerOptions) {
    this.registerSessionRoute(this.activeSessionId)
  }

  get currentSessionId(): string {
    return this.activeSessionId
  }

  get questions(): PendingUserQuestion[] {
    return [...this.pendingQuestions.values()].map(({ resolving: _resolving, ...question }) => question)
  }

  clearPendingQuestions(status: 'cancelled' | 'unavailable' = 'cancelled'): void {
    for (const pending of this.pendingQuestions.values()) {
      this.options.sidebar.post({ type: 'questionResolved', sessionId: pending.sessionId, requestId: pending.requestId, status })
    }
    this.pendingQuestions.clear()
  }

  replayPendingQuestions(): void {
    for (const request of this.questions) this.options.sidebar.post({ type: 'questionRequest', request })
  }

  async answerQuestion(message: Extract<SidebarMessage, { type: 'questionAnswer' }>): Promise<void> {
    if (message.sessionId !== this.activeSessionId) return
    const pending = this.pendingQuestions.get(message.requestId)
    if (!pending || pending.sessionId !== message.sessionId || pending.resolving) return
    try {
      const answer = validateQuestionAnswer(pending.question, message.answer)
      pending.resolving = true
      await this.options.runtime.answerQuestion(pending.sessionId, pending.requestId, answer)
    } catch (error) {
      // A resolution can arrive before an acknowledgement or a transport error.
      if (this.pendingQuestions.get(message.requestId) !== pending) return
      pending.resolving = false
      this.options.sidebar.post({ type: 'questionAnswerFailed', sessionId: pending.sessionId, requestId: pending.requestId,
        message: error instanceof Error ? error.message : String(error) })
    }
  }

  /**
   * What a card asked for, once the Host has re-validated it. A prompt starts a
   * turn; an inject joins the turn that is already running. Opening files and
   * links is not the conversation's business, so it never reaches here.
   */
  async handleUiAction(sessionId: string, action: GenUiAction): Promise<void> {
    if (sessionId !== this.activeSessionId) return
    if (action.kind === 'prompt') {
      await this.submit(action.text, false)
      return
    }
    if (action.kind !== 'inject') return
    try {
      await this.options.runtime.inject(sessionId, action.text)
    } catch (error) {
      this.options.onError(error)
    }
  }

  get currentReasoningEffort(): string | undefined {
    return this.activeReasoningEffort
  }

  resetReasoningEffort(): void {
    this.activeReasoningEffort = undefined
  }

  async newSession(): Promise<void> {
    const previousSessionId = this.activeSessionId
    await this.retireSession(previousSessionId)
    this.activeSessionId = randomUUID()
    this.activeReasoningEffort = undefined
    this.registerSessionRoute(this.activeSessionId)
    this.options.onStateChanged(true)
  }

  /**
   * Make one past conversation the chat shows, under the id it already has.
   *
   * The caller fills the transcript: the route moves, the chat resets, and the id
   * Phoenix knows the conversation by becomes the active one, so the turns that
   * follow are traced onto that conversation.
   *
   * The runtime is then asked to open that id, and this is what carries the
   * history into the Agent. A prompt alone does not: the runtime mints a session
   * on a first prompt from an empty seed, so a conversation whose turns are on
   * screen would answer as a chat that had never happened. Only a resume reads
   * the stored log into the Agent. A runtime that is not running yet resumes
   * routed ids when it starts, so this is the door for a runtime already running.
   */
  async loadSession(sessionId: string): Promise<void> {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sessionId)) {
      this.options.onError(new Error(`A loaded conversation needs a session id, got "${sessionId}".`))
      return
    }
    await this.retireSession(this.activeSessionId)
    this.activeSessionId = sessionId as typeof this.activeSessionId
    this.activeReasoningEffort = undefined
    this.registerSessionRoute(this.activeSessionId)
    await this.options.runtime.resumeSession(this.activeSessionId)
    this.options.onStateChanged(true)
  }

  /** Close what the chat showed, so the conversation that follows starts clean. */
  private async retireSession(previousSessionId: string): Promise<void> {
    ++this.promptGeneration
    this.completionWaits.delete(previousSessionId)

    try {
      await this.options.runtime.cancelTurn(previousSessionId)
    } catch (error) {
      if (!isInactiveRuntimeError(error)) this.options.onError(error)
    }

    await this.rejectPendingApprovals()
    this.clearPendingQuestions()
    this.options.changeTracker.finish(previousSessionId)
    this.disposeRoute()
    this.sessionHierarchy.clear()
  }

  async submit(prompt: string, includeSelection: boolean, reasoningEffortSelection: string | null = null, browserContext: readonly BrowserElementContext[] = [], maxBrowserCharacters = 32_000): Promise<boolean> {
    if (this.pendingQuestions.size > 0) return false
    const generation = ++this.promptGeneration
    const sessionId = this.activeSessionId
    const modelId = this.options.getSelectedModelId()
    const contentBlocks = buildPromptContent(
      prompt,
      this.options.getEditorContext(includeSelection),
      this.options.getMaxSelectionCharacters(),
      browserContext,
      maxBrowserCharacters,
    )

    const releaseCompletionWait = this.beginCompletionWait(sessionId)
    let promptAccepted = false
    try {
      const reasoningEffort = await this.options.resolveReasoningEffort(reasoningEffortSelection, modelId)
      if (this.options.getRuntimeState() !== 'ready') {
        await this.options.runtime.start(await this.options.getRuntimeOptions())
      }
      if (!this.isCurrent(generation, sessionId)) return false
      // The model card's own instructions, staged for this session only.
      const modelInstructions = (await this.options.getModelInstructions(modelId)) ?? null
      await this.options.runtime.stageModelInstructions?.(sessionId, modelInstructions)?.catch(() => undefined)
      if (!this.isCurrent(generation, sessionId)) return false
      await this.options.runtime.setReasoningEffort(sessionId, reasoningEffort ?? null)
      if (!this.isCurrent(generation, sessionId)) return false
      await this.options.runtime.prompt(sessionId, contentBlocks)
      promptAccepted = true
      void this.waitForSessionCompletion(sessionId, releaseCompletionWait)
      if (!this.isCurrent(generation, sessionId)) return false
      this.activeReasoningEffort = reasoningEffort
      await this.options.rememberReasoningEffort(modelId, reasoningEffort)
      this.options.sidebar.post({ type: 'accepted', sessionId, modelId, reasoningEffort })
      return true
    } catch (error) {
      if (!promptAccepted) releaseCompletionWait()
      this.options.changeTracker.finish(sessionId)
      if (this.isCurrent(generation, sessionId)) this.options.onError(error)
      return false
    } finally {
      if (!promptAccepted) releaseCompletionWait()
    }
  }

  async cancelTurn(): Promise<void> {
    ++this.promptGeneration
    this.options.changeTracker.finish(this.activeSessionId)
    try {
      await this.options.runtime.cancelTurn(this.activeSessionId)
    } catch (error) {
      this.options.onError(error)
    } finally {
      this.clearPendingQuestions()
    }
  }

  async resolveApproval(message: Extract<SidebarMessage, { type: 'approvalDecision' }>): Promise<void> {
    if (message.sessionId !== this.activeSessionId) return
    const pending = this.pendingApprovals.get(message.requestId)
    if (pending === undefined || pending.rootSessionId !== this.activeSessionId || pending.state !== 'pending') return

    pending.state = 'resolving'
    try {
      await this.options.runtime.resolveApproval(pending.agentSessionId, message.requestId, message.outcome)
    } catch (error) {
      pending.state = 'pending'
      this.options.onError(error)
    }
  }

  replayPendingApprovals(): void {
    for (const [requestId, pending] of this.pendingApprovals) {
      if (pending.rootSessionId !== this.activeSessionId) continue
      this.postApprovalRequest(requestId, pending)
    }
  }

  handleControlEvent(event: ControlEvent): void {
    if (event.method === 'question.request') {
      if (event.sessionId !== this.activeSessionId || this.disposed) return
      const requestId = stringValue(event.params.requestId)
      const toolCallId = stringValue(event.params.toolCallId)
      if (!requestId || !toolCallId || this.pendingQuestions.has(requestId)) return
      try {
        const question = isPlanReview(event.params.question)
          ? validatePlanReviewQuestion(event.params.question)
          : validateUserQuestion(event.params.question)
        const request = { sessionId: event.sessionId, requestId, toolCallId, question }
        this.pendingQuestions.set(requestId, { ...request, resolving: false })
        this.options.sidebar.post({ type: 'questionRequest', request })
      } catch (error) {
        this.options.onError(error)
        void this.cancelTurn()
      }
      return
    }
    if (event.method === 'question.resolved') {
      if (event.sessionId !== this.activeSessionId) return
      const requestId = stringValue(event.params.requestId)
      const pending = requestId ? this.pendingQuestions.get(requestId) : undefined
      const status = event.params.status
      if (!pending || (status !== 'answered' && status !== 'cancelled' && status !== 'unavailable')) return
      try {
        const answer = status === 'answered' ? validateQuestionAnswer(pending.question, event.params.answer) : undefined
        this.pendingQuestions.delete(pending.requestId)
        this.options.sidebar.post({ type: 'questionResolved', sessionId: pending.sessionId, requestId: pending.requestId, status,
          ...(answer ? { answer } : {}) })
      } catch (error) { this.options.onError(error); void this.cancelTurn() }
      return
    }
    if (event.method === 'assistant.stream') {
      if (!this.ownsSession(this.activeSessionId, event.sessionId)) return
      this.options.sidebar.post({
        type: 'assistantStream',
        sessionId: this.activeSessionId,
        agentSessionId: event.sessionId,
        frame: event.params.frame,
      })
      return
    }
    if (event.method === 'approval.request') {
      this.handleApprovalRequest(event)
      return
    }
    if (event.method === 'tool.presentation') {
      // A tool's own card words, projected in the runtime. The Webview keys the
      // row by call id, so a child agent's call lands on the card it opened.
      if (!this.ownsSession(this.activeSessionId, event.sessionId)) return
      const callId = stringValue(event.params.callId)
      const view = event.params.view
      if (callId === undefined || !isToolPresentation(view)) return
      this.options.sidebar.post({ type: 'toolPresentation', sessionId: this.activeSessionId, callId, view })
      return
    }
    if (event.method !== 'approval.resolved') return

    const approvalId = stringValue(event.params.approvalId)
    const outcome = event.params.outcome
    if (approvalId === undefined || !isControlApprovalResult(outcome)) return

    const pending = this.pendingApprovals.get(approvalId)
    if (pending === undefined || pending.agentSessionId !== event.sessionId) return
    this.pendingApprovals.delete(approvalId)
    if (pending.rootSessionId !== this.activeSessionId) return
    this.options.sidebar.post({
      type: 'approvalResolved',
      sessionId: pending.rootSessionId,
      requestId: approvalId,
      outcome,
    })
  }

  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.completionWaits.delete(this.activeSessionId)
    if (this.pendingQuestions.size) await this.cancelTurn()
    ++this.promptGeneration
    await this.rejectPendingApprovals()
    this.options.changeTracker.finish(this.activeSessionId)
    this.disposeRoute()
    this.sessionHierarchy.clear()
  }

  private registerSessionRoute(sessionId: string): void {
    this.sessionRoute = this.options.runtime.registerSession(sessionId, (routed) => {
      this.trackSessionLineage(routed.notification)
      if (this.deferCompletionStatus(routed)) return
      this.forwardRoutedNotification(routed)
    })
  }

  private deferCompletionStatus(routed: RoutedNotification): boolean {
    const notification = routed.notification
    if (notification.method !== 'session.status') return false
    const params = notification.params ?? {}
    if (params.sessionId !== routed.rootSessionId) return false
    const pending = this.completionWaits.get(routed.rootSessionId)
    if (pending === undefined) return false
    if (params.status === 'running') {
      pending.deferredStatus = undefined
      return false
    }
    pending.deferredStatus = routed
    return true
  }

  private forwardRoutedNotification(routed: RoutedNotification): void {
    this.trackRuntimeChanges(routed.rootSessionId, routed.notification)
    this.options.sidebar.post({
      type: 'notification',
      sessionId: routed.rootSessionId,
      notification: routed.notification,
    })
  }

  private beginCompletionWait(sessionId: string): () => void {
    let pending = this.completionWaits.get(sessionId)
    if (pending === undefined) {
      pending = { pending: 0 }
      this.completionWaits.set(sessionId, pending)
    }
    pending.pending += 1
    let released = false
    return () => {
      if (released) return
      released = true
      if (this.completionWaits.get(sessionId) !== pending) return
      pending.pending -= 1
      if (pending.pending > 0) return
      this.completionWaits.delete(sessionId)
      const deferredStatus = pending.deferredStatus
      if (deferredStatus !== undefined && this.activeSessionId === sessionId && !this.disposed) {
        this.forwardRoutedNotification(deferredStatus)
      }
    }
  }

  private async waitForSessionCompletion(sessionId: string, releaseCompletionWait: () => void): Promise<void> {
    try {
      await this.options.runtime.waitForSession(sessionId)
    } catch (error) {
      if (this.activeSessionId === sessionId && !this.disposed) this.options.onError(error)
    } finally {
      releaseCompletionWait()
    }
  }

  private trackSessionLineage(notification: RoutedNotification['notification']): void {
    const params = notification.params ?? {}
    const childSessionId = stringValue(params.childSessionId)
    this.sessionHierarchy.track(notification.method, params)
    if (notification.method === 'subagent.started' && childSessionId !== undefined) {
      this.flushBufferedApprovals(childSessionId)
    }
  }

  private trackRuntimeChanges(rootSessionId: string, notification: RoutedNotification['notification']): void {
    if (notification.method !== 'session.status') return
    const params = notification.params ?? {}
    if (params.sessionId !== rootSessionId) return
    this.options.onRunStatus?.(params.status === 'running')
    if (params.status === 'running') this.options.changeTracker.start(rootSessionId)
    else this.options.changeTracker.finish(rootSessionId)
  }

  private handleApprovalRequest(event: ControlEvent): void {
    const approvalId = stringValue(event.params.approvalId)
    const toolName = stringValue(event.params.toolName)
    if (approvalId === undefined || toolName === undefined) return
    if (this.pendingApprovals.has(approvalId) || this.bufferedApprovals.has(approvalId)) return

    if (this.ownsSession(this.activeSessionId, event.sessionId)) {
      this.acceptApproval(event, approvalId, toolName)
      return
    }

    const timer = setTimeout(() => {
      this.bufferedApprovals.delete(approvalId)
      void this.rejectApproval(event.sessionId, approvalId)
    }, APPROVAL_LINEAGE_TIMEOUT_MS)
    this.bufferedApprovals.set(approvalId, { event, timer })
  }

  private acceptApproval(event: ControlEvent, approvalId: string, toolName = stringValue(event.params.toolName) ?? 'Tool call'): void {
    const buffered = this.bufferedApprovals.get(approvalId)
    if (buffered !== undefined) {
      clearTimeout(buffered.timer)
      this.bufferedApprovals.delete(approvalId)
    }

    const pending: PendingApproval = {
      rootSessionId: this.activeSessionId,
      agentSessionId: event.sessionId,
      toolCallId: stringValue(event.params.toolCallId),
      toolName,
      reason: stringValue(event.params.reason),
      state: 'pending',
    }
    this.pendingApprovals.set(approvalId, pending)
    this.postApprovalRequest(approvalId, pending)
  }

  private flushBufferedApprovals(childSessionId: string): void {
    for (const [approvalId, buffered] of this.bufferedApprovals) {
      if (buffered.event.sessionId !== childSessionId) continue
      if (!this.ownsSession(this.activeSessionId, childSessionId)) continue
      this.acceptApproval(buffered.event, approvalId)
    }
  }

  private postApprovalRequest(requestId: string, pending: PendingApproval): void {
    const message: SidebarOutgoingMessage = {
      type: 'approvalRequest',
      sessionId: pending.rootSessionId,
      agentSessionId: pending.agentSessionId,
      requestId,
      toolCallId: pending.toolCallId,
      toolName: pending.toolName,
      reason: pending.reason,
    }
    this.options.sidebar.post(message)
  }

  private async rejectPendingApprovals(): Promise<void> {
    for (const buffered of this.bufferedApprovals.values()) clearTimeout(buffered.timer)
    const pending = [...this.pendingApprovals.entries()]
    this.pendingApprovals.clear()
    this.bufferedApprovals.clear()
    await Promise.allSettled(pending.map(([requestId, approval]) =>
      this.options.runtime.resolveApproval(approval.agentSessionId, requestId, 'rejected'),
    ))
  }

  private async rejectApproval(sessionId: string, requestId: string): Promise<void> {
    try {
      await this.options.runtime.resolveApproval(sessionId, requestId, 'rejected')
    } catch {
      // The session may have ended while lineage was being established.
    }
  }

  private ownsSession(rootSessionId: string, sessionId: string): boolean {
    return this.sessionHierarchy.owns(rootSessionId, sessionId)
  }

  private isCurrent(generation: number, sessionId: string): boolean {
    return !this.disposed && generation === this.promptGeneration && sessionId === this.activeSessionId
  }

  private disposeRoute(): void {
    this.sessionRoute?.dispose()
    this.sessionRoute = undefined
  }
}

function isInactiveRuntimeError(error: unknown): boolean {
  return error instanceof ControlBridgeError && (
    error.code === 'BRIDGE_UNAVAILABLE' ||
    error.code === 'BRIDGE_CLOSED' ||
    error.code === 'BRIDGE_TIMEOUT' ||
    error.code === 'SESSION_NOT_FOUND'
  )
}
