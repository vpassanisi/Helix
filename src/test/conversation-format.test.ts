import { test } from 'node:test'
import assert from 'node:assert/strict'
import { exactCount, exactTokens, formatTokens, rowSubtitle } from '../webview/lib/conversation-format.js'
import type { ConversationSummary } from '../shared/conversation-rows.js'

/** A row that reads as a real one, so the subtitle is assembled from live parts. */
function row(over: Partial<ConversationSummary> = {}): ConversationSummary {
  return {
    conversationId: 'c1',
    firstSeen: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    lastSeen: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
    traceCount: 3,
    firstTraceId: 't1',
    title: 'Refactor the picker',
    titleSource: 'override',
    pinned: false,
    ...over,
  }
}

test('a token count reads coarse above a thousand and exact below it', () => {
  assert.equal(formatTokens(412), '412')
  assert.equal(formatTokens(1000), '1.0k')
  assert.equal(formatTokens(4211), '4.2k')
  assert.equal(formatTokens(23070), '23k')
  assert.equal(formatTokens(103132), '103k')
  assert.equal(formatTokens(128908), '129k', 'above ten thousand the decimal is dropped: the row is one line')
})

test('a tooltip writes the count out', () => {
  assert.equal(exactTokens(128908), '~128,908 tokens', 'approximate: the provider counted its whole prompt, the load rebuilds less')
  assert.equal(exactTokens(412), '~412 tokens')
})

test('a report writes the count out with no tilde', () => {
  assert.equal(exactCount(128908), '128,908 tokens', 'the provider counted it, so the report says so plainly')
  assert.equal(exactCount(412), '412 tokens')
})

test('a row subtitle carries the context size between the turns and the model', () => {
  assert.equal(
    rowSubtitle(row({ contextTokens: 128908, model: 'deepseek-flash' })),
    '1h ago · 3 turns · ~129k tokens · deepseek-flash',
  )
  assert.equal(rowSubtitle(row()), '1h ago · 3 turns', 'a read that found no size draws no size, not a zero')
  assert.equal(rowSubtitle(row({ traceCount: 1, contextTokens: 900 })), '1h ago · 1 turn · ~900 tokens')
})
