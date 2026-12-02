# `@sortedyuan/providers/openai-compatible`

An OpenAI-compatible Chat Completions model adapter and shared protocol helpers.

An absent or empty `apiKey` omits the `Authorization` header for
`localhost`, `127.0.0.1`, or `[::1]`. Set `allowEmptyApiKey: true` for
another endpoint that intentionally accepts unauthenticated requests.

## Web search

`OpenAIChatCompletionsModel` accepts `webSearch` with `searchContextSize` and
`userLocation`, serialized as `web_search_options`. Enabling it requires the
exact model `gpt-5-search-api`; that model searches on every reply even when
options are omitted and rejects `webSearch: false`. Other models leave search
disabled by default. Streamed URL annotations become text `citations` with
UTF-16 ranges. Search call records are unavailable through this protocol;
usage is marked partial with `web-search-usage-unreported` for the search model.
Function calls preserve original arguments in `ToolCall.rawInput`. See
[configuration](../../../../docs/en/reference/configuration.md#server-search).

The package provides `OpenAIChatCompletionsModel` plus:

- May message and tool conversion;
- text/JSON and URL/base64 image input conversion;
- SSE parsing;
- reasoning and text stream aggregation;
- streamed function-call assembly;
- usage conversion and completion validation;
- detection of server errors reported inside an HTTP 200 stream.

A chunk with a top-level `error` field ends the stream immediately. The server
`message`, `type`, and `code` (string or numeric) are kept in the visible error
text, and an error shape without readable details produces an explicit
description instead of a silent completion. Earlier text and reasoning deltas
stay visible, but the stream never emits `response.completed`, and a following
`[DONE]` or `finish_reason` never turns the failure into a success.

`OpenAIChatCompletionsModel`, `DeepSeekModel`, `KimiModel` and `ZhipuModel` all extend
`OpenAICompatibleChatModel`. An `OpenAICompatibleDialect` describes each endpoint's
default base URL, output-limit field, tool-name and `[DONE]` requirements, structured
output support and request extensions. All of them report failures with
`OpenAICompatibleApiError` (HTTP status, `providerType`, `providerCode`,
`retryAfterMs`), `OpenAICompatibleProtocolError` and
`OpenAICompatibleFinishReasonError`. Each error's `provider` field names the
dialect, for example `"DeepSeek"`, and its `code` keeps the dialect prefix such as
`DEEPSEEK_API_ERROR`.

The `@sortedyuan/providers/openai-compatible/http` subpath exports `readSseData` and
`parseRetryAfterMs`, shared by the Anthropic, OpenAI Responses, and Chat
Completions adapters. SSE parsing uses `eventsource-parser` and accepts LF,
CRLF, and CR line endings, including a final event without a blank line at EOF.
The reader releases the response body when aborted or when iteration ends early.
`parseRetryAfterMs` accepts seconds (including decimals) or an HTTP date and
returns milliseconds; missing or unrecognized values return `undefined`.

Audio, file, and generic resource parts are rejected rather than silently
serialized. Accepting an image wire format does not imply that every model
behind an OpenAI-compatible endpoint has vision capability.

`OpenAIChatCompletionsModel` supports `ModelRequest.responseFormat` using
`{ type: "json" }` or `{ type: "jsonSchema", name, schema, strict? }`, serialized
as native `response_format`. Ajv checks schema configuration before sending
and validates final response content. Local validation supports draft-07 and
2020-12; provider-specific schema restrictions still apply. Intermediate
tool-call responses allow empty bodies.
Invalid final output throws `ModelResponseValidationError` with the completed
response's Usage receipt. Runtime and budget accounting retain the actual
usage while the response remains failed, and retry wrappers do not retry it.
