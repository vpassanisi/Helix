import assert from 'node:assert/strict'
import test from 'node:test'
import {
  apply,
  CURRENT_DATE_SECTION_NAME,
  currentDateContextText,
} from '../runtime/dsh-date-context-plugin.js'

type AssembleHook = (
  assembly: any,
  context: unknown,
  next: () => Promise<any>,
) => Promise<any>

function fixture(): { hook: AssembleHook } {
  let hook: AssembleHook | undefined
  apply({
    on: (event: string, handler: AssembleHook, options: { global?: boolean }) => {
      assert.equal(event, 'system-prompt/assemble')
      assert.equal(options.global, true)
      hook = handler
    },
  })
  assert.ok(hook)
  return { hook }
}

test('formats the calendar date in the requested timezone without clock time', () => {
  const now = new Date('2025-12-08T02:30:00.000Z')
  assert.equal(
    currentDateContextText(now, 'America/New_York'),
    'Current date: December 7, 2025\nTimezone: America/New_York',
  )
  assert.equal(
    currentDateContextText(now, 'UTC'),
    'Current date: December 8, 2025\nTimezone: UTC',
  )
})

test('adds one literal current-date section using the host timezone', async () => {
  const { hook } = fixture()
  const carry = () => ({
    sections: [{ name: 'harness:identity', text: 'Harness identity.' }],
    contexts: [],
    tools: [],
    variables: {},
  })
  const assembled = await hook(carry(), {}, async () => carry())
  assert.equal(assembled.sections.length, 2)
  const section = assembled.sections[1]
  assert.equal(section.name, CURRENT_DATE_SECTION_NAME)
  assert.equal(section.interpolate, false)
  assert.match(section.text, /^Current date: [A-Z][a-z]+ \d{1,2}, \d{4}\nTimezone: .+$/)
  assert.equal(
    section.text.split('\n')[1],
    `Timezone: ${Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'}`,
  )

  const again = await hook(assembled, {}, async () => assembled)
  assert.equal(again.sections.length, 2, 'the section is not duplicated')

  const existing = {
    sections: [{ name: CURRENT_DATE_SECTION_NAME, text: 'Existing section.' }],
    contexts: [],
    tools: [],
    variables: {},
  }
  const unchanged = await hook(existing, {}, async () => existing)
  assert.equal(unchanged.sections[0].text, 'Existing section.')
})
