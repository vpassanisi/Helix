/*
 * The tracing role of the Helix persistence plugin must keep sending the traces
 * the exporter plugin sent: same construction code, same span names, same
 * settings names. The exporter runs on a vendored snapshot of DSH's OTLP plugin,
 * so the guarantee is pinned here — the snapshot is hashed, its span names are
 * named, and the mount is checked to pass the settings through untouched.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const vendor = join(root, 'plugins', 'dsh-otel-plugin')

const read = (path) => readFile(path, 'utf8')

test('the vendored tracing snapshot is the code that was vendored, file by file', async () => {
  const manifest = JSON.parse(await read(join(vendor, 'VENDOR.json')))
  const files = (await readdir(join(vendor, 'src'))).filter((name) => name.endsWith('.ts')).sort()
  assert.deepEqual(files, Object.keys(manifest.files).map((path) => path.replace('src/', '')).sort(), 'the same files, none added, none removed')
  for (const file of files) {
    const bytes = await readFile(join(vendor, 'src', file))
    assert.equal(createHash('sha256').update(bytes).digest('hex'), manifest.files[`src/${file}`], `${file} changed: update VENDOR.json only with a deliberate re-vendor`)
  }
})

test('the snapshot builds the three span families the traces are made of, and no others', async () => {
  const adapter = await read(join(vendor, 'src', 'adapter.ts'))
  assert.equal(adapter.match(/\.startSpan\(/g).length, 4, 'four span openings: turn chat, agent root, round chat, tool')
  assert.match(adapter, /state\.model \? `chat \$\{state\.model\}` : 'chat'/, 'the model round span is named chat <model>')
  assert.match(adapter, /agentName \? `invoke_agent \$\{agentName\}` : 'invoke_agent'/, 'the conversation root span is named invoke_agent')
  assert.match(adapter, /`execute_tool \$\{data\.name\}`/, 'the tool span is named execute_tool <tool>')
  assert.match(adapter, /'gen_ai\.operation\.name': 'chat'/)
  assert.match(adapter, /'gen_ai\.operation\.name': 'invoke_agent'/)
  assert.match(adapter, /'gen_ai\.operation\.name': 'execute_tool'/)
})

test('the plugin mounts that snapshot and hands it the tracing settings untouched', async () => {
  const exporter = await read(join(root, 'plugins', 'dsh-phoenix-persistence', 'src', 'exporter.ts'))
  const entry = await read(join(root, 'plugins', 'dsh-phoenix-persistence', 'src', 'index.ts'))
  assert.match(exporter, /from '\.\.\/\.\.\/dsh-otel-plugin\/src\/config\.ts'/, 'the same config module the OTLP plugin used')
  assert.match(exporter, /from '\.\.\/\.\.\/dsh-otel-plugin\/src\/adapter\.ts'/, 'the same span builder the OTLP plugin used')
  assert.match(exporter, /from '\.\.\/\.\.\/dsh-otel-plugin\/src\/exporters\.ts'/, 'the same OTLP senders the OTLP plugin used')
  assert.match(entry, /mountExporter\(ctx, config\.tracing\)/, 'the plugin entry passes the tracing settings straight through')
  const upstream = await read(join(vendor, 'src', 'config.ts'))
  for (const key of ['enabled', 'serviceName', 'endpoints', 'capturePrompts', 'captureResponses', 'captureToolArguments', 'inputMessagesMode', 'maxContentLength', 'maxSpansBetweenResyncs', 'resyncOn', 'refHashLength', 'messageEntryMaxBytes', 'watermarkMaxEntries', 'captureSystemPromptSections', 'exportGapResyncs']) {
    assert.ok(upstream.includes(`${key}:`), `the exporter setting ${key} keeps its name in the snapshot schema`)
  }
  const host = await read(join(root, 'src', 'host', 'tracing-settings.ts'))
  for (const key of ['enabled:', 'serviceName:', 'endpoints', 'capturePrompts:', 'captureResponses:', 'captureToolArguments:', 'inputMessagesMode:', 'refEncoding:', 'timeoutMs:', 'protocol:']) {
    assert.ok(host.includes(key), `the host sends ${key.replace(':', '')} under tracing`)
  }
  assert.match(host, /const OTEL_INPUT_MESSAGES_MODE = 'refs' as const/, 'content travels by reference, always: the input-messages mode is a constant, not a setting')
  assert.match(host, /inputMessagesMode: OTEL_INPUT_MESSAGES_MODE,/, 'and that constant is what reaches the exporter')
  const settings = await read(join(root, 'src', 'shared', 'otel-tracing.ts'))
  for (const key of ['enabled', 'endpoints', 'serviceName', 'capturePrompts', 'captureResponses', 'captureToolArguments', 'captureSystemPromptSections', 'phoenixUrl']) {
    assert.ok(settings.includes(`${key}:`), `the user setting ${key} keeps its name`)
  }
  assert.ok(!settings.includes('inputMessagesMode:'), 'the removed mode is not a user setting any more, so no stored value can ask for the unreadable one')
})

/**
 * The names the conversation reader walks on. A rename in the vendored exporter, or a
 * span the exporter stops writing, empties the picker with no test on either side to say
 * so, so the list is pinned here against the source that writes it.
 */
const READ_NAMES = [
  'dsh.turn',
  'dsh.step',
  'dsh.messages.entries',
  'dsh.refs.input.list',
  'dsh.refs.output.list',
  'dsh.context.root',
  'dsh.context.prev_root',
  'dsh.resync.checkpoint',
  'dsh.resync.reason',
  'gen_ai.conversation.id',
  'gen_ai.request.model',
  'gen_ai.provider.name',
  'gen_ai.usage.input_tokens',
  'gen_ai.usage.output_tokens',
  'gen_ai.usage.cache_read.input_tokens',
]

test('the exporter writes every attribute name the conversation reader reads', async () => {
  const files = (await readdir(join(vendor, 'src'))).filter((name) => name.endsWith('.ts'))
  const written = (await Promise.all(files.map((name) => read(join(vendor, 'src', name))))).join('\n')
  for (const name of READ_NAMES) {
    assert.ok(written.includes(`'${name}'`), `the exporter no longer writes ${name}, and a load reads an empty conversation`)
  }
  // The reader counts a chat span by its name and kind, and a tool span by its name.
  for (const spanName of ['gen_ai.operation.name']) {
    assert.ok(written.includes(`'${spanName}'`), `the operation attribute ${spanName} is what a span family is told apart by`)
  }
})

test('the vendored normative resolver is the contract the reader answers to', async () => {
  const resolver = await read(join(vendor, 'src', 'resolve.ts'))
  assert.match(resolver, /export function resolveMessages/, 'the normative reconstruction is shipped with the exporter')
  assert.match(resolver, /dsh\.refs\.input\.packed/, 'it reads the packed list the base64url encoding writes')
  assert.match(resolver, /unpackRefs/, 'and unpacks it with the exporter’s own inverse')
})
