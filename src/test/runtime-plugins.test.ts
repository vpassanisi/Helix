import assert from 'node:assert/strict'
import test from 'node:test'
import { registerHooks } from 'node:module'

// The host reads its settings through the VS Code API, so the module under test
// is loaded over a fixture that answers configuration reads from a Map.
const settings = new Map<string, unknown>()
const hooks = registerHooks({
  resolve(specifier, context, next) { return specifier === 'vscode' ? { url: 'mock:vscode', shortCircuit: true } : next(specifier, context) },
  load(url, context, next) {
    if (url !== 'mock:vscode') return next(url, context)
    return {
      format: 'module',
      shortCircuit: true,
      source: `export const workspace = { getConfiguration: () => ({ get: (key, fallback) => globalThis.__helixSettings__.get(key) ?? fallback }) }`,
      context,
    }
  },
})
;(globalThis as Record<string, unknown>).__helixSettings__ = settings

const { runtimePluginBundles } = await import('../host/runtime-plugins.js')

void hooks

/** The secrets store and the configuration object, as the VS Code API hands them over. */
const secrets = { get: async (key: string) => await Promise.resolve(undefined as string | undefined) }
const configuration = { get: <T>(key: string, fallback: T): T => (settings.get(key) as T | undefined) ?? fallback }

const TRACE_ENDPOINT = 'http://127.0.0.1:4318/v1/traces'
const PHOENIX_URL = 'http://127.0.0.1:6006/graphql'

test('tracing on installs the Helix session backend with the exporter settings and the Phoenix read', async () => {
  settings.set('otelTracing', {
    enabled: true,
    endpoints: [{ url: TRACE_ENDPOINT }],
    phoenixUrl: PHOENIX_URL,
    project: 'helix',
    captureToolArguments: true,
  })

  const bundles = await runtimePluginBundles(secrets as never, '/ext', configuration as never)
  const persistence = bundles.filter((bundle) => bundle.id === 'helix-phoenix-persistence')

  assert.equal(persistence.length, 1, 'exactly one bundle carries the session service')
  assert.ok(String(persistence[0].modulePath).endsWith('out/plugins/dsh-phoenix-persistence/index.mjs'))
  const config = persistence[0].config as Record<string, Record<string, unknown>>
  assert.equal(config.tracing.enabled, true)
  assert.ok(JSON.stringify(config.tracing).includes(TRACE_ENDPOINT), 'the exporter destination is passed through')
  assert.equal(config.tracing.captureToolArguments, true, 'the exporter settings travel under tracing, under their own names')
  assert.equal(config.phoenix.endpoint, PHOENIX_URL, 'the Phoenix read is addressed by the tracing destination')
  assert.equal(config.phoenix.project, 'helix')
})

test('tracing off keeps sessions in memory and reads nothing, and the own plugins still load', async () => {
  settings.set('otelTracing', { enabled: false, endpoints: [{ url: TRACE_ENDPOINT }], phoenixUrl: PHOENIX_URL })
  settings.set('plugins', [{ id: 'my-plugin', path: '/abs/bundle.mjs', enabled: true }])

  const bundles = await runtimePluginBundles(secrets as never, '/ext', configuration as never)
  const persistence = bundles.filter((bundle) => bundle.id === 'helix-phoenix-persistence')

  assert.equal(persistence.length, 1, 'no launch leaves the shipped backend writing sessions to disk')
  const config = persistence[0].config as Record<string, Record<string, unknown>>
  assert.equal(config.tracing.enabled, false, 'the exporter is told to send nothing')
  assert.equal(config.phoenix.endpoint, '', 'with no Phoenix to read, the store reads nothing and keeps the session in the window')
  assert.ok(bundles.some((bundle) => bundle.id === 'my-plugin'), 'the own plugin paths of the settings still load')
})
