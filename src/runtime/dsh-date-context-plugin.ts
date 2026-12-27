export const CURRENT_DATE_SECTION_NAME = 'helix:current-date'

/**
 * The host's local calendar date and IANA timezone, with no clock time.
 * The date is calculated when the prompt assembles, not when the runtime starts.
 */
export function currentDateContextText(
  now: Date,
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).formatToParts(now)
  const values: Record<string, string> = {}
  for (const part of parts) values[part.type] = part.value
  return `Current date: ${values.month} ${values.day}, ${values.year}\nTimezone: ${timeZone}`
}

/** Add current date context to every DSH system-prompt assembly. */
export function apply(ctx: any): void {
  const assemble = async (
    assembly: any,
    _context: unknown,
    next: () => Promise<any>,
  ): Promise<any> => {
    const assembled = await next()
    if (
      Array.isArray(assembled?.sections) &&
      !assembled.sections.some((section: any) => section?.name === CURRENT_DATE_SECTION_NAME)
    ) {
      assembled.sections.push({
        name: CURRENT_DATE_SECTION_NAME,
        text: currentDateContextText(new Date()),
        interpolate: false,
      })
    }
    return assembled
  }

  ctx.on?.('system-prompt/assemble', assemble, { global: true })
}
