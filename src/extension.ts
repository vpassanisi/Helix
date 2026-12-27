import { CommandController } from './host/command-controller.js'
import * as vscode from 'vscode'
import type { ChangeTracker } from './runtime/change-tracker.js'
import { GitChangeTracker } from './runtime/git-change-tracker.js'
import { captureEditorContext, editorContextMetadata } from './runtime/editor-context.js'
import { HarnessRuntime } from './runtime/harness-runtime.js'
import type { RuntimeState } from './runtime/types.js'
import { SidebarProvider, type SidebarMessage, type SidebarState } from './sidebar/sidebar-provider.js'
import { SessionController } from './host/session-controller.js'
import { SettingsController } from './host/settings-controller.js'
import { RequestPreviewCancelledError, RequestPreviewController } from './host/request-preview-controller.js'
import { BrowserContextController } from './host/browser-context-controller.js'
import { performUiAction } from './host/ui-action.js'
import { ConversationListController } from './host/conversation-list.js'
import { ConversationLoaderController } from './host/conversation-loader.js'
import { ConversationFileStore } from './host/conversation-file-store.js'
import { invalidatePhoenixSource } from './host/phoenix-endpoint.js'
import { appendCapturedProviderRequest, armProviderRequestCapture } from './host/provider-request-capture.js'
import { validateGenUiAction, type GenUiAction } from './shared/gen-ui.js'

type SidebarHandler = (message: SidebarMessage) => Promise<void>

class ExtensionApp {
  readonly sidebar: SidebarProvider
  private readonly runtime: HarnessRuntime
  private readonly subscriptions: vscode.Disposable[] = []
  private readonly changeTracker: ChangeTracker
  private readonly settings: SettingsController
  private readonly commands: CommandController
  private submissionGeneration = 0
  private warmGeneration = 0
  private warmTask: Promise<void> | undefined
  private readonly requestPreview: RequestPreviewController
  private readonly session: SessionController
  private readonly browserContext: BrowserContextController
  private readonly conversationStore: ConversationFileStore
  private readonly conversationList: ConversationListController
  private readonly conversationLoader: ConversationLoaderController
  private submitting = false
  private generating = false
  private readonly messageHandlers: Record<SidebarMessage['type'], SidebarHandler>
  private readonly outputChannel: vscode.OutputChannel
  private runtimeState: RuntimeState = 'stopped'
  private selection: SidebarState['selection']
  private disposed = false

  constructor(private readonly context: vscode.ExtensionContext) {
    this.outputChannel = vscode.window.createOutputChannel('Helix Provider Requests')
    this.subscriptions.push(this.outputChannel)
    this.sidebar = new SidebarProvider(
      context.extensionUri,
      () => this.getSidebarState(),
      (message) => this.handleMessage(message),
      context.extensionMode === vscode.ExtensionMode.Development,
    )
    this.changeTracker = new GitChangeTracker(
      vscode.workspace.workspaceFolders?.[0]?.uri,
      (update) => this.sidebar.post({ type: 'codeChanges', ...update }),
    )
    this.subscriptions.push(this.changeTracker)

    this.runtime = new HarnessRuntime({
      onHandlerError: (error) => this.postError(error),
      onControlEvent: (event) => {
        if (event.method === 'provider.requestCaptured') {
          appendCapturedProviderRequest(this.outputChannel, event.params)
          return
        }
        if (event.method === 'commands.changed') { this.commands?.invalidate(); void this.loadCommands(); return }
        this.session.handleControlEvent(event)
      },
      onLifecycleError: (error) => this.postError(error),
    })
    this.settings = new SettingsController({
      context,
      runtime: this.runtime,
      sidebar: this.sidebar,
      getRuntimeState: () => this.runtimeState,
      getActiveSessionId: () => this.session.currentSessionId,
      onError: (error) => this.postError(error),
    })
    this.commands = new CommandController({
      currentSession: () => this.session.currentSessionId,
      catalog: async (sessionId) => {
        if (this.runtimeState !== 'ready') await this.runtime.start(await this.settings.runtimeOptions())
        return this.runtime.commandCatalog(sessionId)
      },
      run: async (sessionId, name, args) => {
        // A command typed while the warm start is still in flight queues behind it:
        // the Host runs a command against the session's Agent, and warming is what
        // opens it, so running early answers that a chat has to start first.
        await this.warmTask
        if (this.runtimeState !== 'ready') await this.runtime.start(await this.settings.runtimeOptions())
        if (sessionId !== this.session.currentSessionId) throw new Error('The session changed before the command ran.')
        return this.runtime.runCommand(sessionId, name, args)
      },
      publishCatalog: (sessionId, catalog, error) => this.sidebar.post({
        type: 'commandCatalog', sessionId, catalog, ...(error === undefined ? {} : { error }),
      }),
      publishResult: (sessionId, name, kind, text) => this.sidebar.post({
        type: 'commandResult', sessionId, name, kind, ...(text === undefined ? {} : { text }),
      }),
    })
    this.subscriptions.push(vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('deepseekHarness.otelTracing')) {
        // The conversations read resolves from the tracing settings, so an edit made
        // outside the sidebar drops the endpoint kept for a minute.
        invalidatePhoenixSource()
        if (!this.settings.isApplyingTracingConfig()) void this.settings.restartForPluginSettings()
      }
      if (event.affectsConfiguration('deepseekHarness.plugins')) void this.settings.restartForPluginSettings()
    }))
    this.requestPreview = new RequestPreviewController({
      getRuntimeOptions: () => this.settings.runtimeOptions(),
      resolveReasoningEffort: () => this.settings.resolveReasoningEffort(null),
      prepareModelInstructions: async () => {
        const options = await this.settings.runtimeOptions()
        return this.settings.modelInstructions(options.model)
      },
    })
    this.session = new SessionController({
      runtime: this.runtime,
      sidebar: this.sidebar,
      changeTracker: this.changeTracker,
      getRuntimeState: () => this.runtimeState,
      getRuntimeOptions: () => this.settings.runtimeOptions(),
      getEditorContext: (includeSelection) => captureEditorContext(includeSelection ? vscode.window.activeTextEditor : undefined),
      getMaxSelectionCharacters: () => vscode.workspace
        .getConfiguration('deepseekHarness')
        .get<number>('maxSelectionCharacters', 32_000),
      getSelectedModelId: () => vscode.workspace.getConfiguration('deepseekHarness').get<string>('model', 'deepseek-flash'),
      resolveReasoningEffort: (selection, modelId) => this.settings.resolveReasoningEffort(selection, modelId),
      getModelInstructions: (modelId) => this.settings.modelInstructions(modelId),
      rememberReasoningEffort: async (modelId, effort) => {
        try {
          await this.settings.rememberReasoningEffort(modelId, effort)
        } catch (error) {
          void vscode.window.showWarningMessage(`Could not remember the reasoning effort: ${error instanceof Error ? error.message : String(error)}`)
        }
      },
      onError: (error) => this.postError(error),
      onStateChanged: (resetTranscript) => {
        if (resetTranscript) {
          this.generating = false
          this.browserContext?.reset(this.session.currentSessionId)
        }
        this.selection = editorSelection()
        this.sidebar.post({ type: 'state', state: this.getSidebarState(), resetTranscript })
      },
      onRunStatus: (running) => { this.generating = running },
    })

    this.browserContext = new BrowserContextController({
      sessionId: () => this.session.currentSessionId,
      maxCharacters: () => vscode.workspace.getConfiguration('deepseekHarness').get<number>('maxBrowserContextCharacters', 32_000),
      busy: () => this.submitting || this.generating,
      onState: (state) => this.sidebar.post({ type: 'browserContext', state }),
    })

    this.subscriptions.push(this.runtime.onStateChange(({ state, message }) => {
      this.runtimeState = state
      if (state === 'stopped' || state === 'error') {
        this.generating = false
        this.session.clearPendingQuestions(state === 'error' ? 'unavailable' : 'cancelled')
      }
      if (state === 'ready') { this.commands.invalidate(); void this.loadCommands() }
      this.sidebar.post({ type: 'state', state: this.getSidebarState() })
      if (message !== undefined) this.sidebar.post({ type: 'error', message })
    }))

    // The conversation picker reads Phoenix; loading one fills this chat.
    // Names and pins live in ~/.helix/conversations.json, which no editor profile
    // scopes, so a conversation carries its name to the next folder and to the next
    // profile. Earlier builds kept them in editor state, per folder and then per
    // profile: nothing reads those maps any more, so a name set in such a build is
    // simply a conversation that needs naming once again.
    this.conversationStore = new ConversationFileStore()
    this.conversationList = new ConversationListController({
      secrets: this.context.secrets,
      store: this.conversationStore,
      publish: (rows, message) => this.sidebar.post({ type: 'conversationsList', rows, ...(message === undefined ? {} : { message }) }),
      log: (line) => this.outputChannel.appendLine(line),
    })
    this.conversationLoader = new ConversationLoaderController({
      secrets: this.context.secrets,
      currentSession: () => this.session.currentSessionId,
      publishResult: (sessionId, name, kind, text, contextTokens) => {
        // The chat shows the rule and the size it loaded. The full fidelity report,
        // which names dropped spans, missing bodies and repaired calls, goes to the
        // Output log, where the exporter's own lines already are.
        if (text !== undefined && text !== '') this.outputChannel.appendLine(text)
        this.sidebar.post({ type: 'commandResult', sessionId, name, kind, text, ...(contextTokens === undefined ? {} : { contextTokens }) })
      },
      publishTranscript: (sessionId, rows) => this.sidebar.post({ type: 'transcriptSeed', sessionId, messages: rows }),
      loadSession: (sessionId) => this.session.loadSession(sessionId),
    })

    this.messageHandlers = {
      loadCommands: async (message) => { await this.loadCommands((message as Extract<SidebarMessage, { type: 'loadCommands' }>).sessionId) },
      runCommand: async (message) => {
        const run = message as Extract<SidebarMessage, { type: 'runCommand' }>
        await this.commands.run(run.sessionId, run.name, run.args)
      },
      ready: () => this.handleReady(),
      openSettings: () => this.handleOpenSettings(),
      saveSettings: (message) => this.settings.run(() => this.settings.saveSettings(message as Extract<SidebarMessage, { type: 'saveSettings' }>)),
      saveMcpServers: (message) => this.settings.run(() => this.settings.saveMcpServers(message as Extract<SidebarMessage, { type: 'saveMcpServers' }>)),
      saveTools: (message) => this.settings.run(() => this.settings.saveTools(message as Extract<SidebarMessage, { type: 'saveTools' }>)),
      refreshModels: () => this.settings.run(() => this.settings.fetchModels()),
      loadModelCatalog: () => this.settings.run(() => this.settings.loadModelCatalog()),
      saveModelCatalog: (message) => this.settings.run(() => this.settings.saveModelCatalog(message as Extract<SidebarMessage, { type: 'saveModelCatalog' }>)),
      selectModel: (message) => this.settings.run(async () => {
        const selected = await this.settings.selectModel(message as Extract<SidebarMessage, { type: 'selectModel' }>)
        if (!selected) return
        this.session.resetReasoningEffort()
        this.sidebar.post({ type: 'state', state: this.getSidebarState() })
      }),
      setSandboxMode: (message) => this.settings.run(() => this.settings.setSandboxMode(message as Extract<SidebarMessage, { type: 'setSandboxMode' }>)),
      toggleBrowserPicker: () => this.browserContext.toggle(),
      removeBrowserAttachment: async (message) => {
        const remove = message as Extract<SidebarMessage, { type: 'removeBrowserAttachment' }>
        this.browserContext.remove(remove.sessionId, remove.id)
      },
      submit: (message) => {
        const submit = message as Extract<SidebarMessage, { type: 'submit' }>
        return this.settings.run(() => this.submitPrompt(submit))
      },
      cancelTurn: async () => { ++this.submissionGeneration; this.generating = false; await this.session.cancelTurn() },
      previewRequest: (message) => this.handleRequestPreview(message as Extract<SidebarMessage, { type: 'previewRequest' }>),
      cancelRequestPreview: () => this.requestPreview.cancel(),
      approvalDecision: (message) => this.session.resolveApproval(message as Extract<SidebarMessage, { type: 'approvalDecision' }>),
      questionAnswer: (message) => this.session.answerQuestion(message as Extract<SidebarMessage, { type: 'questionAnswer' }>),
      uiAction: (message) => this.handleUiAction(message as Extract<SidebarMessage, { type: 'uiAction' }>),
      conversationsRefresh: (message) => this.conversationList.refreshOnce((message as Extract<SidebarMessage, { type: 'conversationsRefresh' }>).before),
      conversationLoad: (message) => this.conversationLoader.load((message as Extract<SidebarMessage, { type: 'conversationLoad' }>).conversationId),
      conversationRename: (message) => {
        const rename = message as Extract<SidebarMessage, { type: 'conversationRename' }>
        return this.conversationList.rename(rename.conversationId, rename.title, rename.pinned)
      },
      newSession: () => this.newSession(),
    }
  }

  /**
   * A card's intent, from a spec the model wrote. The shape arrives checked at
   * the wire; this is where it is measured against what is true now: the URL
   * scheme, the folders that are open. A card names what it wants; the Host
   * decides whether it may have it, and nothing is opened quietly in the
   * background.
   */
  private async handleUiAction(message: Extract<SidebarMessage, { type: 'uiAction' }>): Promise<void> {
    let action: GenUiAction
    try {
      action = validateGenUiAction(message.action, (vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri.fsPath))
    } catch (error) {
      this.postError(error)
      return
    }
    await performUiAction(
      action,
      (sessionAction) => this.session.handleUiAction(message.sessionId, sessionAction),
      (error) => this.postError(error),
    )
  }

  refreshSelection(): void {
    this.selection = editorSelection()
    this.sidebar.post({ type: 'selection', selection: this.selection })
  }

  async newSession(): Promise<void> {
    ++this.submissionGeneration
    await this.browserContext.stop()
    // Tool bundles are launch scoped, so a saved change is applied as the old
    // session is being left behind, never while it is in use.
    if (await this.settings.applyDeferredToolBundles()) this.session.resetReasoningEffort()
    await this.session.newSession()
    this.warmTask = this.warmSession()
  }

  /**
   * Warm the session the composer is showing: start the runtime and open the
   * DSH Agent behind the session. The Host runs a composer command against that
   * Agent, so without this the first line typed — `/plan` — answers that a chat
   * has to start first. Failures are left to the runtime state listener, which
   * reports the state and its message once.
   */
  async warmSession(): Promise<void> {
    const generation = ++this.warmGeneration
    const sessionId = this.session.currentSessionId
    try {
      if (this.runtimeState !== 'ready') await this.runtime.start(await this.settings.runtimeOptions())
      if (this.disposed || generation !== this.warmGeneration || sessionId !== this.session.currentSessionId) return
      await this.runtime.ensureSession(sessionId)
    } catch {
      // The start already told the Webview why it failed.
    }
  }

  toggleBrowserPicker(): Promise<void> { return this.browserContext.toggle() }

  private async submitPrompt(submit: Extract<SidebarMessage, { type: 'submit' }>): Promise<void> {
    const sessionId = this.session.currentSessionId
    const ids = submit.browserAttachmentIds ?? []
    if (submit.sessionId && submit.sessionId !== sessionId) return
    if (this.session.questions.length > 0) return
    if (this.submitting) return
    this.submitting = true
    const generation = ++this.submissionGeneration
    try {
      if (this.runtimeState !== 'ready') await this.runtime.start(await this.settings.runtimeOptions())
      if (generation !== this.submissionGeneration || sessionId !== this.session.currentSessionId) {
        this.sidebar.post({ type: 'submitFailed', sessionId, message: 'Submission cancelled.' })
        return
      }
      const snapshots = this.browserContext.snapshot(sessionId, ids)
      await this.browserContext.stop()
      const accepted = await this.session.submit(submit.prompt, submit.includeSelection, submit.reasoningEffort ?? null, snapshots,
        vscode.workspace.getConfiguration('deepseekHarness').get<number>('maxBrowserContextCharacters', 32_000))
      if (!accepted) this.sidebar.post({ type: 'submitFailed', sessionId, message: 'The message could not be submitted. Your draft was retained.' })
      if (accepted && sessionId === this.session.currentSessionId) {
        this.generating = true
        this.browserContext.consume(sessionId, ids)
      }
    } catch (error) {
      this.sidebar.post({ type: 'submitFailed', sessionId, message: error instanceof Error ? error.message : String(error) })
    } finally { this.submitting = false }
  }

  async shutdown(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    ++this.warmGeneration
    await this.browserContext.dispose()
    await this.session.dispose()
    for (const subscription of this.subscriptions.splice(0)) subscription.dispose()
    this.sidebar.dispose()
    await this.runtime.dispose()
  }

  private async handleMessage(message: SidebarMessage): Promise<void> {
    await this.messageHandlers[message.type](message)
  }

  private async handleReady(): Promise<void> {
    // The Webview's `ready` is the only bootstrap post that is guaranteed to reach a
    // script that is listening: the post in resolveWebviewView is sent to a document
    // that may not have run yet, and a Webview reload (the dev watcher rebuilds
    // out/webview, and a fresh install runs a cold bundle) resets the app with no
    // state on its way. Losing that one post leaves activeSessionId empty, and every
    // session-scoped reply is then dropped by the Webview's session guard: no command
    // catalog is requested, the About page shows no version, and the `accepted` ack
    // that clears the composer is discarded. So the full state leads the other
    // replies, because the selection and replay messages below depend on the guard.
    this.sidebar.post({ type: 'state', state: this.getSidebarState(), resetTranscript: true })
    this.refreshSelection()
    this.session.replayPendingApprovals()
    this.session.replayPendingQuestions()
    await this.settings.postSettings()
    this.warmTask = this.warmSession()
  }

  private async loadCommands(sessionId = this.session.currentSessionId): Promise<void> {
    if (sessionId !== this.session.currentSessionId || this.disposed) return
    await this.commands.load(sessionId)
  }

  private async handleOpenSettings(): Promise<void> {
    await this.settings.postSettings()
  }

  private async handleRequestPreview(message: Extract<SidebarMessage, { type: 'previewRequest' }>): Promise<void> {
    this.sidebar.post({ type: 'requestPreviewState', state: 'loading' })
    try {
      const preview = await this.requestPreview.run(message.prompt)
      this.sidebar.post({ type: 'requestPreviewState', state: 'success', preview })
    } catch (error) {
      this.sidebar.post({
        type: 'requestPreviewState',
        state: error instanceof RequestPreviewCancelledError ? 'cancelled' : 'error',
        ...(error instanceof RequestPreviewCancelledError ? {} : { message: error instanceof Error ? error.message : String(error) }),
      })
    }
  }

  async captureNextProviderRequest(): Promise<void> {
    if (this.runtimeState !== 'ready') {
      void vscode.window.showErrorMessage('Start a chat before arming provider request capture.')
      return
    }
    await armProviderRequestCapture(this.runtime, this.session.currentSessionId, this.outputChannel)
  }

  private getSidebarState(): SidebarState {
    const manifest = this.context.extension.packageJSON
    return {
      extensionInfo: {
        name: manifest.displayName ?? manifest.name,
        version: manifest.version,
        vscodeVersion: vscode.version,
        license: manifest.license,
      },
      activeSessionId: this.session.currentSessionId,
      runtimeState: this.runtimeState,
      reasoningEffort: this.session.currentReasoningEffort,
      selection: this.selection,
      browserContext: this.browserContext?.state,
      pendingQuestions: this.session.questions,
    }
  }

  private postError(error: unknown): void {
    this.generating = false
    this.sidebar.post({
      type: 'error',
      message: error instanceof Error ? error.message : String(error),
    })
  }
}

function editorSelection(): SidebarState['selection'] {
  return editorContextMetadata(vscode.window.activeTextEditor)
}

let activeApp: ExtensionApp | undefined

export function activate(context: vscode.ExtensionContext): void {
  const app = new ExtensionApp(context)
  activeApp = app
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('dsh.sidebar', app.sidebar, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand('dsh.openSidebar', () => vscode.commands.executeCommand('workbench.view.extension.dsh')),
    vscode.commands.registerCommand('dsh.newSession', () => app.newSession()),
    vscode.commands.registerCommand('dsh.selectBrowserElements', async () => {
      await vscode.commands.executeCommand('dsh.openSidebar')
      await app.toggleBrowserPicker()
    }),
    vscode.commands.registerCommand('dsh.captureNextProviderRequest', () => app.captureNextProviderRequest()),
    vscode.commands.registerCommand('dsh.runSmokeTests', async () => {
      // Development-only: the smoke suites import test scaffolding, so load
      // them on demand instead of at activation.
      const { runSmokeTests } = await import('./test/smoke-runner.js')
      const channel = vscode.window.createOutputChannel('Helix Smoke Tests')
      context.subscriptions.push(channel)
      try {
        await runSmokeTests(channel)
      } catch (error) {
        channel.appendLine(`[smoke] runner failed: ${String(error)}`)
        vscode.window.showErrorMessage(`Helix smoke runner failed: ${String(error)}`)
      }
    }),
    vscode.commands.registerCommand('dsh.askSelection', async () => {
      await vscode.commands.executeCommand('dsh.openSidebar')
      app.refreshSelection()
    }),
    vscode.window.onDidChangeTextEditorSelection(() => app.refreshSelection()),
    vscode.window.onDidChangeActiveTextEditor(() => app.refreshSelection()),
    vscode.workspace.onDidChangeWorkspaceFolders(() => app.refreshSelection()),
  )
}

export async function deactivate(): Promise<void> {
  const app = activeApp
  activeApp = undefined
  if (app !== undefined) await app.shutdown()
}
