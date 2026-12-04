import assert from 'node:assert/strict'
import test from 'node:test'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CONVERSATION_FILE_VERSION, ConversationFileStore, conversationFilePath } from '../host/conversation-file-store.js'

/** A store in its own folder, so a test never touches the real `~/.helix`. */
function storeIn(name: string): ConversationFileStore {
  const filePath = join(mkdtempSync(join(tmpdir(), `helix-conversations-${name}-`)), 'conversations.json')
  return new ConversationFileStore(filePath)
}

function readShape(filePath: string): { version: number, titles: Record<string, string>, pins: Record<string, boolean> } {
  return JSON.parse(readFileSync(filePath, 'utf8')) as { version: number, titles: Record<string, string>, pins: Record<string, boolean> }
}

test('the store is one file in the home folder, outside any editor profile', () => {
  const path = conversationFilePath()

  assert.match(path, /\/\.helix\/conversations\.json$/, 'a path no profile scopes')
  assert.ok(!path.includes('globalStorage'), 'not editor state, which is scoped to the active profile')
})

test('a name and a pin written to the file are read back by a second store on it', async () => {
  const store = storeIn('roundtrip')

  await store.setTitle('2f7a5d11-7c31', 'Refactor the picker')
  await store.setPin('2f7a5d11-7c31', true)
  const reopened = new ConversationFileStore(store.filePath)

  assert.equal(reopened.titles().get('2f7a5d11-7c31'), 'Refactor the picker')
  assert.equal(reopened.pins().get('2f7a5d11-7c31'), true)
  assert.equal(readShape(store.filePath).version, CONVERSATION_FILE_VERSION)
})

test('an empty name is no name, and an unpinned conversation is off the file', async () => {
  const store = storeIn('clear')

  await store.setTitle('a', 'A name')
  await store.setPin('a', true)
  await store.setTitle('a', '')
  await store.setPin('a', false)

  assert.equal(store.titles().has('a'), false, 'the row keeps the title it read from the traces')
  assert.equal(store.pins().has('a'), false)
  assert.deepEqual(readShape(store.filePath), { version: CONVERSATION_FILE_VERSION, titles: {}, pins: {} })
})

test('a file that is not there is an empty store and says nothing', () => {
  const store = storeIn('missing')

  assert.equal(store.titles().size, 0)
  assert.equal(store.pins().size, 0)
  assert.equal(store.loadNote(), undefined, 'an absent file is normal, not a fault to report')
})

test('a file that is not JSON is read as empty, and the store says what it found', () => {
  const store = storeIn('broken')
  writeFileSync(store.filePath, '{ titles: ', 'utf8')

  assert.equal(store.titles().size, 0)
  assert.match(store.loadNote() ?? '', /not valid JSON/, 'a half-written file is nameable in the log')
})

test('entries that are not names and not pins are not read', () => {
  const store = storeIn('junk')
  writeFileSync(store.filePath, JSON.stringify({
    version: CONVERSATION_FILE_VERSION,
    titles: { a: 7, b: '', c: 'A real name', d: null },
    pins: { e: 'yes', f: false, g: true },
  }), 'utf8')

  assert.deepEqual(Object.fromEntries(store.titles()), { c: 'A real name' })
  assert.deepEqual(Object.fromEntries(store.pins()), { g: true })
})

test('the write lands through a temporary name and leaves nothing behind', async () => {
  const store = storeIn('atomic')

  await store.setTitle('a', 'A name')

  assert.equal(existsSync(`${store.filePath}.tmp`), false, 'the temporary name is gone once the write landed')
  assert.equal(readShape(store.filePath).titles.a, 'A name')
})
