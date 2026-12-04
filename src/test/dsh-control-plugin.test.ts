import assert from 'node:assert/strict'
import { USER_QUESTION_INSTRUCTIONS } from '../shared/user-question.js'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import test from 'node:test'
import helixControlPlugin from '../runtime/dsh-control-plugin.js'
import { LocalControlBridge } from '../runtime/control-bridge.js'
import {
  CONTROL_CAPABILITIES,
  CONTROL_PROTOCOL_VERSION,
  encodeControlEnvelope,
  parseControlLine,
} from '../runtime/control-protocol.js'

type FakeAgent = {
  id: string
  status: 'idle' | 'running'
  session: { header: { parentSession?: string }; append: (...args: unknown[]) => void }
  cancel: (...args: unknown[]) => void
  steer: (message: unknown) => void
  inject: (message: unknown) => void
}

interface PluginHandlers {
  approval: ((request: any, next: () => Promise<string>) => Promise<string>) | undefined
  assistantStream: ((payload: any) => void) | undefined
  agentRequest: ((payload: any, next: () => Promise<Record<string, unknown>>) => Promise<Record<string, unknown>>) | undefined
  systemPromptAssemble: ((assembly: any, context: any, next: () => Promise<any>) => Promise<any>) | undefined
  llmStream: ((options: any, next: () => AsyncIterable<unknown>) => AsyncIterable<unknown>) | undefined
}

interface PluginFixture {
  bridge: LocalControlBridge
  rootAgent: FakeAgent
  childAgent: FakeAgent
  sessionAppends: unknown[][]
  cancelCalls: unknown[][]
  steerCalls: unknown[]
  injectCalls: unknown[]
  policyCalls: unknown[][]
  handlers: PluginHandlers
  dispose: () => Promise<void>
}

async function controlPluginFixture(): Promise<PluginFixture> {
  const sessionAppends: unknown[][] = []
  const cancelCalls: unknown[][] = []
  const steerCalls: unknown[] = []
  const injectCalls: unknown[] = []
  const policyCalls: unknown[][] = []
  const rootAgent: FakeAgent = {
    id: 'root-session',
    status: 'running',
    session: { header: { parentSession: undefined }, append: (...args: unknown[]) => sessionAppends.push(args) },
    cancel: (...args: unknown[]) => cancelCalls.push(args),
    steer: (message: unknown) => steerCalls.push(message),
    inject: (message: unknown) => injectCalls.push(message),
  }
  const childAgent: FakeAgent = {
    id: 'child-session',
    status: 'idle',
    session: { header: { parentSession: 'root-session' }, append: (...args: unknown[]) => sessionAppends.push(args) },
    cancel: (...args: unknown[]) => cancelCalls.push(args),
    steer: (message: unknown) => steerCalls.push(message),
    inject: (message: unknown) => injectCalls.push(message),
  }
  const agents = new Map<string, FakeAgent>([
    [rootAgent.id, rootAgent],
    [childAgent.id, childAgent],
  ])
  const handlers: PluginHandlers = {
    approval: undefined,
    assistantStream: undefined,
    agentRequest: undefined,
    systemPromptAssemble: undefined,
    llmStream: undefined,
  }
  let disposePlugin: (() => void) | undefined
  const approvalService = { setPolicy: (agent: unknown, policy: unknown) => policyCalls.push([agent, policy]) }

  const bridge = new LocalControlBridge()
  await bridge.start()
  const endpoint = bridge.endpoint
  const token = bridge.token
  assert.ok(endpoint)
  assert.ok(token)

  const originalEndpoint = process.env.HELIX_CONTROL_ENDPOINT
  const originalToken = process.env.HELIX_CONTROL_TOKEN
  process.env.HELIX_CONTROL_ENDPOINT = endpoint
  process.env.HELIX_CONTROL_TOKEN = token

  helixControlPlugin({
    get: (name: string) => name === 'agents'
      ? { get: (id: string) => agents.get(id) }
      : name === 'approval' ? approvalService : undefined,
    on: (name: string, handler: (...args: any[]) => void) => {
      if (name === 'approval/request') handlers.approval = handler as PluginHandlers['approval']
      if (name === 'agent/assistant-stream') handlers.assistantStream = handler as PluginHandlers['assistantStream']
      if (name === 'agent/request') handlers.agentRequest = handler as PluginHandlers['agentRequest']
      if (name === 'system-prompt/assemble') handlers.systemPromptAssemble = handler as PluginHandlers['systemPromptAssemble']
      if (name === 'llm/stream') handlers.llmStream = handler as PluginHandlers['llmStream']
    },
    effect: (factory: () => () => void) => { disposePlugin = factory() },
  })
  assert.equal(await bridge.waitForConnection(), true)
  // The bridge acks the handshake before the plugin transport has received
  // the ack, so let the receive land: handlers called before that drop events.
  await new Promise((resolve) => setTimeout(resolve, 50))

  return {
    bridge,
    rootAgent,
    childAgent,
    sessionAppends,
    cancelCalls,
    steerCalls,
    injectCalls,
    policyCalls,
    handlers,
    dispose: async () => {
      disposePlugin?.()
      if (originalEndpoint === undefined) delete process.env.HELIX_CONTROL_ENDPOINT
      else process.env.HELIX_CONTROL_ENDPOINT = originalEndpoint
      if (originalToken === undefined) delete process.env.HELIX_CONTROL_TOKEN
      else process.env.HELIX_CONTROL_TOKEN = originalToken
      await bridge.close()
    },
  }
}

test('routes cancel, steer, and inject to the Agent the session belongs to', async () => {
  const f = await controlPluginFixture()
  try {
    await f.bridge.cancel('root-session')
    assert.equal(f.cancelCalls.length, 1)
    assert.deepEqual(f.cancelCalls[0], [{ kind: 'user' }, { keepInbox: false }])
    await assert.rejects(
      f.bridge.cancel('missing-session'),
      (error: { code?: string }) => error.code === 'SESSION_NOT_FOUND',
    )

    await f.bridge.steer('child-session', 'continue', 'root-session')
    await f.bridge.inject('child-session', 'use the selected file', 'root-session')
    assert.equal(f.steerCalls.length, 1)
    assert.equal(f.injectCalls.length, 1)
    await assert.rejects(
      f.bridge.steer('child-session', 'blocked', 'unrelated-session'),
      /not owned/,
    )
  } finally {
    await f.dispose()
  }
})

test('applies approval policy and sandbox mode to the owning Agent', async () => {
  const f = await controlPluginFixture()
  try {
    await f.bridge.setApprovalPolicy('root-session', 'never')
    await f.bridge.setSandboxMode('child-session', 'workspace-write', 'root-session')
    assert.deepEqual(f.policyCalls, [[f.rootAgent, 'never']])
    assert.deepEqual(f.sessionAppends, [['sandbox/mode', { mode: 'workspace-write' }]])
  } finally {
    await f.dispose()
  }
})

test('stages reasoning effort per session and overrides the outgoing request', async () => {
  const f = await controlPluginFixture()
  try {
    assert.ok(f.handlers.agentRequest)
    assert.equal(f.bridge.capabilities.includes('session.setReasoningEffort'), true)
    const baseRequestConfig = { provider: 'test-provider', model: 'test-model', reasoningEffort: 'low' }
    await f.bridge.setReasoningEffort('root-session', 'high')
    await f.bridge.setReasoningEffort('future-session', 'medium')
    assert.deepEqual(await f.handlers.agentRequest!({ agent: f.rootAgent }, async () => baseRequestConfig), {
      provider: 'test-provider',
      model: 'test-model',
      reasoningEffort: 'high',
    })
    assert.deepEqual(await f.handlers.agentRequest!({ agent: f.childAgent }, async () => baseRequestConfig), baseRequestConfig)
    const futureRequestConfig = await f.handlers.agentRequest!({ agent: { id: 'future-session' } }, async () => baseRequestConfig)
    assert.equal(futureRequestConfig.reasoningEffort, 'medium')
    await f.bridge.setReasoningEffort('root-session', null)
    const defaultRequestConfig = await f.handlers.agentRequest!({ agent: f.rootAgent }, async () => baseRequestConfig)
    assert.equal('reasoningEffort' in defaultRequestConfig, false)
    await assert.rejects(
      f.bridge.setReasoningEffort('root-session', ''),
      (error: { code?: string }) => error.code === 'INVALID_ARGUMENT',
    )
  } finally {
    await f.dispose()
  }
})

test('captures the first matching preview request with its rendered sections', async () => {
  const f = await controlPluginFixture()
  try {
    assert.ok(f.handlers.llmStream)
    assert.ok(f.handlers.systemPromptAssemble)
    await f.bridge.armRequestPreview('root-session', 'preview-capture-1')
    const previewAssembly = {
      sections: [
        { name: 'harness:identity', order: 0, text: 'Harness at {{workspace}}' },
        { name: 'skills:catalog', order: 1, text: 'Available skill: {{skill}}' },
      ],
      contexts: [{ name: 'workspace:state', order: 0, text: 'Workspace is {{workspace}}' }],
      tools: [],
      variables: { workspace: '/workspace/project', skill: 'release-check' },
    }
    await f.handlers.systemPromptAssemble!(previewAssembly, { agent: { id: 'unrelated-session' } }, async () => previewAssembly)
    await f.handlers.systemPromptAssemble!(previewAssembly, { agent: f.rootAgent, scope: f.rootAgent }, async () => previewAssembly)
    let adapterCalls = 0
    const nextStream = (): AsyncIterable<unknown> => (async function* () {
      adapterCalls += 1
      yield { type: 'finish', reason: { kind: 'stop' } }
    })()
    const drainStream = async (stream: AsyncIterable<unknown>): Promise<unknown[]> => {
      const chunks: unknown[] = []
      for await (const chunk of stream) chunks.push(chunk)
      return chunks
    }
    await drainStream(f.handlers.llmStream!({ sessionId: 'unrelated-session', provider: 'wrong', model: 'wrong', messages: [] }, nextStream) ?? nextStream())
    await drainStream(f.handlers.llmStream!({ sessionId: 'root-session', purpose: 'session-title', provider: 'test', model: 'title', messages: [] }, nextStream) ?? nextStream())
    assert.equal(adapterCalls, 2)

    const previewEvent = new Promise<{ sessionId: string; params: Record<string, unknown> }>((resolve) => {
      let disposable: { dispose(): void } | undefined
      disposable = f.bridge.onEvent((event) => {
        if (event.method !== 'request.previewCaptured' || event.params.captureId !== 'preview-capture-1') return
        disposable?.dispose()
        resolve(event)
      })
    })
    const capturedOptions = {
      sessionId: 'root-session',
      purpose: undefined,
      provider: 'test-provider',
      model: 'test-model',
      reasoningEffort: 'high',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'inspect this' }] }],
      system: 'system prompt',
      tools: [{ name: 'read_file', description: 'Read a file', parameters: { type: 'object' } }],
      temperature: 0.2,
      maxTokens: 2048,
      stop: ['stop-here'],
      signal: new AbortController().signal,
    }
    const capturedChunks = await drainStream(f.handlers.llmStream!(capturedOptions, nextStream) ?? nextStream())
    const event = await previewEvent
    assert.deepEqual(event.sessionId, 'root-session')
    assert.deepEqual(event.params.request, {
      provider: 'test-provider',
      model: 'test-model',
      reasoningEffort: 'high',
      messages: capturedOptions.messages,
      system: 'system prompt',
      tools: capturedOptions.tools,
      temperature: 0.2,
      maxTokens: 2048,
      stop: ['stop-here'],
    })
    assert.deepEqual(event.params.promptBreakdown, {
      systemSections: [
        { name: 'harness:identity', text: 'Harness at /workspace/project' },
        { name: 'skills:catalog', text: 'Available skill: release-check' },
        { name: 'helix:user-questions', text: USER_QUESTION_INSTRUCTIONS },
      ],
      contextSections: [{ name: 'workspace:state', text: 'Workspace is /workspace/project' }],
    })
    assert.deepEqual(capturedChunks, [{ type: 'finish', reason: { kind: 'stop' } }])
    assert.equal(adapterCalls, 2, 'the matching preview request must short-circuit before the adapter')
    await drainStream(f.handlers.llmStream!(capturedOptions, nextStream) ?? nextStream())
    assert.equal(adapterCalls, 3, 'only the first matching generation request is captured')
  } finally {
    await f.dispose()
  }
})

test('forwards assistant stream frames to the Host as session events', async () => {
  const f = await controlPluginFixture()
  try {
    assert.ok(f.handlers.assistantStream)
    const nextStreamEvent = (): Promise<unknown> => new Promise((resolve) => {
      let disposable: { dispose(): void } | undefined
      disposable = f.bridge.onEvent((event) => {
        if (event.method !== 'assistant.stream') return
        disposable?.dispose()
        resolve(event)
      })
    })
    const startFrame = {
      type: 'start',
      attemptId: 'root-session:1',
      revision: 1,
      turn: 1,
      step: 2,
    }
    const startEventPromise = nextStreamEvent()
    f.handlers.assistantStream!({
      agent: f.rootAgent,
      frame: startFrame,
    })
    const startEvent = await startEventPromise as {
      eventId: string
      sessionId: string
      method: string
      params: Record<string, unknown>
    }
    assert.equal(typeof startEvent.eventId, 'string')
    assert.equal(startEvent.sessionId, 'root-session')
    assert.equal(startEvent.method, 'assistant.stream')
    assert.deepEqual(startEvent.params, { frame: startFrame })

    const chunkFrame = {
      type: 'chunk',
      attemptId: 'root-session:1',
      revision: 2,
      index: 0,
      time: 123,
      chunk: { type: 'reasoning-delta', index: 0, text: 'thinking now' },
    }
    const chunkEventPromise = nextStreamEvent()
    f.handlers.assistantStream!({
      agent: f.rootAgent,
      frame: chunkFrame,
    })
    const chunkEvent = await chunkEventPromise as {
      eventId: string
      sessionId: string
      method: string
      params: Record<string, unknown>
    }
    assert.equal(typeof chunkEvent.eventId, 'string')
    assert.equal(chunkEvent.sessionId, 'root-session')
    assert.equal(chunkEvent.method, 'assistant.stream')
    assert.deepEqual(chunkEvent.params, { frame: chunkFrame })
  } finally {
    await f.dispose()
  }
})

test('answers approval requests and rejects a duplicate resolution', async () => {
  const f = await controlPluginFixture()
  try {
    assert.ok(f.handlers.approval)
    let approvalRequestResolve: ((requestId: string) => void) | undefined
    const approvalEvent = new Promise<string>((resolve) => { approvalRequestResolve = resolve })
    const eventDisposable = f.bridge.onEvent((event) => {
      if (event.method === 'approval.request') approvalRequestResolve?.(String(event.params.approvalId))
    })
    const approvalPromise = f.handlers.approval!({
      agent: f.rootAgent,
      toolName: 'fs.write',
      callId: 'call-1',
      reason: 'write a file',
      signal: new AbortController().signal,
    }, async () => 'unavailable')
    const approvalId = await approvalEvent
    await f.bridge.resolveApproval('root-session', approvalId, 'allowed-once')
    eventDisposable.dispose()
    assert.equal(await approvalPromise, 'allowed-once')
    await assert.rejects(
      f.bridge.resolveApproval('root-session', approvalId, 'allowed-once'),
      (error: { code?: string }) => error.code === 'APPROVAL_NOT_PENDING',
    )
  } finally {
    await f.dispose()
  }
})

test('does not fail when DSH has already disposed the bridge context', () => {
  const originalEndpoint = process.env.HELIX_CONTROL_ENDPOINT
  const originalToken = process.env.HELIX_CONTROL_TOKEN
  process.env.HELIX_CONTROL_ENDPOINT = '/tmp/helix-control-inactive-test.sock'
  process.env.HELIX_CONTROL_TOKEN = 'test-token'

  try {
    assert.doesNotThrow(() => helixControlPlugin({
      on: () => {
        throw new Error('cannot create effect on inactive context')
      },
    }))
  } finally {
    if (originalEndpoint === undefined) delete process.env.HELIX_CONTROL_ENDPOINT
    else process.env.HELIX_CONTROL_ENDPOINT = originalEndpoint
    if (originalToken === undefined) delete process.env.HELIX_CONTROL_TOKEN
    else process.env.HELIX_CONTROL_TOKEN = originalToken
  }
})

test('retries the plugin connection after a transient startup race', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'helix-plugin-test-'))
  const endpoint = join(directory, 'control.sock')
  const token = 'retry-token'
  const originalEndpoint = process.env.HELIX_CONTROL_ENDPOINT
  const originalToken = process.env.HELIX_CONTROL_TOKEN
  let disposePlugin: (() => void) | undefined
  let helloResolve: (() => void) | undefined
  const hello = new Promise<void>((resolve) => { helloResolve = resolve })
  const server = createServer((socket) => {
    socket.setEncoding('utf8')
    socket.on('data', (chunk: string) => {
      const envelope = parseControlLine(chunk.trim())
      if (envelope?.type !== 'hello') return
      helloResolve?.()
      socket.write(encodeControlEnvelope({
        version: CONTROL_PROTOCOL_VERSION,
        type: 'helloAck',
        capabilities: CONTROL_CAPABILITIES,
      }))
    })
  })

  process.env.HELIX_CONTROL_ENDPOINT = endpoint
  process.env.HELIX_CONTROL_TOKEN = token
  try {
    helixControlPlugin({
      on: () => undefined,
      effect: (factory: () => () => void) => { disposePlugin = factory() },
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(endpoint, resolve)
    })
    await Promise.race([
      hello,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('plugin did not reconnect')), 1_500)),
    ])
  } finally {
    disposePlugin?.()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(directory, { recursive: true, force: true })
    if (originalEndpoint === undefined) delete process.env.HELIX_CONTROL_ENDPOINT
    else process.env.HELIX_CONTROL_ENDPOINT = originalEndpoint
    if (originalToken === undefined) delete process.env.HELIX_CONTROL_TOKEN
    else process.env.HELIX_CONTROL_TOKEN = originalToken
  }
})

test('lists and runs composer commands through the Host command registry', async () => {
  const agent = { id: 'root-session', status: 'idle', session: { header: {}, append: () => undefined } }
  const agents = new Map<string, unknown>([['root-session', agent]])
  const calls: unknown[][] = []
  const registry = {
    list: (target: unknown) => {
      calls.push(['list', target])
      return [
        { name: 'compact', description: 'Compact older conversation history', definitionId: '@deepseek-ai/dsh-command-compact' },
        { name: 'plan', description: 'Enter or leave plan mode', input: { hint: '[off|message]' }, definitionId: '@deepseek-ai/dsh-plan-mode' },
        { name: 'review-diff', description: 'Review the current diff', definitionId: 'helix-workspace-commands' },
        { name: 'Needs Slash', description: 'not listable, the name is invalid' },
        { name: 'feedback', description: 42 },
      ]
    },
    execute: async (target: unknown, line: string, attachments: unknown[], signal: unknown) => {
      calls.push(['execute', target, line, attachments, signal instanceof AbortSignal])
      if (line === '/missing') return undefined
      return { commandId: 'cmd-1', result: { kind: 'success', text: 'Compacted 3 history items (~9,600 tokens).' } }
    },
  }

  const bridge = new LocalControlBridge()
  await bridge.start()
  const endpoint = bridge.endpoint
  const token = bridge.token
  assert.ok(endpoint)
  assert.ok(token)
  let commandsChangeHandler: (() => void) | undefined
  let agentCreatedHandler: ((payload: { agent: unknown }) => void) | undefined
  const originalEndpoint = process.env.HELIX_CONTROL_ENDPOINT
  const originalToken = process.env.HELIX_CONTROL_TOKEN
  process.env.HELIX_CONTROL_ENDPOINT = endpoint
  process.env.HELIX_CONTROL_TOKEN = token

  try {
    helixControlPlugin({
      get: (name: string) => name === 'agents'
        ? { get: (id: string) => agents.get(id) }
        : name === 'commands' ? registry : undefined,
      on: (name: string, handler: (...args: unknown[]) => void) => {
        if (name === 'commands/change') commandsChangeHandler = handler as () => void
        if (name === 'agent/created') agentCreatedHandler = handler as (payload: { agent: unknown }) => void
      },
      effect: (factory: () => () => void) => { factory() },
    })
    assert.equal(await bridge.waitForConnection(), true)

    assert.deepEqual(await bridge.commandCatalog('root-session'), {
      available: true,
      commands: [
        { name: 'compact', description: 'Compact older conversation history', source: 'harness' },
        { name: 'plan', description: 'Enter or leave plan mode', hint: '[off|message]', source: 'harness' },
        { name: 'review-diff', description: 'Review the current diff', source: 'workspace' },
      ],
    }, 'a command with an invalid name or a non-text description is not listed')
    assert.deepEqual(calls[0], ['list', agent])

    assert.deepEqual(await bridge.runCommand('root-session', 'compact', ''), {
      kind: 'success', text: 'Compacted 3 history items (~9,600 tokens).', commandId: 'cmd-1',
    })
    assert.deepEqual(calls.at(-1), ['execute', agent, '/compact', [], true], 'the Host registry owns the parse, the logging, and the abort signal')
    await bridge.runCommand('root-session', 'plan', 'off')
    assert.equal(calls.at(-1)?.[2], '/plan off')

    await assert.rejects(bridge.runCommand('root-session', 'missing', ''), (error: { code?: string }) => error.code === 'INVALID_ARGUMENT')
    await assert.rejects(bridge.runCommand('root-session', 'Bad Name', ''), (error: { code?: string }) => error.code === 'INVALID_ARGUMENT')

    assert.deepEqual(await bridge.commandCatalog('missing-session'), {
      available: true,
      commands: [
        { name: 'compact', description: 'Compact older conversation history', source: 'harness' },
        { name: 'plan', description: 'Enter or leave plan mode', hint: '[off|message]', source: 'harness' },
        { name: 'review-diff', description: 'Review the current diff', source: 'workspace' },
      ],
    }, 'a chat with no Agent yet lists the global scope, so the popup has rows to show')
    assert.deepEqual(calls.at(-1), ['list', undefined], 'the registry answers a scope-less listing')

    await assert.rejects(
      bridge.runCommand('missing-session', 'compact', ''),
      (error: { code?: string; message?: string }) => error.code === 'SESSION_NOT_FOUND' && /Send a message first\./.test(String(error.message)),
      'a command needs the session log its Agent owns',
    )

    const changes: string[] = []
    const listed = new Promise<void>((resolve) => {
      const watch = bridge.onEvent((event) => {
        if (event.method !== 'commands.changed') return
        changes.push(event.sessionId)
        if (changes.length === 2) { watch.dispose(); resolve() }
      })
    })
    commandsChangeHandler?.()
    agentCreatedHandler?.({ agent })
    await listed
    assert.deepEqual(changes, ['', 'root-session'], 'a registry change and an arriving Agent both re-list the composer popup')
  } finally {
    await bridge.close()
    if (originalEndpoint === undefined) delete process.env.HELIX_CONTROL_ENDPOINT
    else process.env.HELIX_CONTROL_ENDPOINT = originalEndpoint
    if (originalToken === undefined) delete process.env.HELIX_CONTROL_TOKEN
    else process.env.HELIX_CONTROL_TOKEN = originalToken
  }
})

test('stages the model card instructions on the session that selected it', async () => {
  const agents = new Map<string, { id: string }>([
    ['root-session', { id: 'root-session' }],
    ['child-session', { id: 'child-session' }],
  ])
  let assembleHandler: ((assembly: any, context: any, next: () => Promise<any>) => Promise<any>) | undefined
  const disposedHandlers: Array<(payload: { agent: { id: string } }) => void> = []

  const bridge = new LocalControlBridge()
  await bridge.start()
  const originalEndpoint = process.env.HELIX_CONTROL_ENDPOINT
  const originalToken = process.env.HELIX_CONTROL_TOKEN
  process.env.HELIX_CONTROL_ENDPOINT = bridge.endpoint
  process.env.HELIX_CONTROL_TOKEN = bridge.token

  const freshAssembly = () => ({
    sections: [
      { name: 'harness:identity', text: 'You are a coding assistant.' },
      { name: 'deployment:persona-prefix', text: 'Helix is a coding assistant in VS Code.' },
      { name: 'tool:bash', text: 'Check the exit code marker.' },
      { name: 'mcp:playwrite', text: 'Drive the browser through the MCP tools.' },
    ],
    contexts: [],
    tools: [],
    variables: {},
  })
  const assembleFor = async (sessionId: string): Promise<any> => {
    const assembly = freshAssembly()
    return assembleHandler?.(assembly, { agent: { id: sessionId } }, async () => assembly)
  }
  const instructionSection = (assembled: any): any =>
    assembled.sections.find((section: any) => section.name === 'helix:model-instructions')

  try {
    helixControlPlugin({
      get: (name: string) => name === 'agents' ? { get: (id: string) => agents.get(id) } : undefined,
      on: (name: string, handler: (...args: any[]) => void) => {
        if (name === 'system-prompt/assemble') {
          assembleHandler = handler as unknown as typeof assembleHandler
        }
        if (name === 'agent/disposed') disposedHandlers.push(handler as (payload: { agent: { id: string } }) => void)
      },
      effect: (factory: () => () => void) => { factory() },
    })
    assert.equal(await bridge.waitForConnection(), true)
    assert.equal(bridge.capabilities.includes('modelInstructions.stage'), true)
    assert.ok(assembleHandler)

    await bridge.stageModelInstructions('root-session', 'Prefer grep over reading whole files. Keep {{braces}} literal.')
    const staged = await assembleFor('root-session')
    const section = instructionSection(staged)
    assert.ok(section, 'the selected model card reaches its own session prompt')
    assert.match(section.text, /Prefer grep over reading whole files/)
    assert.ok(section.text.indexOf('Prefer grep') > section.text.indexOf('The user provided these instructions'), 'the framing sentence precedes the card text')
    assert.match(section.text, /\{\{braces\}\}/)
    assert.equal(section.interpolate, false, 'card text stays literal, not prompt-variable syntax')
    const names = staged.sections.map((entry: any) => entry.name)
    assert.ok(names.indexOf('helix:model-instructions') > names.indexOf('deployment:persona-prefix'), 'the card stays below the harness identity and persona')
    assert.ok(names.indexOf('helix:model-instructions') < names.indexOf('tool:bash'), 'the card lands above the per-tool guidance')
    assert.equal(names[names.length - 1], 'helix:user-questions', 'the ask-the-user rule keeps the tail')

    const untouched = await assembleFor('child-session')
    assert.equal(instructionSection(untouched), undefined, 'another session never sees this model card')

    await bridge.stageModelInstructions('root-session', null)
    assert.equal(instructionSection(await assembleFor('root-session')), undefined, 'an empty card stops the section')

    await bridge.stageModelInstructions('root-session', 'Use the short answer style.')
    for (const handler of disposedHandlers) handler({ agent: { id: 'root-session' } })
    assert.equal(instructionSection(await assembleFor('root-session')), undefined, 'a torn-down Agent drops its staged card')

    await assert.rejects(
      bridge.stageModelInstructions('root-session', 'x'.repeat(20_001)),
      (error: { code?: string }) => error.code === 'INVALID_ARGUMENT',
      'an oversized card is refused, not silently truncated',
    )
  } finally {
    await bridge.close()
    if (originalEndpoint === undefined) delete process.env.HELIX_CONTROL_ENDPOINT
    else process.env.HELIX_CONTROL_ENDPOINT = originalEndpoint
    if (originalToken === undefined) delete process.env.HELIX_CONTROL_TOKEN
    else process.env.HELIX_CONTROL_TOKEN = originalToken
  }
})
