import { test } from 'node:test'
import assert from 'node:assert/strict'
import { namedPhoenixEndpoint, phoenixGraphQLCandidates } from '../shared/phoenix-api.js'
import { DEFAULT_OTEL_TRACING_SETTINGS, normalizeOtelTracingSettings } from '../shared/otel-tracing.js'

test('a named Phoenix URL becomes a GraphQL endpoint', () => {
  assert.equal(namedPhoenixEndpoint('http://192.168.0.69:6006/graphql'), 'http://192.168.0.69:6006/graphql')
  assert.equal(namedPhoenixEndpoint('http://192.168.0.69:6006/graphql/'), 'http://192.168.0.69:6006/graphql/')
  assert.equal(namedPhoenixEndpoint('http://192.168.0.69:6006/'), 'http://192.168.0.69:6006/graphql')
  assert.equal(namedPhoenixEndpoint('https://phoenix.example.com'), 'https://phoenix.example.com/graphql')
  assert.equal(namedPhoenixEndpoint('  '), '')
  assert.equal(namedPhoenixEndpoint('localhost:6006'), '')
})

test('the conversation URL is a setting, trimmed, empty by default', () => {
  assert.equal(DEFAULT_OTEL_TRACING_SETTINGS.phoenixUrl, '')
  assert.equal(normalizeOtelTracingSettings(undefined).phoenixUrl, '')
  assert.equal(normalizeOtelTracingSettings({ phoenixUrl: '  http://host:6006/graphql  ' }).phoenixUrl, 'http://host:6006/graphql')
  assert.equal(normalizeOtelTracingSettings({ phoenixUrl: 42 }).phoenixUrl, '')
})

test('an OTLP destination names GraphQL candidates with the default UI port first', () => {
  // Phoenix's collector port is not its web server: OTLP gRPC on 4317 sits beside a UI on 6006.
  assert.deepEqual(phoenixGraphQLCandidates('http://192.168.0.69:4317'),
    ['http://192.168.0.69:6006/graphql', 'http://192.168.0.69:4317/graphql', 'http://192.168.0.69:6007/graphql', 'http://192.168.0.69:6008/graphql'])
  assert.deepEqual(phoenixGraphQLCandidates('https://phoenix.example.com:4317'),
    ['https://phoenix.example.com:6006/graphql', 'https://phoenix.example.com:4317/graphql', 'https://phoenix.example.com:6007/graphql', 'https://phoenix.example.com:6008/graphql'])
  // The destination already names a UI port: the duplicate is dropped, so no host is pinged twice.
  assert.deepEqual(phoenixGraphQLCandidates('http://localhost:6006'), ['http://localhost:6006/graphql', 'http://localhost:6007/graphql', 'http://localhost:6008/graphql'])
})
