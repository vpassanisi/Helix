/**
 * Contract tests for the persistence role of Helix's plugin, run against the
 * built bundle.
 *
 * The store is memory, so two things are asserted. The storage rules a caller
 * depends on: contiguous appends, one writer per session, read-after-append
 * freshness, a closed handle answering only with `SessionHandleClosedError`, and
 * revisions that move when the log does. And the deal the plugin makes on top: a
 * conversation id this process has never seen is read from Phoenix once, a Phoenix
 * that is down costs the history and not the session, a reload starts empty, and
 * no session is written to disk at all.
 *
 * Requires the bundle: `npm run build:plugins:phoenix`.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'node:http'
import { readdirSync } from 'node:fs'
import { Context } from '@deepseek-ai/cordis'
import {
  SessionAlreadyOwnedError,
  SessionHandleClosedError,
  SessionPersistenceNotFoundError,
  SessionReadOnlyError,
} from '@deepseek-ai/dsh-session-persistence'
import { SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import * as bundle from '../../../out/plugins/dsh-phoenix-persistence/index.mjs'

const { PhoenixBackedPersistence, readConversationImport, PluginConfigSchema } = bundle

/** Start one conversation on Phoenix: a prompt, a call, its result, a closing answer. */
function nodes(conversation) {
  const started = Date.parse('2026-01-01T00:00:00Z')
  const span = (turn, step, entries, extra = {}) => ({
    name: `span-${String(turn)}-${String(step)}`,
    spanId: `sp-${String(turn)}-${String(step)}`,
    parentId: 'root',
    spanKind: 'llm',
    startTime: new Date(started + turn * 1000 + step).toISOString(),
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
        request: { model: 'deepseek-chat' },
        usage: { input_tokens: 20, output_tokens: 5 },
      },
    }),
  })
  const call = (id, name, args) => ({ type: 'tool_call', id, name, arguments: args })
  return [
    span(0, 0, {
      s: { role: 'system', content: [{ type: 'text', text: 'the old system prompt' }] },
      u: { role: 'user', content: [{ type: 'text', text: 'list the files' }] },
      a: { role: 'assistant', content: [{ type: 'tool_call', id: 'call-1', name: 'bash', arguments: '{"command":"ls"}' }] },
    }, { input: ['s', 'u'], output: ['a'], reason: 'session_start' }),
    span(0, 1, {
      // A published tool entry carries role and content only: a `toolCallId` is a
      // field of DSH's ToolResultMessage, not of its content, so the export of a real
      // session names no call here and the import pairs inside the step.
      r: { role: 'tool', content: [{ type: 'text', text: 'a file' }] },
      b: { role: 'assistant', content: [call('call-2', 'read', '{"path":"a.ts"}')] },
    }, { input: ['r'], output: ['b'] }),
    // The export published no result for call-2, so the rebuild closes it with DSH's repair.
    span(0, 2, {
      c: { role: 'assistant', content: [{ type: 'text', text: 'one file, listed' }] },
    }, { output: ['c'] }),
  ]
}

/** A Phoenix GraphQL endpoint serving one conversation, counting its reads. */
async function stubPhoenix(conversation) {
  let reads = 0
  const server = await new Promise((resolve) => {
    const created = createServer((request, response) => {
      let body = ''
      request.on('data', (chunk) => { body += String(chunk) })
      request.on('end', () => {
        const query = String(JSON.parse(body).query)
        // One import is one conversation lookup; the span pages of that lookup are not counted.
        if (query.includes('HelixSessionTraces')) reads += 1
        const data = query.includes('HelixSessionTraces')
          ? {
              getProjectByName: {
                sessions: {
                  edges: [{
                    node: {
                      sessionId: conversation,
                      numTraces: 1,
                      traces: { edges: [{ node: { id: '1', traceId: 'trace-1', startTime: '2026-01-01T00:00:00Z', endTime: '2026-01-01T00:00:10Z', numSpans: 2 } }] },
                    },
                  }],
                },
              },
            }
          : { getProjectByName: { trace: { spans: { edges: nodes(conversation).map((node) => ({ node })) } } } }
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ data }))
      })
    })
    created.listen(0, '127.0.0.1', () => resolve(created))
  })
  const port = server.address().port
  return {
    settings: { endpoint: `http://127.0.0.1:${String(port)}/graphql`, project: 'default', headers: {}, timeoutMs: 5_000, spansFirst: 50, maxSpans: 1_000, importEnabled: true },
    reads: () => reads,
    close: () => new Promise((resolve) => { server.close(() => resolve()) }),
  }
}

/** One legal turn, appended so a plain session exists in the store. */
function oneTurn() {
  const time = Date.parse('2026-01-02T00:00:00Z')
  return [
    { type: 'turn/start', seq: 0, time, data: { turn: 1 } },
    { type: 'turn/end', seq: 1, time, data: { turn: 1, reason: { kind: 'completed' } } },
  ]
}

/** The same turn, continuing the log at seq 2. */
function secondTurn() {
  const time = Date.parse('2026-01-02T00:01:00Z')
  return [
    { type: 'turn/start', seq: 2, time, data: { turn: 2 } },
    { type: 'turn/end', seq: 3, time, data: { turn: 2, reason: { kind: 'completed' } } },
  ]
}

/** One persistence service: the plugin's role, over the Phoenix settings given. */
function service(phoenixSettings) {
  const ctx = new Context()
  const persistence = new PhoenixBackedPersistence(ctx, { phoenix: phoenixSettings, cwd: '/repo' })
  const header = (id, extra = {}) => ({
    version: SESSION_FORMAT_VERSION,
    id,
    createdAt: Date.parse('2026-01-01T00:00:00Z'),
    cwd: '/repo',
    isSeeded: false,
    ...extra,
  })
  return { ctx, header, persistence }
}

const CONVERSATION = '6b1f2c33-9a4d-4e11-8f22-1d0c5b7a4e90'
const OFFLINE = { endpoint: 'http://127.0.0.1:1/graphql', project: 'default', headers: {}, timeoutMs: 500, spansFirst: 50, maxSpans: 1_000, importEnabled: true }

test('a conversation this process has never seen is read from Phoenix and stored under its id', async () => {
  const phoenix = await stubPhoenix(CONVERSATION)
  const scope = service(phoenix.settings)
  try {
    const handle = await scope.persistence.create(scope.header(CONVERSATION))
    await handle.close()

    assert.equal(phoenix.reads(), 1, 'the conversation was read once')
    const snapshot = await scope.persistence.stat(CONVERSATION)
    assert.ok(snapshot !== undefined, 'the store now knows the conversation')
    const record = scope.persistence.imports().get(CONVERSATION)
    assert.ok(record !== undefined && record.events > 0, 'the import is recorded for a report')

    const stored = await scope.persistence.open(CONVERSATION, 'read')
    try {
      const rows = (await stored.read(0)).events
      assert.deepEqual(rows.map((row, index) => row.seq), rows.map((_row, index) => index), 'the log is contiguous from seq 0')
      assert.equal(rows.filter((row) => row.type === 'system/message').length, 0, 'the old system prompt is not stored')
      assert.ok(!JSON.stringify(rows).includes('the old system prompt'), 'its text is nowhere in the log')
      const firstSurface = rows.find((row) => row.surfaceOp !== undefined)
      assert.equal(firstSurface?.type, 'user/message', 'the surface opens on the user message')
      // A user row carries the message directly; assistant and tool rows wrap it.
      assert.ok(rows.some((row) => row.type === 'user/message'
        && row.data.content.some((block) => block.type === 'text' && block.text === 'list the files')))
      assert.ok(rows.filter((row) => row.type === 'assistant/message').length >= 2, 'the assistant turns are stored')
      const results = rows.filter((row) => row.type === 'tool/result' && row.data.error === undefined)
      assert.equal(results.length, 1, 'the published result is stored')
      const repaired = rows.filter((row) => row.type === 'tool/result' && row.data.error?.code === 'TOOL_NOT_STARTED')
      assert.equal(repaired.length, 1, 'the unanswered call is closed with DSH own repair')
      assert.equal(repaired[0].data.error.name, 'ToolNotStartedError', 'the repair names the error DSH writes')
      assert.ok(String(repaired[0].data.message.id).startsWith('interrupted-tool-result-'), 'and the message id DSH writes')
    } finally {
      await stored.close()
    }
  } finally {
    await scope.ctx.fiber.dispose()
    await phoenix.close()
  }
})

test('an id the store already has, or one that is not a conversation, is never read', async () => {
  const phoenix = await stubPhoenix(CONVERSATION)
  const scope = service(phoenix.settings)
  try {
    const handle = await scope.persistence.create(scope.header(CONVERSATION))
    await handle.close()
    const reads = phoenix.reads()

    const again = await scope.persistence.open(CONVERSATION, 'write')
    await again.close()
    assert.equal(phoenix.reads(), reads, 'the same conversation is not imported twice in a window')

    for (const id of ['subagent-child', 'not-a-uuid']) {
      const plain = await scope.persistence.create(scope.header(id))
      await plain.close()
    }
    const seeded = await scope.persistence.create(scope.header('7c9a1b22-3d4e-4f50-9a61-2b3c4d5e6f70', { parentSession: CONVERSATION }))
    await seeded.close()
    assert.equal(phoenix.reads(), reads, 'a non-conversation id costs no read')

    assert.equal((await scope.persistence.list()).length, 4, 'the listing reports the sessions this window holds')
    await scope.persistence.flush()
  } finally {
    await scope.ctx.fiber.dispose()
    await phoenix.close()
  }
})

test('a Phoenix that is down costs the history and not the session', async () => {
  const scope = service(OFFLINE)
  try {
    const handle = await scope.persistence.create(scope.header(CONVERSATION))
    await handle.append(oneTurn())
    await handle.close()

    assert.ok(await scope.persistence.stat(CONVERSATION) !== undefined, 'the session was created anyway')
    assert.equal(scope.persistence.imports().get(CONVERSATION), undefined, 'nothing is recorded as imported')
  } finally {
    await scope.ctx.fiber.dispose()
  }
})

test('imports switched off read nothing from Phoenix', async () => {
  const phoenix = await stubPhoenix(CONVERSATION)
  const scope = service({ ...phoenix.settings, importEnabled: false })
  try {
    const handle = await scope.persistence.create(scope.header(CONVERSATION))
    await handle.append(oneTurn())
    await handle.close()
    assert.equal(phoenix.reads(), 0, 'no read was attempted')
    assert.ok(await scope.persistence.stat(CONVERSATION) !== undefined)
  } finally {
    await scope.ctx.fiber.dispose()
    await phoenix.close()
  }
})

test('a window reload holds no log: Phoenix rebuilds it, and without Phoenix the id opens empty', async () => {
  const phoenix = await stubPhoenix(CONVERSATION)
  const plain = '3f7a1b22-8c4d-4e11-9a61-5b7c8d9e0f11'
  const first = service(phoenix.settings)
  const reloaded = service(phoenix.settings)
  const offline = service(OFFLINE)
  try {
    const handle = await first.persistence.create(first.header(plain))
    await handle.append(oneTurn())
    await handle.close()
    assert.ok(await first.persistence.stat(plain) !== undefined, 'the window holds the session it wrote')

    assert.equal(await reloaded.persistence.stat(plain), undefined, 'a new process holds nothing: nothing was written to disk')
    const reopened = await reloaded.persistence.open(plain, 'write')
    try {
      assert.equal((await reopened.read(0)).events.length, 0, 'a reloaded session id opens as the empty session it is')
    } finally {
      await reopened.close()
    }

    const rebuilt = await reloaded.persistence.open(CONVERSATION, 'write')
    try {
      assert.ok((await rebuilt.read(0)).events.length > 0, 'a conversation the picker names is rebuilt from the traces')
    } finally {
      await rebuilt.close()
    }

    const blank = await offline.persistence.open(CONVERSATION, 'write')
    try {
      assert.equal((await blank.read(0)).events.length, 0, 'a conversation Phoenix cannot supply opens as an empty session')
    } finally {
      await blank.close()
    }
  } finally {
    await first.ctx.fiber.dispose()
    await reloaded.ctx.fiber.dispose()
    await offline.ctx.fiber.dispose()
    await phoenix.close()
  }
})

test('the store keeps the storage rules a caller depends on', async () => {
  const scope = service(OFFLINE)
  const id = '3f7a1b22-8c4d-4e11-9a61-5b7c8d9e0f11'
  try {
    const writer = await scope.persistence.create(scope.header(id))

    const owned = await scope.persistence.open(id, 'write').catch((error) => error)
    assert.ok(owned instanceof SessionAlreadyOwnedError, 'one writer per session, while the writer is open')

    const watcher = await scope.persistence.open(id, 'read')
    const before = (await watcher.read(0)).events.length
    await writer.append(oneTurn())
    const after = (await watcher.read(0)).events.length
    assert.ok(after > before, 'a read started after a resolved append sees that prefix')
    const moved = (await scope.persistence.stat(id)).revision
    await writer.append(secondTurn())
    assert.notEqual((await scope.persistence.stat(id)).revision, moved, 'the revision moves when the log does')

    const torn = await writer.append([{ type: 'turn/start', seq: 9, time: Date.now(), data: { turn: 9 } }]).catch((error) => error)
    assert.match(String(torn.message), /seq mismatch/, 'an append continues the log or is refused')

    await assert.rejects(() => watcher.append(oneTurn()), (error) => error instanceof SessionReadOnlyError, 'a read handle mutates nothing')

    await watcher.close()
    await assert.rejects(() => watcher.read(0), (error) => error instanceof SessionHandleClosedError, 'a closed handle answers only with its own refusal')
    await writer.close()

    const next = await scope.persistence.open(id, 'write')
    await next.close()
    assert.ok(await scope.persistence.open('9d1c2b33-4a5d-4e11-8f22-1d0c5b7a4e11', 'read').catch((error) => error) instanceof SessionPersistenceNotFoundError, 'an id the store never held is not found')
  } finally {
    await scope.ctx.fiber.dispose()
  }
})

test('the read reports a thin export as a refusal, not as an empty session', async () => {
  const phoenix = await stubPhoenix(CONVERSATION)
  try {
    const empty = await readConversationImport({ ...phoenix.settings, maxSpans: 0 }, CONVERSATION, '/repo')
    assert.equal(empty.ok, false)
    assert.match(empty.error, /spans/)

    const full = await readConversationImport(phoenix.settings, CONVERSATION, '/repo')
    assert.equal(full.ok, true)
    assert.ok(full.value.log.events.length > 0)
    assert.ok(full.value.stats.events === full.value.log.events.length)
  } finally {
    await phoenix.close()
  }
})

test('the plugin registers the session service, and its config carries every exporter setting', async () => {
  const ctx = new Context()
  new PhoenixBackedPersistence(ctx, { phoenix: { endpoint: '', project: 'p', headers: {}, timeoutMs: 1, spansFirst: 1, maxSpans: 1, importEnabled: false }, cwd: '/repo' })
  await ctx.inject(['sessionPersistence'], () => {})

  assert.equal(bundle.default.name, 'helix-phoenix-persistence', 'the bundle is a plugin named for its role')

  const config = PluginConfigSchema({ tracing: { enabled: true, endpoints: [{ url: 'http://127.0.0.1:4318/v1/traces' }] } })
  // Every setting of the exporter the plugin replaces, under the same name.
  assert.deepEqual(Object.keys(config.tracing).sort(), [
    'capturePrompts',
    'captureResponses',
    'captureSystemPromptSections',
    'captureToolArguments',
    'enabled',
    'endpoints',
    'exportGapResyncs',
    'inputMessagesMode',
    'maxContentLength',
    'maxSpansBetweenResyncs',
    'messageEntryMaxBytes',
    'refEncoding',
    'refHashLength',
    'resyncOn',
    'serviceName',
    'watermarkMaxEntries',
  ], 'the tracing config is exactly the exporter settings, renamed under tracing')
  assert.deepEqual(config.tracing.resyncOn, ['exportGap', 'unknownEvent'])
  assert.equal(config.tracing.maxContentLength, 8_192)
  assert.equal(config.phoenix.importEnabled, true)
  assert.ok(!Object.hasOwn(config, 'sessionStoreRoot'), 'a memory store is given no root to write into')
  assert.ok(!Object.hasOwn(config, 'sessionCompression'), 'and no encoding, because nothing is encoded')
  await ctx.fiber.dispose()
})

/**
 * The plugin opens no file for a session.
 *
 * The directory the test process runs in is inspected after a session has been
 * created, appended, flushed and closed: a session log appearing anywhere in it is
 * the regression this names.
 */
test('no session file is written, anywhere the process can see', async () => {
  const scope = service(OFFLINE)
  const seen = new Set(readdirSync(process.cwd()))
  const handle = await scope.persistence.create(scope.header(CONVERSATION))
  await handle.append(oneTurn())
  await handle.flush()
  await handle.close()
  const now = readdirSync(process.cwd())
  const added = now.filter((entry) => !seen.has(entry))
  try {
    assert.deepEqual(added, [], `the session store wrote ${added.join(' ')} into the working directory`)
  } finally {
    await scope.ctx.fiber.dispose()
  }
})
