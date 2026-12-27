import * as vscode from 'vscode'
import { CONVERSATION_LOADER_COMMAND } from '../shared/commands.js'
import { buildImportedLog, describeImport } from '../shared/phoenix-import.js'
import { fetchConversation } from '../shared/phoenix-api.js'
import { describeContext, reconstruct, transcriptOf, type TranscriptRow } from '../shared/phoenix-reconstruct.js'
import { phoenixSource } from './phoenix-endpoint.js'

// The name is on the wire, so the Webview reads it too. It lives in the shared
// command module, which imports no `vscode`; this re-export keeps the host path.
export { CONVERSATION_LOADER_COMMAND }

export interface ConversationLoaderOptions {
  secrets: vscode.SecretStorage
  /** The chat the note and the restored turns are posted to. */
  currentSession: () => string
  publishResult: (sessionId: string, name: string, kind: 'success' | 'error', text: string, contextTokens?: number) => void
  publishTranscript: (sessionId: string, rows: TranscriptRow[]) => void
  /** Make a session the chat shows, clearing what it showed before. */
  loadSession: (sessionId: string) => Promise<void>
}

/**
 * Read a Phoenix conversation and put it in the chat, under the id Phoenix names it by.
 *
 * The read walks Phoenix structurally: traces of the conversation, then the spans
 * of each trace, whose message entries and refs are merged into one history. The
 * chat is cleared and filled with that history, and the session the chat moves to
 * carries the conversation's own id, so the turns that follow belong to it.
 */
export class ConversationLoaderController {
  constructor(private readonly options: ConversationLoaderOptions) {}

  async load(conversation: string): Promise<void> {
    const chat = this.options.currentSession()
    // A note lands in the chat that shows it. Before the session moves that is the
    // one on screen; after it, the chat shows the conversation, and the Webview
    // drops a report for a session it no longer owns.
    const note = (into: string, kind: 'success' | 'error', body: string, contextTokens?: number): void => {
      this.options.publishResult(into, CONVERSATION_LOADER_COMMAND, kind, body, contextTokens)
    }

    const source = await phoenixSource(this.options.secrets)
    if (source.error !== '') {
      note(chat, 'error', `${source.error}\n${source.notes.join('\n')}`)
      return
    }

    const fetched = await fetchConversation(source.endpoint, source.headers, source.project, conversation)
    const lines = [`project: ${source.project}`, `conversation: ${conversation}`]
    if (fetched.error !== '') {
      note(chat, 'error', [...lines, fetched.error].join('\n'))
      return
    }

    const { messages, stats } = reconstruct(fetched.spans)
    const transcript = transcriptOf(messages)
    // The same spans build the durable log the runtime writes when it opens this
    // conversation, so the fidelity of that log is reported here, before the
    // first turn runs on it.
    const imported = buildImportedLog({
      conversationId: conversation,
      cwd: vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd(),
      spans: fetched.spans,
    })
    await this.options.loadSession(conversation)
    this.options.publishTranscript(conversation, transcript)
    // The transcript is the chat's copy of the conversation; the Agent's copy is the
    // log the read rebuilt. A read that rebuilds no events leaves a chat full of
    // turns the Agent cannot see, so it is reported as the failure it is, with the
    // exporter settings that caused it named by `describeImport`.
    const restored = imported.stats.events > 0
    note(conversation, restored ? 'success' : 'error', [
      ...lines,
      `traces: ${String(fetched.traceIds.length)} spans: ${String(fetched.spans.length)}`,
      `history: ${String(stats.display)} messages, ${String(stats.compactions)} compactions, ${String(stats.truncatedEntries)} truncated entries`,
      describeContext(stats),
      `transcript: ${String(transcript.length)} rows restored into the chat`,
      `agent context: ${describeImport(imported.stats).split('\n').map((line) => `  ${line}`).join('\n')}`,
      restored
        ? 'the Agent resumes with this history.'
        : 'the Agent has no history: the read rebuilt no events, so the turns above are not in its context.',
    ].join('\n'), restored && stats.lastInputTokens > 0 ? stats.lastInputTokens : undefined)
  }
}
