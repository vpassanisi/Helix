import assert from 'node:assert/strict'
import test from 'node:test'
import { copyToClipboard, copyTextFor, isCopyKey, type CopyKey } from '../webview/lib/clipboard-copy.js'

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)'

function key(over: Partial<CopyKey> = {}): CopyKey {
  return { key: 'c', metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...over }
}

function selection(text: string, collapsed = text.length === 0): Selection {
  return { toString: () => text, isCollapsed: collapsed, rangeCount: collapsed ? 0 : 1 } as unknown as Selection
}

test('the copy chord is Cmd+C on macOS, and Ctrl+C on every platform', () => {
  assert.equal(isCopyKey(key({ metaKey: true }), MAC), true)
  assert.equal(isCopyKey(key({ ctrlKey: true }), MAC), true)
  assert.equal(isCopyKey(key({ ctrlKey: true }), WINDOWS), true)
})

test('a bare letter, and a longer chord, are left to VS Code', () => {
  assert.equal(isCopyKey(key({}), MAC), false)
  assert.equal(isCopyKey(key({ metaKey: true }), WINDOWS), false)
  assert.equal(isCopyKey(key({ metaKey: true, shiftKey: true }), MAC), false)
  assert.equal(isCopyKey(key({ metaKey: true, altKey: true }), MAC), false)
  assert.equal(isCopyKey(key({ key: 'x', metaKey: true }), MAC), false)
  assert.equal(isCopyKey(key({ key: 'Copy', metaKey: true }), MAC), false)
})

test('a copy keypress with a capital C is still the copy chord', () => {
  assert.equal(isCopyKey(key({ key: 'C', metaKey: true, shiftKey: true }), MAC), false)
  assert.equal(isCopyKey({ ...key({ metaKey: true }), key: 'C' }, MAC), true)
})

test('the text to copy is the document selection when the keypress is not in a field', () => {
  assert.equal(copyTextFor({} as EventTarget, selection('the answer\nsecond line')), 'the answer\nsecond line')
})

function field(tag: 'INPUT' | 'TEXTAREA', value: string, from: number, to: number): EventTarget {
  return { tagName: tag, value, selectionStart: from, selectionEnd: to } as unknown as EventTarget
}

test('the selection inside a field is the text to copy, whichever way it was dragged', () => {
  assert.equal(copyTextFor(field('INPUT', 'fix the parser', 4, 10), selection('')), 'the pa')
  assert.equal(copyTextFor(field('TEXTAREA', 'composer draft', 8, 0), null), 'composer')
})

test('a field that reports no selection falls back to the document selection', () => {
  assert.equal(copyTextFor(field('INPUT', 'plain draft', 3, 3), selection('transcript text')), 'transcript text')
  assert.equal(copyTextFor(field('INPUT', 'plain draft', 3, 3), null), '')
})

test('no selection, and no selection object, leaves the keypress alone', () => {
  assert.equal(copyTextFor(null, selection('')), '')
  assert.equal(copyTextFor(null, null), '')
  assert.equal(copyTextFor(null, selection('ws', true)), '')
})

/** A document that answers the copy command, with the counts a test reads back. */
function docStub(options: { copies: boolean; throws?: boolean }): {
  doc: Document
  value: () => string
  appended: () => number
  commanded: () => number
  selection: () => { removed: number; added: number }
} {
  const field = { value: '', setAttribute: () => undefined, style: {}, select: () => undefined, setSelectionRange: () => undefined, remove: () => undefined }
  const counts = { appended: 0, commanded: 0, removed: 0, added: 0 }
  const sentinel = {}
  const doc = {
    createElement: () => field,
    body: { appendChild: () => { counts.appended += 1 } },
    getSelection: () => ({
      rangeCount: 1,
      getRangeAt: () => sentinel,
      removeAllRanges: () => { counts.removed += 1 },
      addRange: () => { counts.added += 1 },
    }),
    execCommand: (name: string) => {
      counts.commanded += 1
      if (options.throws === true) throw new Error('The Webview refuses the copy command')
      assert.equal(name, 'copy')
      return options.copies
    },
  } as unknown as Document
  return {
    doc,
    value: () => field.value,
    appended: () => counts.appended,
    commanded: () => counts.commanded,
    selection: () => ({ removed: counts.removed, added: counts.added }),
  }
}

const CONVERSATION_ID = '2a410c1e-097e-427f-9288-10fe2541bd65'

test('a copy click writes the text it names, over the field path', async () => {
  const stub = docStub({ copies: true })

  assert.equal(await copyToClipboard(CONVERSATION_ID, stub.doc), true)
  assert.equal(stub.value(), CONVERSATION_ID, 'the field carries the id, so the command writes the id')
  assert.equal(stub.appended(), 1)
})

test('a copy click puts the reader’s own selection back', async () => {
  const stub = docStub({ copies: true })

  await copyToClipboard(CONVERSATION_ID, stub.doc)
  assert.deepEqual(stub.selection(), { removed: 1, added: 1 }, 'the field selection is taken out and the prior range put back')
})

test('a copy click says when the Webview will not write the clipboard', async () => {
  assert.equal(await copyToClipboard('', docStub({ copies: true }).doc), false, 'an empty string is nothing to copy, so no field is made')

  const refused = docStub({ copies: false })
  assert.equal(await copyToClipboard('a-trace-id', refused.doc), false)
  assert.equal(refused.commanded(), 1)

  const thrown = docStub({ copies: false, throws: true })
  assert.equal(await copyToClipboard('a-trace-id', thrown.doc), false, 'a command the Webview rejects is reported and not swallowed')
})

test('the async clipboard answers first when the Webview offers it', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  assert.ok(descriptor !== undefined, 'this Node release exposes navigator, so the stub can be installed and put back')
  const written: string[] = []
  const stub = docStub({ copies: true })
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { writeText: async (text: string) => { written.push(text) } } },
  })

  try {
    assert.equal(await copyToClipboard(CONVERSATION_ID, stub.doc), true)
    assert.deepEqual(written, [CONVERSATION_ID])
    assert.equal(stub.commanded(), 0, 'the selection command is not run when the API took the write, so a live selection is never overwritten')
  } finally {
    Object.defineProperty(globalThis, 'navigator', descriptor)
  }
})
