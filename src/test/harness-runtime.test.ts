import assert from 'node:assert/strict'
import { access, readFile } from 'node:fs/promises'
import test from 'node:test'
import type { HarnessClient, HarnessClientOptions } from '@deepseek-ai/dsh-sdk-client'
import type { ControlBroker, ControlBridgeOptions } from '../runtime/control-bridge.js'
import type { ControlRequestMethod } from '../runtime/control-protocol.js'
import { HarnessRuntime } from '../runtime/harness-runtime.js'
import { REPORT_PROGRESS_TOOL_BUNDLE_ID } from '../shared/tool-bundles.js'
import { RequestPreviewCancelledError, RequestPreviewController, type RequestPreviewRuntime } from '../host/request-preview-controller.js'
import type { RuntimeOptions } from '../runtime/types.js'

function runtimeOptions(): RuntimeOptions {
  return {
    cwd: process.cwd(),
    provider: 'test-provider',
    model: 'test-model',
    sandboxMode: 'workspace-write',
    mcpServers: [],
  }
}

function fakeBridge(connected: boolean, calls: string[], capabilities: readonly ControlRequestMethod[] = []): ControlBroker {
  return {
    endpoint: 'test-endpoint',
    token: 'test-token',
    connected,
    capabilities,
    answerQuestion: async () => undefined,
    start: async () => { calls.push('bridge.start') },
    waitForConnection: async () => connected,
    cancel: async () => undefined,
    resolveApproval: async () => undefined,
    steer: async () => undefined,
    inject: async () => undefined,
    setApprovalPolicy: async () => undefined,
    setSandboxMode: async () => undefined,
    setReasoningEffort: async (sessionId, reasoningEffort) => { calls.push(`bridge.reasoning:${sessionId}:${reasoningEffort ?? 'default'}`) },
    commandCatalog: async (sessionId) => {
      calls.push(`bridge.command-catalog:${sessionId}`)
      return { commands: [{ name: 'compact', description: 'Compact older conversation history' }], available: true }
    },
    runCommand: async (sessionId, name, args) => {
      calls.push(`bridge.command:${sessionId}:${name}:${args}`)
      return { kind: 'success', text: 'Compacted 3 history items (~9,600 tokens).' }
    },
    armRequestPreview: async (sessionId, captureId) => { calls.push(`bridge.preview:${sessionId}:${captureId}`) },
    captureNextProviderRequest: async (sessionId) => { calls.push(`bridge.capture-provider-request:${sessionId}`) },
    close: async () => { calls.push('bridge.close') },
  }
}

function fakeClient(calls: string[], promptError?: Error, workingDirectoryError?: Error, resumeError?: Error): HarnessClient {
  return {
    start: () => { calls.push('client.start') },
    initialize: async () => { calls.push('client.initialize') },
    prompt: async () => {
      calls.push('client.prompt')
      if (promptError !== undefined) throw promptError
      return 'turn-1'
    },
    resumeSession: async (sessionId: string) => {
      calls.push(`client.resume:${sessionId}`)
      if (resumeError !== undefined) throw resumeError
    },
    getWorkingDirectory: async (sessionId: string) => {
      calls.push(`client.working-directory:${sessionId}`)
      if (workingDirectoryError !== undefined) throw workingDirectoryError
      return process.cwd()
    },
    request: async (method: string, params?: object) => { calls.push(`client.request:${method}:${JSON.stringify(params)}`) },
    close: async () => { calls.push('client.close') },
    subscribeSessionTree: () => ({
      close: () => undefined,
      async *[Symbol.asyncIterator]() { /* no notifications */ },
    }),
  } as unknown as HarnessClient
}

test('fails startup when the bridge does not handshake and can retry cleanly', async () => {
  const calls: string[] = []
  let bridgeCount = 0
  const runtime = new HarnessRuntime({
    createControlBridge: (_options: ControlBridgeOptions) => fakeBridge(++bridgeCount > 1, calls),
    createClient: (_options: HarnessClientOptions) => fakeClient(calls),
  })

  await assert.rejects(runtime.start(runtimeOptions()), (error: { code?: string }) => error.code === 'BRIDGE_TIMEOUT')
  assert.equal(runtime.currentState, 'error')
  assert.deepEqual(calls, ['bridge.start', 'client.start', 'client.initialize', 'client.close', 'bridge.close'])

  await runtime.start(runtimeOptions())
  assert.equal(runtime.currentState, 'ready')
  assert.equal(await runtime.prompt('session', []), 'turn-1')
  await runtime.stop()
  assert.equal(runtime.currentState, 'stopped')
})

test('cleans up a client that fails while prompting', async () => {
  const calls: string[] = []
  const runtime = new HarnessRuntime({
    createControlBridge: (_options: ControlBridgeOptions) => fakeBridge(true, calls),
    createClient: (_options: HarnessClientOptions) => fakeClient(calls, new Error('client disconnected')),
  })

  await runtime.start(runtimeOptions())
  await assert.rejects(runtime.prompt('session', []), /client disconnected/)
  assert.equal(runtime.currentState, 'error')
  assert.equal(calls.filter((call) => call === 'client.close').length, 1)
  await runtime.dispose()
})

test('waits for the DSH session and managed descendants', async () => {
  const calls: string[] = []
  const runtime = new HarnessRuntime({
    createControlBridge: (_options: ControlBridgeOptions) => fakeBridge(true, calls),
    createClient: (_options: HarnessClientOptions) => fakeClient(calls),
  })

  await runtime.start(runtimeOptions())
  await runtime.waitForSession('root-session')
  assert.equal(calls.includes('client.request:session/wait:{"sessionId":"root-session"}'), true)
  await runtime.dispose()
})

test('warming a session opens its DSH Agent before the first prompt', async () => {
  const calls: string[] = []
  const runtime = new HarnessRuntime({
    createControlBridge: (_options: ControlBridgeOptions) => fakeBridge(true, calls),
    createClient: (_options: HarnessClientOptions) => fakeClient(calls),
  })

  await runtime.start(runtimeOptions())
  await runtime.ensureSession('root-session')
  assert.deepEqual(calls, ['bridge.start', 'client.start', 'client.initialize', 'client.working-directory:root-session'],
    'the working directory read is the only wire traffic, and it mints the session')
  assert.equal(runtime.currentState, 'ready', 'warming leaves the runtime ready')
  await runtime.dispose()
})

test('warming a session starts nothing while the runtime is stopped', async () => {
  const calls: string[] = []
  const runtime = new HarnessRuntime({
    createControlBridge: (_options: ControlBridgeOptions) => fakeBridge(true, calls),
    createClient: (_options: HarnessClientOptions) => fakeClient(calls),
  })

  await runtime.ensureSession('root-session')
  assert.deepEqual(calls, [], 'the caller starts the runtime; warming alone launches no subprocess')
  await runtime.dispose()
})

test('a dead transport found while warming is reaped once', async () => {
  const calls: string[] = []
  const runtime = new HarnessRuntime({
    createControlBridge: (_options: ControlBridgeOptions) => fakeBridge(true, calls),
    createClient: (_options: HarnessClientOptions) => fakeClient(calls, undefined, new Error('runtime exited')),
  })

  await runtime.start(runtimeOptions())
  await assert.rejects(runtime.ensureSession('root-session'), /runtime exited/)
  assert.equal(runtime.currentState, 'error')
  assert.equal(calls.filter((call) => call === 'client.close').length, 1)
  await runtime.dispose()
})

test('a restart resumes routed sessions so a minted id does not read as new', async () => {
  const calls: string[] = []
  const runtime = new HarnessRuntime({
    createControlBridge: (_options: ControlBridgeOptions) => fakeBridge(true, calls),
    createClient: (_options: HarnessClientOptions) => fakeClient(calls),
  })

  const route = runtime.registerSession('root-session', () => undefined)
  await runtime.start(runtimeOptions())
  await runtime.ensureSession('root-session')
  await runtime.restart(runtimeOptions())
  route.dispose()
  await runtime.dispose()

  const mint = calls.indexOf('client.working-directory:root-session')
  const firstResume = calls.indexOf('client.resume:root-session')
  const secondInitialize = calls.lastIndexOf('client.initialize')
  const lastResume = calls.lastIndexOf('client.resume:root-session')
  assert.notEqual(firstResume, -1, 'the first start resumes routed ids before going ready')
  assert.ok(firstResume < mint, 'the first resume precedes the id being minted, so it is a no-op')
  assert.ok(lastResume > secondInitialize, 'the restart resumes the minted id after reinitializing')
  assert.equal(calls.filter((call) => call === 'client.resume:root-session').length, 2)
})

test('a restart tolerates routed ids that were never persisted', async () => {
  const calls: string[] = []
  const runtime = new HarnessRuntime({
    createControlBridge: (_options: ControlBridgeOptions) => fakeBridge(true, calls),
    createClient: (_options: HarnessClientOptions) =>
    fakeClient(calls, undefined, undefined, new Error('session "root-session" not found')),
  })

  const route = runtime.registerSession('root-session', () => undefined)
  await runtime.start(runtimeOptions())
  await runtime.restart(runtimeOptions())
  route.dispose()
  await runtime.dispose()

  assert.equal(calls.filter((call) => call === 'client.resume:root-session').length, 2)
  assert.equal(runtime.currentState, 'stopped')
})

test('a conversation loaded into a running runtime is resumed, not left to be minted', async () => {
  const calls: string[] = []
  const runtime = new HarnessRuntime({
    createControlBridge: (_options: ControlBridgeOptions) => fakeBridge(true, calls),
    createClient: (_options: HarnessClientOptions) => fakeClient(calls),
  })

  assert.equal(await runtime.resumeSession('loaded-conversation'), false, 'a runtime that is not running opens nothing')
  assert.ok(!calls.includes('client.resume:loaded-conversation'), 'and asks the client for nothing: the start resumes routed ids')

  const route = runtime.registerSession('active-session', () => undefined)
  await runtime.start(runtimeOptions())
  assert.equal(await runtime.resumeSession('loaded-conversation'), true, 'the id is opened on the running runtime')
  assert.ok(calls.indexOf('client.resume:loaded-conversation') > calls.lastIndexOf('client.initialize'),
    'the resume runs on the initialized client, so its log seeds the Agent')

  route.dispose()
  await runtime.dispose()
})

test('an id with nothing to resume resumes to false and leaves the runtime ready', async () => {
  const calls: string[] = []
  const runtime = new HarnessRuntime({
    createControlBridge: (_options: ControlBridgeOptions) => fakeBridge(true, calls),
    createClient: (_options: HarnessClientOptions) =>
    fakeClient(calls, undefined, undefined, new Error('session "loaded-conversation" not found')),
  })

  await runtime.start(runtimeOptions())
  assert.equal(await runtime.resumeSession('loaded-conversation'), false, 'an id never minted has no log to read')
  assert.equal(runtime.currentState, 'ready', 'that is not a runtime fault, so nothing is torn down')
  assert.equal(await runtime.prompt('loaded-conversation', []), 'turn-1', 'the next prompt mints it')

  await runtime.dispose()
})

test('stages reasoning effort on the running session without restarting DSH', async () => {
  const calls: string[] = []
  const runtime = new HarnessRuntime({
    createControlBridge: (_options: ControlBridgeOptions) => fakeBridge(true, calls),
    createClient: (_options: HarnessClientOptions) => fakeClient(calls),
  })

  await runtime.start(runtimeOptions())
  await runtime.setReasoningEffort('active-session', 'high')
  await runtime.armRequestPreview('active-session', 'capture-id')
  await runtime.prompt('active-session', [])

  assert.deepEqual(calls, [
    'bridge.start',
    'client.start',
    'client.initialize',
    'bridge.reasoning:active-session:high',
    'bridge.preview:active-session:capture-id',
    'client.prompt',
  ])
  await runtime.dispose()
})

test('composer commands stay behind the bridge capability', async () => {
  const calls: string[] = []
  const silent = new HarnessRuntime({
    createControlBridge: (_options: ControlBridgeOptions) => fakeBridge(true, calls),
    createClient: (_options: HarnessClientOptions) => fakeClient(calls),
  })

  await silent.start(runtimeOptions())
  assert.deepEqual(await silent.commandCatalog('session'), { commands: [], available: false },
    'a bridge that does not advertise the registry reports no commands, not an empty catalog')
  await assert.rejects(silent.runCommand('session', 'compact', ''), /does not accept composer commands/)
  assert.deepEqual(calls, ['bridge.start', 'client.start', 'client.initialize'], 'the bridge is never asked')
  await silent.dispose()

  const callsWith: string[] = []
  const runtime = new HarnessRuntime({
    createControlBridge: (_options: ControlBridgeOptions) => fakeBridge(true, callsWith, ['commands.catalog', 'session.command']),
    createClient: (_options: HarnessClientOptions) => fakeClient(callsWith),
  })

  await runtime.start(runtimeOptions())
  assert.deepEqual(await runtime.commandCatalog('session'), {
    commands: [{ name: 'compact', description: 'Compact older conversation history' }], available: true,
  })
  assert.deepEqual(await runtime.runCommand('session', 'compact', ''), {
    kind: 'success', text: 'Compacted 3 history items (~9,600 tokens).',
  })
  assert.deepEqual(callsWith.filter((call) => call.startsWith('bridge.command')), [
    'bridge.command-catalog:session', 'bridge.command:session:compact:',
  ])
  await runtime.dispose()
})

test('writes an isolated DSH sessions root into the runtime patch', async () => {
  let clientOptions: HarnessClientOptions | undefined
  const runtime = new HarnessRuntime({
    createControlBridge: (_options: ControlBridgeOptions) => fakeBridge(true, []),
    createClient: (options: HarnessClientOptions) => {
      clientOptions = options
      return fakeClient([])
    },
  })

  await runtime.start({ ...runtimeOptions(), sessionStorageRoot: '/tmp/preview-session-store' })
  const patchPath = clientOptions?.patches?.[0]
  assert.ok(patchPath)
  const patch = await readFile(patchPath, 'utf8')
  assert.match(patch, /- id: session-persistence-jsonl\n  config:\n    root: "\/tmp\/preview-session-store"/)
  assert.match(patch, /id: helix-question-tool\n\s+name: "file:.*dsh-question-tool-plugin\.js"/)
  assert.match(patch, /id: helix-report-progress-tool\n\s+name: "file:.*dsh-report-progress-plugin\.js"\n\s+config:\n\s+enabled: true/)
  await runtime.dispose()
})

test('a progress switch off arrives as plugin config, not as a runtime disable row', async () => {
  let clientOptions: HarnessClientOptions | undefined
  const runtime = new HarnessRuntime({
    createControlBridge: (_options: ControlBridgeOptions) => fakeBridge(true, []),
    createClient: (options: HarnessClientOptions) => {
      clientOptions = options
      return fakeClient([])
    },
  })

  await runtime.start({ ...runtimeOptions(), disabledToolBundles: [REPORT_PROGRESS_TOOL_BUNDLE_ID] })
  const patchPath = clientOptions?.patches?.[0]
  assert.ok(patchPath)
  const patch = await readFile(patchPath, 'utf8')
  assert.match(patch, /id: helix-report-progress-tool\n\s+name: "file:.*dsh-report-progress-plugin\.js"\n\s+config:\n\s+enabled: false/)
  assert.equal(patch.includes('- id: "helix-report-progress"'), false)
  await runtime.dispose()
})

test('normalizes the public DeepSeek API root to the DSH Messages endpoint', async () => {
  let clientOptions: HarnessClientOptions | undefined
  const runtime = new HarnessRuntime({
    createControlBridge: (_options: ControlBridgeOptions) => fakeBridge(true, []),
    createClient: (options: HarnessClientOptions) => {
      clientOptions = options
      return fakeClient([])
    },
  })

  await runtime.start({ ...runtimeOptions(), provider: 'deepseek-official', baseUrl: 'https://api.deepseek.com/v1' })
  assert.equal(clientOptions?.env?.DEEPSEEK_BASE_URL, 'https://api.deepseek.com/anthropic')
  await runtime.dispose()
})

test('writes saved model formats and same-name effort values into the llm-pi-ai route patch', async () => {
  let clientOptions: HarnessClientOptions | undefined
  const runtime = new HarnessRuntime({
    createControlBridge: (_options: ControlBridgeOptions) => fakeBridge(true, []),
    createClient: (options: HarnessClientOptions) => {
      clientOptions = options
      return fakeClient([])
    },
  })

  await runtime.start({
    ...runtimeOptions(),
    provider: 'muse-gateway',
    savedModels: [
      {
        id: 'muse/glimmer',
        displayName: 'Muse Glimmer',
        contextWindow: 65536,
        acceptsImages: true,
        reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
        reasoningFormat: 'deepseek',
      },
      {
        id: 'muse/template',
        reasoningFormat: 'chat-template',
        reasoningEfforts: ['low', 'medium', 'high'],
        chatTemplateKwargs: { effort: { $var: 'thinking.effort' }, enabled: true },
      },
    ],
  })

  const patchPath = clientOptions?.patches?.[0]
  assert.ok(patchPath)
  const patch = await readFile(patchPath, 'utf8')
  assert.match(patch, /"muse-gateway":\n        api: openai-completions\n        apiKeyEnv: DEEPSEEK_API_KEY\n        baseURL: !!js process\.env\.DEEPSEEK_BASE_URL\n        models:/)
  assert.match(patch, /- id: "muse\/glimmer"\n            name: "Muse Glimmer"\n            contextWindow: 65536/)
  assert.match(patch, /"muse\/glimmer"[\s\S]*?input: \["text", "image"\]/)
  assert.match(patch, /"muse\/template"\n            input: \["text"\]/)
  assert.match(patch, /"medium": "medium"/)
  assert.match(patch, /thinkingFormat: "deepseek"/)
  assert.match(patch, /"muse\/template"[\s\S]*?chatTemplateKwargs:[\s\S]*?\$var: "thinking\.effort"/)
  await runtime.dispose()
})

test('registers the llm-pi-ai route for a custom provider with no saved models and no context window', async () => {
  let clientOptions: HarnessClientOptions | undefined
  const runtime = new HarnessRuntime({
    createControlBridge: (_options: ControlBridgeOptions) => fakeBridge(true, []),
    createClient: (options: HarnessClientOptions) => {
      clientOptions = options
      return fakeClient([])
    },
  })

  await runtime.start({ ...runtimeOptions(), provider: 'llama-local', model: 'qwen2.5-coder-14b-instruct-q5_k_m' })

  const patchPath = clientOptions?.patches?.[0]
  assert.ok(patchPath)
  const patch = await readFile(patchPath, 'utf8')
  assert.match(patch, /- id: llm-pi-ai\n {2}config:\n {4}providers:\n {6}"llama-local":/ )
  assert.match(patch, /"llama-local":\n {8}api: openai-completions\n {8}apiKeyEnv: DEEPSEEK_API_KEY\n {8}baseURL: !!js process\.env\.DEEPSEEK_BASE_URL\n {8}models:\n {10}- id: "qwen2\.5-coder-14b-instruct-q5_k_m"\n {12}input: \["text"\]/)
  await runtime.dispose()
})

test('keeps the context window on the bare llm-pi-ai route for a custom provider', async () => {
  let clientOptions: HarnessClientOptions | undefined
  const runtime = new HarnessRuntime({
    createControlBridge: (_options: ControlBridgeOptions) => fakeBridge(true, []),
    createClient: (options: HarnessClientOptions) => {
      clientOptions = options
      return fakeClient([])
    },
  })

  await runtime.start({ ...runtimeOptions(), provider: 'llama-local', contextWindow: 32768 })

  const patchPath = clientOptions?.patches?.[0]
  assert.ok(patchPath)
  const patch = await readFile(patchPath, 'utf8')
  assert.match(patch, /"llama-local":[\s\S]*?defaultContextWindow: 32768\n {8}models:\n {10}- id: "test-model"\n {12}contextWindow: 32768\n {12}input: \["text"\]/)
  await runtime.dispose()
})

test('does not send llm-pi-ai model formats through the fixed deepseek-official route', async () => {
  let clientOptions: HarnessClientOptions | undefined
  const runtime = new HarnessRuntime({
    createControlBridge: (_options: ControlBridgeOptions) => fakeBridge(true, []),
    createClient: (options: HarnessClientOptions) => {
      clientOptions = options
      return fakeClient([])
    },
  })
  await runtime.start({
    ...runtimeOptions(),
    provider: 'deepseek-official',
    savedModels: [{ id: 'model-a', reasoningFormat: 'deepseek', reasoningEfforts: ['low', 'medium', 'high'] }],
  })
  const patchPath = clientOptions?.patches?.[0]
  assert.ok(patchPath)
  const patch = await readFile(patchPath, 'utf8')
  assert.doesNotMatch(patch, /thinkingFormat:|"deepseek-official":/)
  assert.match(patch, /- id: "model-a"\n        inputModalities: \["text"\]/)
  await runtime.dispose()
})

test('direct DeepSeek Vision settings preserve built-in metadata and add custom models', async () => {
  let clientOptions: HarnessClientOptions | undefined
  const runtime = new HarnessRuntime({
    createControlBridge: (_options: ControlBridgeOptions) => fakeBridge(true, []),
    createClient: (options: HarnessClientOptions) => {
      clientOptions = options
      return fakeClient([])
    },
  })

  await runtime.start({
    ...runtimeOptions(),
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    contextWindow: 65536,
    savedModels: [
      { id: 'deepseek-flash', acceptsImages: false },
      { id: 'custom-vision', acceptsImages: true },
    ],
  })

  const patchPath = clientOptions?.patches?.[0]
  assert.ok(patchPath)
  const patch = await readFile(patchPath, 'utf8')
  const builtIn = patch.split('      - id: "deepseek-flash"')[1]?.split('      - id: ')[0]
  assert.ok(builtIn)
  assert.match(builtIn, /name: "DeepSeek-V4\.1-Flash"/)
  assert.match(builtIn, /contextWindow: 65536/)
  assert.match(builtIn, /inputModalities: \["text"\]/)
  assert.match(builtIn, /systemPromptUpdate: "in-history"/)
  assert.doesNotMatch(builtIn, /imagePixelBudget:|imageMaxBytes:/)
  assert.match(patch, /- id: "custom-vision"\n        inputModalities: \["text", "image"\]/)
  assert.match(patch, /- id: "deepseek-v4-pro"[\s\S]*?name: "DeepSeek-V4-Pro"/)
  await runtime.dispose()
})

test('previews the selected route and fresh-chat default effort, then removes temporary session data', async () => {
  let startedOptions: RuntimeOptions | undefined
  let stagedEffort: string | null | undefined
  let stagedCapture: { sessionId: string; captureId: string } | undefined
  let promptData: { sessionId: string; blocks: Array<{ type: 'text'; text: string }> } | undefined
  let disposed = false
  let sessionRoot: string | undefined
  const controller = new RequestPreviewController({
    getRuntimeOptions: async () => ({ ...runtimeOptions(), provider: 'selected-route', model: 'selected-model', dshHome: '/tmp/dsh-home' }),
    resolveReasoningEffort: async () => 'configured-default',
    createRuntime: (onControlEvent) => ({
      start: async (options) => { startedOptions = options; sessionRoot = options.sessionStorageRoot },
      setReasoningEffort: async (sessionId, effort) => { stagedEffort = effort; assert.ok(sessionId) },
      armRequestPreview: async (sessionId, captureId) => { stagedCapture = { sessionId, captureId } },
      prompt: async (sessionId, blocks) => {
        promptData = { sessionId, blocks }
        assert.ok(sessionRoot)
        await access(sessionRoot)
        onControlEvent({
          eventId: 'capture-event',
          sessionId,
          method: 'request.previewCaptured',
          params: {
            captureId: stagedCapture?.captureId,
            request: {
              provider: 'selected-route',
              model: 'selected-model',
              reasoningEffort: stagedEffort,
              messages: [{ role: 'user', content: [{ type: 'text', text: 'preview this request' }] }],
            },
            promptBreakdown: {
              systemSections: [{ name: 'harness:identity', text: 'Harness identity.' }],
              contextSections: [{ name: 'skills:catalog', text: 'Available skills.' }],
            },
          },
        })
        return 'preview-turn'
      },
      dispose: async () => { disposed = true },
    } satisfies RequestPreviewRuntime),
  })

  const preview = await controller.run('  preview this request  ')
  assert.equal(startedOptions?.provider, 'selected-route')
  assert.equal(startedOptions?.model, 'selected-model')
  assert.equal(startedOptions?.dshHome, '/tmp/dsh-home')
  assert.ok(startedOptions?.sessionStorageRoot)
  assert.equal(stagedEffort, 'configured-default')
  assert.deepEqual(promptData?.blocks, [{ type: 'text', text: 'preview this request' }])
  assert.equal(preview.request.provider, 'selected-route')
  assert.equal(preview.request.model, 'selected-model')
  assert.equal(preview.request.reasoningEffort, 'configured-default')
  assert.deepEqual(preview.promptBreakdown?.systemSections, [{ name: 'harness:identity', text: 'Harness identity.' }])
  assert.equal(disposed, true)
  await assert.rejects(access(sessionRoot!), { code: 'ENOENT' })
})

test('request preview reports startup failures and removes its temporary sessions root', async () => {
  let sessionRoot: string | undefined
  let disposed = false
  const controller = new RequestPreviewController({
    getRuntimeOptions: async () => runtimeOptions(),
    resolveReasoningEffort: async () => undefined,
    createRuntime: () => ({
      start: async (options) => { sessionRoot = options.sessionStorageRoot; throw new Error('preview startup failed') },
      setReasoningEffort: async () => undefined,
      armRequestPreview: async () => undefined,
      prompt: async () => 'unused',
      dispose: async () => { disposed = true },
    }),
  })

  await assert.rejects(controller.run('hello'), /preview startup failed/)
  assert.equal(disposed, true)
  await assert.rejects(access(sessionRoot!), { code: 'ENOENT' })
})

test('request preview reports capture failures and removes its temporary sessions root', async () => {
  let sessionRoot: string | undefined
  let disposed = false
  const controller = new RequestPreviewController({
    getRuntimeOptions: async () => runtimeOptions(),
    resolveReasoningEffort: async () => undefined,
    createRuntime: () => ({
      start: async (options) => { sessionRoot = options.sessionStorageRoot },
      setReasoningEffort: async () => undefined,
      armRequestPreview: async () => undefined,
      prompt: async () => { throw new Error('DSH request capture failed') },
      dispose: async () => { disposed = true },
    }),
  })

  await assert.rejects(controller.run('hello'), /DSH request capture failed/)
  assert.equal(disposed, true)
  await assert.rejects(access(sessionRoot!), { code: 'ENOENT' })
})

test('cancelling a request preview disposes the runtime and removes temporary sessions', async () => {
  let sessionRoot: string | undefined
  let resolvePromptStarted!: () => void
  const promptStarted = new Promise<void>((resolve) => { resolvePromptStarted = resolve })
  let disposed = false
  const controller = new RequestPreviewController({
    getRuntimeOptions: async () => runtimeOptions(),
    resolveReasoningEffort: async () => undefined,
    createRuntime: () => ({
      start: async (options) => { sessionRoot = options.sessionStorageRoot },
      setReasoningEffort: async () => undefined,
      armRequestPreview: async () => undefined,
      prompt: async () => { resolvePromptStarted(); return await new Promise<string>(() => undefined) },
      dispose: async () => { disposed = true },
    }),
  })

  const preview = controller.run('hello')
  await promptStarted
  await controller.cancel()
  await assert.rejects(preview, RequestPreviewCancelledError)
  assert.equal(disposed, true)
  await assert.rejects(access(sessionRoot!), { code: 'ENOENT' })
})
