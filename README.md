# Helix for VS Code

I built this VS Code extension because I could not find a harness that gave me enough control over what gets sent to the model. That control is especially important when working with smaller local models.

I also could not find an app or extension that supported the workflow I wanted. Codex and Claude Code extensions are good, but their support for local models is limited and seems to be getting worse over time.

The goal is to provide a Codex style workflow with first class support for local models, while still allowing users to customize and optimize the experience for the models they use.


## Run locally

1. Install Node.js 22 or newer.
2. Run `npm install`.
3. Run `npm run compile` (builds the Svelte Webview and extension host).
4. Open this folder in VS Code.
5. Press `F5` to launch the Extension Development Host.
6. Open the Helix activity bar view.

To build an installable VSIX, run `npm run package`. The package command stages the production dependency tree, including the bundled DSH runtime, before creating the VSIX. Install the generated `local.helix-vscode-0.0.39.vsix` file in VS Code. The script starts npm as `node npm-cli.js`, taken from `npm_execpath`, so Windows needs no `npm.cmd` shell spawn; `HELIX_VSCE_BIN` may point at a local vsce executable, not a `.cmd` shim.

## Testing

`npm test` compiles the extension host and runs the Node test suite (`node:test`, files in `src/test/*.test.ts`). It never launches a browser or a VS Code instance.

`npm test` then runs `npm run test:plugins`, which builds `plugins/dsh-phoenix-persistence`, type-checks the plugins under `tsconfig.plugins.json`, and runs its contract tests against the built bundle. Those tests boot DSH's real session backend in a temporary store against a stub Phoenix, so they assert the storage contract the plugin takes on, without a runtime subprocess.

The end-to-end smoke suites in `src/test/*-vscode-smoke.ts` need the Extension Development Host: press `F5` to launch it, then run **Helix: Run Smoke Tests** from the command palette. Each suite reports to the **Helix Smoke Tests** output channel, and the per-suite results are written to `helix-smoke-results.json` in the system temp directory.

## Fast UI iteration

After launching the Extension Development Host with `F5`, run `npm run watch:webview` in a separate terminal. While the extension is running, edits to `src/webview` rebuild the bundle and refresh the sidebar automatically. The watcher is enabled only in Extension Development Host mode.

The extension uses `@deepseek-ai/dsh-sdk-client` to launch the matching bundled DSH SDK profile over stdio JSON-RPC. With no `deepseekHarness.dshBin`, it uses the installed `@deepseek-ai/dsh` package. A custom `deepseekHarness.dshBin` must use DSH `0.2.1-rc.2` to match the bundled SDK client.

## Runtime settings

Open the sidebar and select the gear button, then **Connection Settings**. Configure the provider route, API base URL, and API key. The DeepSeek official picker includes the DSH catalog; other models are discovered from the provider's models endpoint. API keys are stored in VS Code SecretStorage and are passed to the Harness subprocess as `DEEPSEEK_API_KEY`; they are not written to `settings.json`. The API URL is passed as `DEEPSEEK_BASE_URL`.

Custom OpenAI-compatible models may report a generic context fallback. The picker uses the selected model's reported context length when available; for an Unsloth `unsloth/gpt-oss-20b-GGUF` setup, that is `131072`. The extension passes this value to DSH as a startup patch for both the DeepSeek and OpenAI-compatible model adapters, so DSH's automatic compaction threshold is based on that limit.

The full `sdk` profile includes automatic compaction. When DSH reaches its configured threshold, it emits compaction events, summarizes older context, keeps the recent conversation tail, and continues the session. The sidebar displays that lifecycle in the transcript.

For custom routes, the chat model picker discovers models from an OpenAI-compatible `GET /models` endpoint. If the configured base URL does not end in `/v1`, the extension also tries `/v1/models`. It sends the saved API key as a Bearer token, reads `data[].id`, and uses `native_context_length`, `max_context_length`, or `context_length` when present. The DeepSeek official picker also includes DSH's built-in catalog, including V4.1 Flash. Selecting a discovered model saves its model ID and context length, then restarts DSH with the selected values.

Saving connection settings automatically starts or restarts the runtime with the new values. The default provider is `deepseek-official` and the default model is `deepseek-flash` (DeepSeek V4.1 Flash in DSH 0.2.1-rc.2). With an empty API URL, inference uses the DSH Messages endpoint; custom OpenAI-compatible routes use the configured provider, API URL, and API key.

Against llama.cpp, set the API URL to the server's OpenAI-compatible root, for example `http://127.0.0.1:8080/v1`, and give the provider route any lowercase hyphenated name. The extension registers that route in the DSH process at startup from these settings, and nothing is shared between machines, so the name, API URL, and key are typed on each machine. Releases up to 0.0.150 registered the route only once the machine's model catalog held an entry, so a fresh VS Code profile answered `no provider with that name`. Fill the catalog from the model picker, which reads `GET /v1/models`, and set the context window to the server's `--ctx-size`. llama.cpp ignores the `Authorization` header, so any non-empty API key passes the route's credential check; an empty key stops the request.

## Phoenix conversations

Turn tracing on under **Settings → Tracing** and the extension injects one plugin, `helix-phoenix-persistence`, that does both jobs: it exports every span to the OTLP destinations you configured, under the same `deepseekHarness.otelTracing` settings, and it owns DSH's session service, so DSH's shipped session backend is disabled. It answers that service **from memory**: no session log is written to disk, by any launch, tracing on or off. A session lives as long as the window does — reload the window and the session is over. DSH's `sessions` directory is not written and not read: no session log is read, resumed, or used as a fallback, and Helix keeps no local archive of a chat. `deepseekHarness.otelTracing` settings are unchanged, with one exception: the input-messages mode is no longer a setting. Content always travels by reference, the only shape a past conversation can be read back from.

The conversation id Phoenix groups spans by is the DSH session id, and the traces are the archive. Open the conversation picker and click a conversation: the chat fills with its transcript, and the session the chat moves to carries that conversation's own id. The load then **resumes** that id on the running runtime: the plugin reads its traces from Phoenix, rebuilds the log in memory, and DSH seeds the agent with it, so the turns on screen are the turns the model is shown, and the new spans land in the same Phoenix conversation, appended to the history you loaded. A resume is the only door through which history reaches an agent: the runtime mints a session on a first prompt from an empty seed and never reads the store, so a conversation that is only switched to, and never resumed, answers as a chat that never happened. A new chat mints a new id, as before. Nothing on disk is involved at any point: reload the window, click the conversation, and the traces rebuild it.

The exporter sends the traces the OTLP plugin sent, from the same code: an `invoke_agent` root per turn, a `chat <model>` span per model round, an `execute_tool <tool>` span per tool, all keyed to the conversation id. That code is vendored, hashed in `plugins/dsh-otel-plugin/VENDOR.json`, and pinned by a test — if a hash moves, if a span name moves, or if the plugin stops passing the tracing settings through by their names, the test fails.

The rebuilt agent context is the list the last provider call was given. The exporter writes that list in full on a checkpoint span and writes only what was new on the spans after it, so the load adopts a checkpoint and grows by the deltas that follow. A compaction replaces the history with a summary, and the context begins there; a tool-result trim shortens bodies in place, so the messages before it stay. Refs the provider was given and the export left no body for are counted as gaps, never invented. The system prompt of the loaded conversation is never used: it is not shown in the chat history and not put into the context window, because the harness projects its own current prompt into the resumed session. The step is the unit of the tool lifecycle: a result answers a call the same step advertised, and a call the export left unanswered is closed with DSH's own not-started repair, so the resumed loop is never left holding an open call and DSH never refuses the log as corrupt. A trace longer than one page is read to its end, by cursor, so the newest turns of a long conversation survive. The note after a load reports the fidelity: steps, messages, repaired calls, dropped blocks, truncated entries, and where the context begins.

Because the store is memory, a conversation survives only as far as the export carries it: retention on the Phoenix side, and the capture switches below, decide what a reload can bring back. A session id Phoenix has no traces for opens as an empty session, so a reload of a chat that was never exported starts a fresh chat under the same id.
The only conversation state Helix keeps on the machine is your naming: a title and a pin per conversation id, in `~/.helix/conversations.json`. The file belongs to the machine and to no VS Code profile, so a name follows a conversation into every folder you open it from, and into every profile. It is plain JSON you can read and edit. The maps older builds kept in VS Code state — per workspace, then per profile — are not read any more, so a conversation named only in such a build needs naming once again. Naming is never written to Phoenix, to your workspace, or to a file in the repository.

Rebuilding depends on what the export publishes: `capturePrompts`, `captureResponses`, and `captureToolArguments` carry the content, each message once, under a content hash, and a switch left off is named in the note. A trace whose content was written inline instead — the exporter's other input mode, which Helix never asks for — carries no hash for the reader to follow. Image blocks and the error flag of a tool result are not carried by the export, and Phoenix retention can prune the oldest traces of a long conversation. With tracing off, nothing is exported and the picker reports that Phoenix holds nothing.

To check the whole path — shipped backend disabled, a conversation rebuilt from Phoenix, the resume admitted by DSH, and no session log written anywhere — run the smoke against stub Phoenix and OTLP endpoints: `npm run compile && node out/test/phoenix-persistence-smoke.js`. It runs a live turn too, when `DEEPSEEK_API_KEY` is set in the environment.

## Model instructions

Open **Settings → Models** and open a model card. **Model instructions** holds text for that one model: a small local coder that reads whole files instead of searching, a reasoning model that needs an answer length cap, a route where a tool is known to misbehave. The text is saved in the models catalog beside the model ID, context window, and Vision switch, so it follows the model into every workspace. Up to 20,000 characters per model.

When you send a message, the extension stages the selected model's text for that session. DSH assembles it as its own system prompt section, `helix:model-instructions`, and the loop sends it on every request the session makes. The section lands above the tool guidance (`tool:*`, `mcp:*`), below the harness identity and persona, so the model reads the card before the per-tool notes. Card text is inserted as written, so `{{ }}` stays literal. A session on a different model never receives it. Clearing the field removes the section on the next message, and **Request preview** shows the section so you can read what a turn sends.

AGENTS.md covers one folder across every model. Model instructions cover one model across every folder. Both reach the prompt: the card text lands after the harness sections and before the tool guidance.

## MCP servers

Open the sidebar settings and use **Add server** in the MCP servers section. A new server is prefilled for the local DuckDuckGo Docker MCP:

```text
Command: docker
Arguments:
run
-i
--rm
mcp/duckduckgo
```

Save the settings and the extension restarts DSH. DSH launches the Docker command over stdio; Docker Desktop must be running, but the container does not need to be started separately. The server's tools are exposed to the model as `mcp__duckduckgo__<tool>`.

Environment variable values entered for stdio servers are stored in VS Code SecretStorage. The generated DSH patch contains only references to process environment variables, never the secret values. MCP servers run at the DSH runtime level and are available to all sessions in that runtime.

Every server card carries a switch. A switched-off server keeps its saved command, URL, and stored secrets, and the generated patch marks its entry `disabled: true`. The server does not start, and switching it back on needs no re-entry. The switch applies on save, when the extension restarts DSH.

The extension disables DSH's built-in Web Search and Web Fetch tools. Use an MCP server such as DuckDuckGo for web access instead, so the model does not call the built-in DeepSeek web route with the connection API key.

## Agent questions

The main agent can call `ask_user_question` to pause its turn and show a question card in the conversation. Each question has two or three choices, exactly one recommendation, and a custom-response input. Submit an answer to continue the same turn, or use Stop to cancel. Pending questions return when the sidebar reopens; restarting the runtime cancels them.

## Progress updates

The main agent can call `report_progress` with one short sentence about what it just did or what it is doing next, then keep working in the same turn. The sentence enters the conversation as ordinary assistant text rather than as a tool card. A note over 600 characters comes back to the model as a tool error, and a subagent's call is refused: a child run has no conversation of yours to write into.

The tool is listed in the Tools page as **Progress updates**. Switching it off takes the tool out of the runtime, which applies on the next runtime start.

## Interactive UI cards

The main agent can call `show_ui` to draw a card in the conversation: a test-suite dashboard, a comparison table, a progress board, a picker, a form whose button sends the typed text back as a prompt. Cards are built from a fixed catalog of eighteen components (Stack, Grid, Card, Heading, Text, Separator, Badge, Alert, Table, Metric, Progress, CodeBlock, List, ListItem, Button, TextInput, SelectInput, Checkbox) drawn with Basecoat and the VS Code theme, plus six actions: `prompt`, `inject`, `openPath`, `openLink`, `copy`, `dismiss`. A spec that names anything outside the catalog is refused, and the reason goes back to the model as a tool error so it can correct the call.

A card shows data, or it is a surface the reader acts on. The prompt says so and sets a text budget with it: one heading, two lines of text, one alert, plain fragments in labels and cells, no markdown. The answer itself stays in the reply beside the card.

Buttons act as the user, not as the model. `prompt` starts a turn with the text the card carries, `inject` adds it to the turn that is running, `openPath` opens a file in the editor, `openLink` hands an http(s) URL to VS Code. A card runs no code and renders no HTML: paths and URLs are checked in the extension host against the folders that are open, at the moment you click.

Dismiss and Copy (the card's own spec) sit in the card header. The tool is listed in the Tools page as **Generative UI cards**, and switching it off applies on the next runtime start. Cards belong to the current transcript: a new chat, a webview reload, or a runtime restart clears them.

## Editor context

With a non-empty editor selection, the current selection is captured when the prompt is submitted. It is sent as a text `ContentBlock` before the user prompt. The sidebar displays the selected file and range, and the selection can be removed for the current prompt.

## Browser element context

Open a page in VS Code's integrated browser, then use the pointer button in the Helix composer or **Helix: Select Browser Elements**. The blue outline follows the element under your mouse. Click to attach its HTML and computed CSS; keep clicking to select more elements, and press Escape to finish. Review or remove the attachment cards, type your instructions, and send. No screenshots are captured or sent.

This experimental feature uses VS Code's proposed `browser` API and is intended for private VSIX installs. In **Preferences: Configure Runtime Arguments**, add `"enable-proposed-api": ["local.helix-vscode"]` and fully restart VS Code. The feature has been developed against VS Code 1.140.0; older builds without the API keep ordinary chat available. Proposed APIs can change with VS Code updates and should not be used in ordinary Marketplace releases.

The picker supports the main document, same-origin frames, and open shadow roots. Cross-origin frames and closed shadow roots are not supported. Selection stops on navigation or tab closure, while existing attachments remain as snapshots. A new chat clears them. `deepseekHarness.maxBrowserContextCharacters` limits the combined HTML/CSS sent per prompt (32,000 characters by default); truncated attachments are marked.

## Notification routing

The runtime emits notifications for every session. The extension uses one runtime subscription and routes `session.event` and `session.status` by `sessionId`. Subagent lineage is tracked from `subagent.started` so a session-tree view can display descendant activity without exposing unrelated sessions.

## Webview UI

The UI uses Basecoat CSS primitives with a custom shadcn-compatible monochrome token theme in `src/webview/theme.css`. It uses a near-black canvas, off-white primary actions, subtle gray borders, and Lucide icons. The UI communicates with the extension host through `postMessage`; it does not assume native VS Code controls.
