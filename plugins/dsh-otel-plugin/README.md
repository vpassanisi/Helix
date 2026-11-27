# DSH OpenTelemetry tracing plugin

This standalone DSH bundle exports agent, model, and tool spans over OTLP. Every finished span is sent to each configured destination using that destination's own protocol and batch processor.

## Install

Build or download the package, then install it into a DSH profile:

```sh
npm install
npm run build
dsh plugin --profile sdk add file:/absolute/path/to/dsh-otel-plugin
```

The bundle patch registers the plugin with tracing disabled. Edit the profile patch to enable it and configure one or more destinations. The plugin uses DSH `0.2.1-rc.2` session events and Cordis lifecycle hooks; prompt-section refs need that version or newer.

## Configuration

```yaml
enabled: true
serviceName: dsh
endpoints:
  - url: https://collector-one.example/v1/traces
    protocol: http/protobuf
    headers:
      authorization: "Bearer <runtime-supplied-token>"
    timeoutMs: 5000
  - url: https://collector-two.example:4317
    protocol: grpc
    headers:
      x-api-key: "<runtime-supplied-key>"
    timeoutMs: 8000
```

| Option | Default | Description |
| --- | --- | --- |
| `enabled` | `false` | Enables span creation and export. |
| `serviceName` | `dsh` | Sets the shared OTEL `service.name` resource attribute. |
| `endpoints` | `[]` | Export destinations. An empty list creates no exporters. |
| `endpoints[].url` | required | Complete HTTP trace URL, including `/v1/traces`, or a gRPC target such as `collector:4317` or `unix:///path/to/socket`. |
| `endpoints[].protocol` | `http/protobuf` | Selects `http/protobuf` or `grpc`; `http/json` is not supported. |
| `endpoints[].headers` | `{}` | Optional map of header names to values, sent as HTTP headers or gRPC metadata. |
| `endpoints[].timeoutMs` | `5000` | Per-destination export timeout, from 100 to 120000 milliseconds. |
| `capturePrompts` | `false` | Adds redacted model input messages to `gen_ai.input.messages`. |
| `captureResponses` | `false` | Adds redacted model output messages to `gen_ai.output.messages`. |
| `captureToolArguments` | `false` | Adds redacted arguments to `gen_ai.tool.call.arguments` and captured tool-call messages. |
| `maxContentLength` | `8192` | Maximum serialized length for each captured content attribute. |
| `inputMessagesMode` | `full` | Model input shape: `full` repeats the captured context on every span, `refs` publishes each message once and leaves `gen_ai.input.messages` off. See Message refs. |
| `maxSpansBetweenResyncs` | `16` | Chat spans without a checkpoint before a span carries the full ordered ref list again. Counted across the conversation, not per trace. `0` checkpoints only at session start. |
| `resyncOn` | `exportGap`, `unknownEvent` | Layer-2 checkpoint triggers: `userMessage`, `promptSections`, `toolSet`, `route`, `compaction`, `feedback`, `splice`, `seed`, `surfaceReplace`, `runtimeContext`, `turnRoot`, `exportGap`, `unknownEvent`. The structural Layer-1 checks are always on; the full list restores a checkpoint at every turn. |
| `refHashLength` | `12` | Hex characters of the truncated SHA-256 ref, 8 to 16. 12 is 48 bits. |
| `refEncoding` | `base64url` | `base64url` packs a full list (8 characters per 48-bit ref); `hex` emits a queryable string array. |
| `messageEntryMaxBytes` | `8192` | Per-entry cap applied before hashing, so a ref names exactly the published bytes. 64 to 65536. |
| `watermarkMaxEntries` | `4096` | Conversation watermark bound. The least recently named entry evicts, and an evicted ref republishes at its next namer: the recovery window for payloads a backend has expired. 64 to 65536. |
| `captureSystemPromptSections` | `true` | Publish per-section refs for the system prompt and for runtime-context snapshots. |
| `exportGapResyncs` | `true` | Force a resync after a counted export shortfall. |

Header values are passed through as configured; the plugin does not store credentials or resolve them from environment variables. A host integration can read credentials from its secret store and populate `headers` when it builds runtime config. Avoid committing real credentials in a persistent profile patch.

For gRPC, these headers are sent as request metadata. HTTP headers and gRPC metadata are configured independently for each destination. OTEL's standard `OTEL_EXPORTER_OTLP_*_ENDPOINT` and `*_PROTOCOL` variables do not select destinations; configure destinations in `endpoints`. `OTEL_SERVICE_NAME` continues to override `serviceName`. Standard exporter TLS environment settings may also be applied by the underlying exporters.

All content capture is opt-in. Captured strings redact common credential fields, bearer tokens, token-shaped keys, JWTs, and email addresses. Images and files are represented by their type only. Oversized values are truncated and marked. Tool results are not copied to tool spans.

## Trace scope

One turn is one trace. The trace opens on `turn/start`, when the user sends a message, and
closes on `turn/end`, when the agent gives the final response. A new user message opens a new
trace. Subagents are separate sessions, so each has its own trace, linked to the parent root.

A trace reconstructs the turn it covers: every payload born during the turn, user message,
tool results, and assistant outputs, rides its birth span. Content deduplication spans the
conversation: the publishing watermark never resets per trace, so each entry publishes once,
at its birth span, and prompt sections publish on the root of their first assembly. A new turn
is not automatically a checkpoint; it appends its own refs. The full context of a span
reconstructs from the pooled payloads of every trace in the conversation, and a checkpoint
span marks the complete context explicitly as an ordered ref list. See Reconstruction.

Spans use `invoke_agent` roots, `chat` children per model attempt, and `execute_tool` children correlated by tool call ID. `execute_tool` spans nest under the `invoke_agent` root, not under the `chat` span that requested the call, because the chat span closes when the model stream ends. Retries create separate chat spans. Child agent roots link to a known parent session span. Stream frames record first-token timing. Each destination has its own batch queue; a failed export to one endpoint does not interrupt DSH event handling or another endpoint's processor. Exporter and shutdown failures are contained.

## Message refs

With `inputMessagesMode` set to anything but `full`, the plugin stops repeating the whole
context on every model call. Each message becomes a short content hash, a span publishes
only content the conversation has not published before, and a **checkpoint** span (a
resync) carries the full ordered ref list so a consumer verifies its accumulated order.
The system prompt decomposes into one ref per prompt section, and a runtime-context
snapshot decomposes into its named sections.

### Refs and attributes

A ref is the truncated SHA-256 of the exact published bytes: after redaction, after the
per-entry cap. A resolved entry equals the bytes the ref names, byte for byte. Refs identify
content, not messages, so identical tool results and identical prompt sections share one entry.

| Attribute | Type | Content |
| --- | --- | --- |
| `dsh.resync.checkpoint` | boolean | `true` when this span is a checkpoint: it carries the authoritative full ordered ref list. Checkpoints do not restate published payloads. |
| `dsh.resync.reason` | string | Comma-separated causes: `session_start`, `watchdog`, `prefix_broken`, `user_message`, `prompt_sections`, `tool_set`, `route`, `compaction`, `feedback`, `splice`, `seed`, `surface_replace`, `runtime_context`, `turn_root`, `export_gap`, `unknown_event`. |
| `dsh.resync.index` | number | Checkpoint ordinal inside the conversation, so a consumer can tell a missing checkpoint from a late one. The counter does not reset per trace. |
| `dsh.refs.input.packed` | string | Full ordered ref list, base64url over 6 raw bytes per ref. Checkpoint spans only. |
| `dsh.refs.input.list` | string array | Input refs new to the conversation, on a delta span; the full list when `refEncoding: hex`. |
| `dsh.refs.output.list` | string array | Ref of the assistant message this span produced, so outputs append with the same mechanics. |
| `dsh.messages.entries` | JSON string | `{ "<ref>": <entry> }` map of entries new to the conversation watermark: payloads born on this span, and prompt-section entries born on a turn root. A map cannot be an OTel attribute value, so it is a JSON string. Prompt sections carry no attribute of their own: each publishes once under its own ref, and a section change rewrites the system message entry in history, so the prefix check republishes the ordered list on the span that sees the new bytes. |
| `dsh.context.root`, `dsh.context.prev_root` | string | Hash of the ordered ref list and its predecessor: an integrity check, a prefix cache key, and the consumer's drift detector. The chain spans the conversation, across trace boundaries. |
| `dsh.tools.root` | string | Hash over the visible tool schemas. |
| `dsh.resync.export_gap` | boolean | Set after a counted export shortfall; forces a checkpoint, and entries born since the last checkpoint rebirth on it. |
| `dsh.refs.algorithm`, `dsh.refs.encoding` | string | `sha256-<len>` on every span that publishes refs, and `base64url` or `hex` on the turn root, so refs are self-describing. |
| `dsh.refs.input.truncated`, `dsh.messages.truncated` | boolean | Explicit markings for the trimmed ref list and the trimmed map. `dsh.messages.truncated` is the map's completeness flag: a span's map carries every entry the span published, so the flag's absence means the map is complete. Refs naming older content resolve from the conversation pool, and the span claims no more than it delivers. |

Prompt-section entries carry `name`; a snapshot entry nests section refs, and the resolver
rejoins them with blank lines, exactly as DSH renders them.

### Resync triggers

Two layers. Layer 1 is structural and always on, so the chain never depends on knowing an
event name:

- `prefix_broken`: the previous span's ordered ref list must be a prefix of this span's list.
  A rewrite, prune, splice, seed, rewind, or reorder breaks the prefix, and the checkpoint
  lands on the span that detects it.
- `prompt_sections` and `tool_set`: the section-root and tool-root hashes change.

Layer 2 subscribes to events so a checkpoint lands on the earliest possible span. The default
keeps only the repairs Layer 1 cannot make alone: `exportGap`, where a counted export shortfall
forces a checkpoint and rebirths entries born since the last one, and `unknownEvent`, a
conservative checkpoint while the event catalog is behind. The full trigger list is the escape
hatch: enabling `userMessage` and the rest restores a checkpoint at every turn and the
self-contained-per-trace bytes. Layer-2 names otherwise cover a user message,
`system/message`, `developer/message` tool-registry blocks, compaction, feedback, inbox splice,
`session/end-seed`, `image/offload`, `request/header`, `request/context`, model and preset
selection, working directory, sandbox mode, approval policy, permission preset, plan mode,
goal and todo writes, and subagent catalog changes. An event type outside the DSH catalog, and
any `plugin:` record, marks the session dirty. A `system-prompt/change` on the Cordis context
marks every session dirty, so a section registration checkpoints on the next span.

### Reconstruction

`resolveMessages(spans)` in `src/resolve.ts` is the normative contract, mirrored by the Go
ingest. Feed it the spans of one conversation, across traces, queried by
`gen_ai.conversation.id`. Rules, in span order:

1. Merge every `dsh.messages.entries` map into one ref-keyed store.
2. On a `dsh.resync.checkpoint: true` span, adopt its full ordered list and discard accumulated state.
3. On a delta span, append its `dsh.refs.input.list` and the `dsh.refs.output.list` of the previous span.
4. Verify the accumulated list against `dsh.context.root`; a mismatch marks the span `partial`.
5. Dereference entries and nested `sections`; report a missing entry as `{ "unresolved": "<ref>" }`.

Repair ladder, cheapest first: the birth span in the pooled conversation, the rebirth of an
evicted entry at the next span that names it (the watermark LRU window), the session-log
pointer. A consumer that starts mid-conversation, with birth spans it has not pooled, reports
those entries `unresolved` until the pool covers them; that is the honest `partial`, not a
break. A single trace resolves the content born in its own turn; the context of that turn
resolves from the conversation.

### Measured cost

Measured on 8 real session logs, 3,363 chat spans, 80 turns, with the
plugin's own mapper, redaction, and caps. `DSH_OTEL_MEASURE_SESSIONS=1 npm test` re-derives
this table from `~/.dsh/sessions`.

| Shape | Bytes per span | Total | vs baseline | Damage from one dropped span |
| --- | --- | --- | --- | --- |
| Lossless full context, uncapped | 503 KB | 1,693 MB | +6,030% | 1 span |
| Baseline: full context capped at 8192 (the shipped default) | 8,192 | 27.55 MB | — | 1 span, over 98% of every capture destroyed |
| Refs, per-trace watermark, cadence 4 (the v0.3.0 ref default) | 3,425 | 11.52 MB | −58.2% | ≤4 spans, and detected |
| Refs, conversation watermark, checkpoint cadence 16 (the shipped ref default) | 2,834 | 9.53 MB | −65.4% | ≤16 spans to the next checkpoint; deltas rebirth on export gap, evicted entries rebirth at the LRU window |
| Refs, full list on every span of the trace | 5,210 | 17.52 MB | −36.4% | 1 span, lossless per entry |

Measured on 8 session logs, 3,363 chat spans, 80 turns.

Two facts the table fixes in place.

A dropped span is unrecoverable in every scheme. No span in the corpus is content-free, so each
span is the only carrier of its own assistant message and tool results. Checkpoints do not
save the dropped span; they bound how far the loss travels and make the break visible:
`dsh.context.root` mismatches mark the exact span `partial`, the damage is one contiguous
run that ends at the next checkpoint, and an export gap rebirths the entries born since the
last checkpoint.

The conversation watermark pays payload bytes once. A long conversation publishes its history
at the spans that created it, and a checkpoint marks the full context in refs alone. A trace
resolves its own turn; the context of a turn resolves from the pooled conversation, which is
the trade against the self-contained-per-trace shape v0.3.0 shipped.

Prompt sections are where the redundancy concentrates: ~9.8 KB per prompt, 24 sections, median
272 characters, 38 unique sections across all 8 sessions, and 19 KB of runtime-context
snapshots of which about 1 KB is unique. The conversation publishes them once, at the root of
the first assembly that names them.

### `gen_ai.input.messages` with refs

The refs mode writes no `gen_ai.input.messages`: it repeats nothing. `dsh.refs.input.list`,
`dsh.refs.input.packed`, and `dsh.messages.entries` carry the context, and a ref resolver
rebuilds the prompt from the conversation pool. Upstream types the attribute `any` and requires
an AnyValue conforming to `model/gen-ai/gen-ai-input-messages.json`, whose `ChatMessage` requires
`role` and `parts`, so a list of bare hashes in that attribute violates conformance. The refs
mode avoids the question: it leaves the attribute off. `gen_ai.input.messages_ref` already means
an absolute URI to external storage upstream, so a hash ref there is a DSH-local convention.
Vendor views show an empty prompt in the refs mode; a resolver rebuilds it.

### Refs are not redaction

A ref is a deterministic identifier over redacted text. A party holding the store and a known
corpus can confirm that a known text appears in a session, and the ref list reveals message
counts and ordering. Access-control the store. Redaction itself runs before hashing, so a
credential never enters an entry, a ref, or a digest, and two messages that differ only by a
secret share one ref.

### DSH version

Section refs and surface pointers need DSH `0.2.1-rc.2` or newer, for `system-prompt/assemble`,
`ContextSnapshotSection`, and `deriveMessages`. Without `@deepseek-ai/dsh-system-prompt`
resolvable in the profile, `captureSystemPromptSections` degrades to one ref for the whole
prompt and logs one warning.

## Migrating from a single endpoint

Replace top-level `endpoint`, `protocol`, and `exportTimeoutMs` settings with an `endpoints` list. Move the old endpoint and protocol values into one item and set its `timeoutMs` if needed. The previous OTEL endpoint and protocol variables no longer select the destination; use per-endpoint URLs and protocols in the profile. Replace each `headersEnv` entry with a `headers` map. Hosts that manage secrets should resolve them from secure storage and supply the header values in runtime config.

## Development

```sh
npm test                # unit and contract tests
npm run typecheck
npm run build
npm pack
DSH_OTEL_MEASURE_SESSIONS=1 npm test   # adds the real-corpus byte measurement
```

`test/resolve.test.ts` is the resolver contract: it drops spans from a recorded set and asserts
that the damage is contiguous, bounded by `maxSpansBetweenResyncs`, and never silent. A Go port
of the resolver in collector ingest is correct when it passes the same rules.
