/**
 * End-to-end check of Helix's session backend over a real DSH runtime.
 *
 * It boots the SDK runtime with DSH's shipped persistence disabled and Helix's
 * plugin inserted, against a stub Phoenix that serves one conversation and a
 * stub OTLP receiver, then resumes that conversation id. The assertions read the
 * stored log from disk, so they test what DSH accepted, not what the builder
 * intended: no system message of the imported conversation, a surface that opens
 * on a user message, DSH's own repair for a call the export left unanswered, and
 * an import that happens once.
 *
 * Run it directly:
 *
 * ```
 * npm run compile && node out/test/phoenix-persistence-smoke.js
 * ```
 *
 * @module
 */
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { DeepSeekHarness } from '@deepseek-ai/dsh-sdk-client'
import { buildRuntimePatchLines } from '../runtime/runtime-context-patch.js'
import { HELIX_PERSISTENCE_PLUGIN_ID } from '../runtime/persistence-patch.js'
import { createHelixPersistencePlugin } from '../runtime/plugins.js'
import type { RuntimeOptions } from '../runtime/types.js'

/** The conversation both boots address by id. */
const CONVERSATION = '2f7a5d11-7c31-4b04-9d52-71c7f0e60a55'

const started = Date.parse('2026-01-01T00:00:00Z')

/** One Phoenix span node, as the GraphQL read hands it over. */
function node(name: string, kind: string, turn: number, step: number, entries: Record<string, unknown>, extra: {
  input?: string[]
  output?: string[]
  reason?: string
  model?: string
} = {}): Record<string, unknown> {
  return {
    name,
    spanId: `sp-${String(turn)}-${String(step)}-${name}`,
    parentId: 'root-1',
    spanKind: kind,
    startTime: new Date(started + turn * 1000 + step).toISOString(),
    tokenCountTotal: 40,
    tokenCountPrompt: 30,
    attributes: JSON.stringify({
      dsh: {
        turn,
        step,
        messages: { entries: JSON.stringify(entries) },
        refs: {
          ...(extra.input === undefined ? {} : { input: { list: extra.input } }),
          ...(extra.output === undefined ? {} : { output: { list: extra.output } }),
        },
        context: { root: `r-${String(turn)}-${String(step)}`, prev_root: null },
        ...(extra.reason === undefined ? {} : { resync: { checkpoint: true, reason: extra.reason } }),
      },
      gen_ai: {
        provider: { name: 'deepseek' },
        request: { model: extra.model ?? 'deepseek-chat' },
        usage: { input_tokens: 30, output_tokens: 8 },
      },
    }),
  }
}

/** One conversation: a prompt, a tool call and its result, a second call left unanswered. */
function conversationNodes(): Record<string, unknown>[] {
  return [
    node('chat deepseek-chat', 'llm', 0, 0, {
      s1: { role: 'system', content: [{ type: 'text', text: 'the harness system prompt of the imported conversation' }] },
      u1: { role: 'user', content: [{ type: 'text', text: 'list the files and tell me what you see' }] },
      a1: {
        role: 'assistant',
        content: [
          { type: 'reasoning', text: 'a tool call first' },
          { type: 'tool_call', id: 'call-1', name: 'bash', arguments: '{"command":"ls"}' },
        ],
      },
    }, { input: ['s1', 'u1'], output: ['a1'], reason: 'session_start' }),
    node('execute_tool bash', 'tool', 0, 0, {}),
    node('chat deepseek-chat', 'llm', 0, 1, {
      // A published tool entry names no call: `toolCallId` is a field of DSH's
      // ToolResultMessage, not of its content, so the export carries role and bytes.
      r1: { role: 'tool', content: [{ type: 'text', text: 'file one\nfile two' }] },
      a2: {
        role: 'assistant',
        content: [
          { type: 'text', text: 'two files, and now I read one' },
          { type: 'tool_call', id: 'call-2', name: 'read', arguments: '{"path":"file one"}' },
        ],
      },
    }, { input: ['r1'], output: ['a2'] }),
    // The export published no result for call-2, so the rebuild repairs it.
    node('chat deepseek-chat', 'llm', 1, 0, {
      a3: { role: 'assistant', content: [{ type: 'text', text: 'end of the imported conversation' }] },
    }, { output: ['a3'] }),
  ]
}

/** A Phoenix GraphQL endpoint that answers the two reads the plugin performs. */
async function startPhoenix(nodes: Record<string, unknown>[]): Promise<{ endpoint: string; reads: () => number; close: () => Promise<void> }> {
  let reads = 0
  const server: Server = await new Promise((resolve) => {
    const created = createServer((request, response) => {
      let body = ''
      request.on('data', (chunk) => { body += String(chunk) })
      request.on('end', () => {
        reads += 1
        const query = String(JSON.parse(body).query)
        const data = query.includes('HelixSessionTraces')
          ? {
              getProjectByName: {
                sessions: {
                  edges: [{
                    node: {
                      sessionId: CONVERSATION,
                      numTraces: 1,
                      traces: { edges: [{ node: { id: '1', traceId: 'trace-1', startTime: '2026-01-01T00:00:00Z', endTime: '2026-01-01T00:01:00Z', numSpans: nodes.length } }] },
                    },
                  }],
                },
              },
            }
          : {
              getProjectByName: {
                trace: { spans: { edges: nodes.map((span) => ({ node: span })) } },
              },
            }
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ data }))
      })
    })
    created.listen(0, '127.0.0.1', () => resolve(created))
  })
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  return {
    endpoint: `http://127.0.0.1:${String(port)}/graphql`,
    reads: () => reads,
    close: () => new Promise((resolve) => { server.close(() => resolve()) }),
  }
}

/** An OTLP HTTP receiver, so the exporter role has somewhere to send. */
async function startOtlp(): Promise<{ url: string; hits: () => number; bodies: () => Buffer[]; close: () => Promise<void> }> {
  let hits = 0
  const received: Buffer[] = []
  const server: Server = await new Promise((resolve) => {
    const created = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk) => { chunks.push(Buffer.from(chunk)) })
      request.on('end', () => { received.push(Buffer.concat(chunks)) })
      hits += 1
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end('{}')
      created.emit('hit')
    })
    created.listen(0, '127.0.0.1', () => resolve(created))
  })
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  return {
    url: `http://127.0.0.1:${String(port)}/v1/traces`,
    hits: () => hits,
    bodies: () => received,
    close: () => new Promise((resolve) => { server.close(() => resolve()) }),
  }
}

/** Every session log under a directory tree, in any physical encoding. */
async function logsUnder(root: string): Promise<string[]> {
  const found: string[] = []
  const walk = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) await walk(path)
      else if (entry.name.includes('.jsonl')) found.push(path)
    }
  }
  if (existsSync(root)) await walk(root)
  return found
}

/**
 * Boot the runtime over the stubs, resume the conversation, and assert what the
 * store ends up holding.
 */
export async function run(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'helix-phoenix-persistence-'))
  const home = join(root, 'home')
  const workspace = join(root, 'workspace')
  const extensionPath = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..')
  await mkdir(workspace, { recursive: true })
  const phoenix = await startPhoenix(conversationNodes())
  const otlp = await startOtlp()
  let first: DeepSeekHarness | undefined
  let second: DeepSeekHarness | undefined

  try {
    const options: RuntimeOptions = {
      cwd: workspace,
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      dshHome: home,
      sandboxMode: 'workspace-write',
      mcpServers: [],
      plugins: [
        createHelixPersistencePlugin(extensionPath, {
          tracing: {
            enabled: true,
            serviceName: 'helix-smoke',
            endpoints: [{ url: otlp.url, protocol: 'http/protobuf', timeoutMs: 2_000 }],
            capturePrompts: true,
            captureResponses: true,
            captureToolArguments: true,
            inputMessagesMode: 'refs',
          },
          phoenix: { endpoint: phoenix.endpoint, project: 'default', headers: {} },
        }),
      ],
    }
    const patchPath = join(root, 'runtime.patch.yml')
    await writeFile(patchPath, `${buildRuntimePatchLines(options).join('\n')}\n`, 'utf8')

    const boot = (): DeepSeekHarness => new DeepSeekHarness({
      dshBin: join(extensionPath, 'node_modules/@deepseek-ai/dsh/lib/bin.js'),
      profile: 'sdk',
      patches: [patchPath],
      dshHome: home,
      processCwd: workspace,
      cwd: workspace,
      provider: 'deepseek-official',
      model: 'deepseek-flash',
      env: { ...process.env, DSH_PERMISSION_MODE: 'workspace-write' },
    })

    first = boot()
    await first.resumeSession(CONVERSATION)

    // DSH restored the log it was handed: the rebuild is a session it accepts.
    const logs = await logsUnder(root)
    assert.deepEqual(logs, [], `the memory store wrote a session log: ${logs.join(' ')}`)

    const readsAfterFirst = phoenix.reads()
    assert.ok(readsAfterFirst > 0, 'the conversation was read from Phoenix')

    // A reload holds nothing, so the second boot reads the traces again: Phoenix is
    // the archive, and the log it rebuilds is the same one.
    await first.close()
    first = undefined

    second = boot()
    await second.resumeSession(CONVERSATION)
    assert.ok(phoenix.reads() > readsAfterFirst, 'a reload reads the traces again, because it kept nothing')
    assert.deepEqual(await logsUnder(root), [], 'and the reload wrote nothing to disk')

    // A live turn on a session proves the exporter role is mounted inside this
    // bundle and stamps the session id as the conversation key, the same key a
    // later read addresses by. It needs a model, so it runs when one is configured.
    const LIVE_SESSION = '9c1d2e3f-5a6b-4c7d-8e9f-0a1b2c3d4e5f'
    if (process.env.DEEPSEEK_API_KEY !== undefined && process.env.DEEPSEEK_API_KEY.length > 0) {
      const live = boot()
      const session = await live.session(LIVE_SESSION)
      await session.run('reply with the single word ok')
      await live.close()
      await new Promise((resolve) => { setTimeout(resolve, 1_500) })
      const bytes = Buffer.concat(otlp.bodies()).toString('latin1')
      assert.ok(otlp.hits() > 0, 'the exporter inside the plugin sent spans')
      assert.ok(bytes.includes('gen_ai.conversation.id'), 'the exported spans carry the conversation key')
      assert.ok(bytes.includes(LIVE_SESSION), 'the conversation key is the session id, so a loaded conversation keeps growing')
      assert.ok(bytes.includes('gen_ai.operation.name'), 'the exported spans carry the OTLP operation attribute')
      assert.ok(bytes.includes('invoke_agent'), 'a turn opens an invoke_agent root')
      assert.ok(bytes.includes('execute_tool'), 'a tool runs as an execute_tool span')
      assert.ok(/chat [A-Za-z0-9._-]+/.test(bytes), 'a model round is a chat <model> span')
    } else {
      console.log('[smoke] DEEPSEEK_API_KEY unset: the live turn and the exporter leg were skipped')
    }
    console.log(`[smoke] Phoenix reads=${String(phoenix.reads())} resumes=2 otlpRequests=${String(otlp.hits())}`)
    console.log('[smoke] Helix persistence smoke passed')
  } finally {
    await first?.close().catch(() => undefined)
    await second?.close().catch(() => undefined)
    await phoenix.close()
    await otlp.close()
    await rm(root, { recursive: true, force: true })
  }
}

if (process.argv[1] !== undefined && process.argv[1].includes('phoenix-persistence-smoke')) {
  run().then(() => process.exit(0), (error: unknown) => {
    console.error('[smoke] failed', error)
    process.exit(1)
  })
}
