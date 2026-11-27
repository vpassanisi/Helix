# Attributes this plugin sets

This file lists every OpenTelemetry attribute the plugin writes, grouped by domain: the portable `gen_ai.*` names, the plugin's own `dsh.*` names, `error.type`, and the resource `service.name`. Source of truth: `src/index.ts`, `src/adapter.ts`, `src/privacy.ts`.

Total: 39 keys. 37 are span attributes, 1 is a resource attribute, 1 is a span-event attribute. Each entry gives the name, the type, and the spans that carry it.

The plugin writes three spans per turn:

- Turn root, named `invoke_agent <agentPreset>` or `invoke_agent`, the trace root. It links to the parent session's latest root when `session.header.parentSession` exists.
- Chat, named `chat <model>` or `chat`, a child of the turn root.
- Tool, named `execute_tool <tool name>`, a child of the turn root, not of the chat span that requested the call.

## `gen_ai.*` attributes

- `gen_ai.operation.name` (string): The operation the span covers. Always `invoke_agent` on the turn root, `chat` on a chat span, and `execute_tool` on a tool span.
- `gen_ai.conversation.id` (string): The DSH session id. Set always, on all three span kinds.
- `gen_ai.agent.id` (string): The DSH session id, used as the agent identity. Turn root only.
- `gen_ai.agent.name` (string): The agent preset from `session.header.agentPreset`. Turn root, only when a preset is present.
- `gen_ai.provider.name` (string): Provider from `agent.options`, `request/header`, or `request/context`. Chat span, only when known.
- `gen_ai.request.model` (string): Model from the same sources. Chat span, only when known.
- `gen_ai.response.model` (string): `data.message.source.model`. Chat span, only when present.
- `gen_ai.response.finish_reasons` (string array): On a chat span, one item, `tool_calls`, `max_tokens`, `cancelled`, or the raw provider `reason.kind`, set when the stream carries a finish record or the stream was interrupted. On the turn root, `cancelled` for `aborted`, `interrupted` for `interrupted`, and `max_tokens` for `max-tokens`, set on `turn/end` only for those reasons.
- `gen_ai.usage.input_tokens` (number): `inputTokens + cacheReadTokens + cacheWriteTokens`. Chat span, when usage is present. DSH reports disjoint buckets, and the plugin folds them in to match OTel GenAI, where the cache buckets are subsets of the prompt total.
- `gen_ai.usage.output_tokens` (number): `data.usage.outputTokens`. Chat span, when usage is present.
- `gen_ai.usage.total_tokens` (number): The sum of the two above when a cache bucket exists, else `data.usage.totalTokens`. Chat span, only when the value is defined.
- `gen_ai.usage.cache_read.input_tokens` (number): `cacheReadTokens`. Chat span, only when defined.
- `gen_ai.usage.cache_creation.input_tokens` (number): `cacheWriteTokens`. Chat span, only when defined. The registry name is used, not the OpenInference spelling `cache_write`, which Phoenix drops.
- `gen_ai.usage.reasoning.output_tokens` (number): `reasoningTokens`, a subset of output tokens. Chat span, only when defined.
- `gen_ai.input.messages` (JSON string): The model input. Chat span, when `capturePrompts: true` and `inputMessagesMode: full`. `full` sets the full redacted message list, capped at `maxContentLength`. The refs mode leaves the attribute off, and `dsh.refs.input.*` carries the context.
- `gen_ai.output.messages` (JSON string): The redacted, capped assistant message. Chat span, when `captureResponses: true` and the message has content, and the attempt did not fail.
- `gen_ai.tool.name` (string): The tool name. Tool span, set always.
- `gen_ai.tool.call.id` (string): `data.callId`, the id that pairs this span with its result. Tool span, set always.
- `gen_ai.tool.call.arguments` (JSON string): The redacted, capped arguments. Tool span, only when `captureToolArguments: true`, and malformed arguments are kept as a redacted string.

## `dsh.*` attributes

The ref attributes are gated by `capturePrompts: true` and `inputMessagesMode: refs`. They are written on chat spans in `publishInputRefs` (`src/adapter.ts:751`) and on turn roots in `publishSectionRefs`.

- `dsh.turn` (number): The turn number. Turn root and tool span always, chat span when known.
- `dsh.step` (number): The step number. Tool span always, chat span when known.
- `dsh.refs.algorithm` (string): `sha256-<refHashLength>`, so a ref is self-describing. Every span that publishes refs, and the turn root when it publishes section entries.
- `dsh.refs.encoding` (string): `base64url` or `hex`. Turn root only, set at span creation, so one span per trace names the encoding.
- `dsh.refs.input.packed` (string): The full ordered ref list as base64url over `refHashLength / 2` raw bytes per ref, 8 characters per ref against 15 JSON bytes. `unpackRefs` is the exact inverse. Checkpoint span, in `base64url` mode, when every ref is the standard width and the packed string fits `maxContentLength`.
- `dsh.refs.input.list` (string array): Input refs new to the conversation on a delta span, or the full list trimmed from the head on a checkpoint span in `hex` mode or when packing was not used. Set when the list is not empty.
- `dsh.refs.input.truncated` (boolean): `true` when head-trimming dropped refs.
- `dsh.refs.output.list` (string array): The ref of the assistant message this span produced, so outputs append with the same mechanics. Chat span, when the span has an output message.
- `dsh.messages.entries` (JSON string): `{ "<ref>": <entry> }` map of entries published on this span. A map cannot be an OTel attribute value, so it is a JSON string. Set when the map is not empty, on chat spans and turn roots.
- `dsh.messages.truncated` (boolean): `true` when `maxContentLength` dropped entries from that map. Its absence means the span's map carries every entry the span published, and `resolve.ts` reads it as the span's completeness flag.
- `dsh.context.root` (string): Hash of the full ordered input ref list. Every span that publishes refs. A consumer compares it against its own accumulation, which is the only way to tell a complete history from a silently truncated one.
- `dsh.context.prev_root` (string): The previous span's `dsh.context.root`. Set after the first span of the conversation, so the chain is verifiable without span ordering.
- `dsh.resync.checkpoint` (boolean): `true` means a checkpoint that carries the full ordered list, `false` means a delta. Every span that publishes refs, including a retry at a settled step, and its absence marks a span that carries no ref data at all.
- `dsh.resync.reason` (string): Comma-separated causes: `session_start`, `watchdog`, `prefix_broken`, `user_message`, `prompt_sections`, `tool_set`, `route`, `compaction`, `feedback`, `splice`, `seed`, `surface_replace`, `runtime_context`, `turn_root`, `export_gap`, `unknown_event`. Checkpoint spans only.
- `dsh.resync.index` (number): The checkpoint ordinal in the conversation, which does not reset per trace. Checkpoint spans only, so a consumer can tell a missing checkpoint from a late one.
- `dsh.resync.export_gap` (boolean): `true` on a checkpoint span whose cause list includes an export gap. Entries born since the last checkpoint rebirth on it.
- `dsh.tools.root` (string): Hash over the sorted visible tool names, so tool-set drift is checkable. Chat span, when an assembly was observed.
- `dsh.stream.first_chunk_ms` (number): Milliseconds from span start to the first token-bearing chunk, floored at 0. The only attribute of the `gen_ai.stream.first_chunk` span event, set once per chat span on the first `text-delta`, `reasoning-delta`, or non-empty `tool-call-delta` chunk.

Prompt sections carry no attribute. Gated by `capturePrompts: true` **and** `captureSystemPromptSections: true` **and** the host delivering an assembly, each section publishes once as its own entry in `dsh.messages.entries`, keyed by its ref, at the turn root that first names it. A section change rewrites the system message entry in history, that entry's ref moves, and the prefix check republishes the ordered list on the span that sees the new bytes, the same path any content change takes.

Entry shape for one `dsh.messages.entries` value: `{ role, content, id?, name?, sections?, truncated? }`. `name` marks a prompt-section entry. `sections` lists nested `{ name, ref }` pairs for a runtime-context snapshot. `truncated` is `true` when `messageEntryMaxBytes` shortened that entry.

## `error.type` attribute

- `error.type` (string): The failure class. On the turn root, `reason.error.code`, else `reason.error.name`, else `turn_error`, set on `turn/end` with `reason.kind === 'error'`. On a chat span, `cancelled` when cancelled, else the failure code, name, or `model_attempt_failed`, set on a failed `assistant/attempt`, and also `cancelled` on `assistant/message` with `data.interrupted === true`. On a tool span, `data.error.code`, else `tool_error`, and `cancelled` when the span closes because the step, turn, or session ended first. The span status is set to ERROR, except for a cancel on a chat span.

## `service.name` resource attribute

- `service.name` (string): The service this trace belongs to. `OTEL_SERVICE_NAME`, else the config `serviceName`, else `dsh`. Set once on the `TracerProvider` resource in `src/index.ts:117`.

The instrumentation scope is the tracer name `dsh-otel-plugin` at version `0.5.0` (`src/index.ts:120`). It is not an attribute.

## What redaction does to content attributes

`src/privacy.ts` redacts strings before capture, and redaction runs before hashing. A ref therefore names redacted bytes.

- `Authorization: Bearer …`, and `bearer <token>` in text: `[REDACTED]`
- Assignments to `api_key`, `access_token`, `refresh_token`, `auth`/`authorization`, `password`, `passwd`, `secret`, `client_secret`: the value becomes `"[REDACTED]"`
- Object properties with one of those names: `[REDACTED]`
- JWT-shaped tokens: `[REDACTED_TOKEN]`
- Values matching `sk-`, `rk-`, `pk-`, `ghp-`, `github_pat-`, `AKIA-` prefixes: `[REDACTED_KEY]`
- Email addresses: `[REDACTED_EMAIL]`
- Tool-call arguments inside captured messages: `[REDACTED]` when `captureToolArguments` is off
- Content over `maxContentLength`: `{"truncated":true,"preview":"…"}`, then `{"truncated":true}`

Redaction is not a privacy guarantee. It does not remove names, file paths, URLs, or source code.

## Configuration that controls what appears

| Config key | Default | Gates |
|---|---|---|
| `enabled` | `false` | All telemetry |
| `endpoints` | `[]` | All telemetry; an empty list installs nothing |
| `serviceName` | `dsh` | `service.name` |
| `capturePrompts` | `false` | `gen_ai.input.messages`, every `dsh.*` ref attribute, prompt-section attributes |
| `captureResponses` | `false` | `gen_ai.output.messages` |
| `captureToolArguments` | `false` | `gen_ai.tool.call.arguments` |
| `maxContentLength` | `8192` | Truncation of content attributes, of `dsh.messages.entries`, and of `dsh.refs.input.packed` |
| `inputMessagesMode` | `full` | `full` sets `gen_ai.input.messages` on every span; `refs` leaves it off and writes the ref attributes |
| `maxSpansBetweenResyncs` | `16` | `watchdog` in `dsh.resync.reason` |
| `resyncOn` | `['exportGap', 'unknownEvent']` | Which causes appear in `dsh.resync.reason` |
| `refHashLength` | `12` | Ref width, packed ref width, `dsh.refs.algorithm` |
| `refEncoding` | `base64url` | `dsh.refs.encoding`, and whether `dsh.refs.input.packed` is used |
| `messageEntryMaxBytes` | `8192` | The `truncated` flag inside a `dsh.messages.entries` entry |
| `watermarkMaxEntries` | `4096` | When an entry republishes on a later span |
| `captureSystemPromptSections` | `true` | Section entries inside `dsh.messages.entries`, and `dsh.tools.root` |
| `exportGapResyncs` | `true` | `dsh.resync.export_gap` and the `export_gap` resync reason |
