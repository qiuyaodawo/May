# `@sortedyuan/providers/deepseek`

Select a protocol with the adapter ID. Each class streams responses and accepts
an optional `baseURL` for a compatible relay. The Flash model ID is `deepseek-flash`.

| Adapter              | TypeScript class         | Default endpoint                                 |
| -------------------- | ------------------------ | ------------------------------------------------ |
| `deepseek-chat`      | `DeepSeekModel`          | `https://api.deepseek.com/chat/completions`      |
| `deepseek-responses` | `DeepSeekResponsesModel` | `https://api.deepseek.com/responses`             |
| `deepseek-messages`  | `DeepSeekMessagesModel`  | `https://api.deepseek.com/anthropic/v1/messages` |

Chat supports JSON objects. Responses also supports JSON Schema and preserves
plaintext reasoning items across function calls without storing server state.
Messages uses `thinking` (`enabled` or `disabled`) and `reasoningEffort` without a
token budget. For Responses, set `reasoningEffort` to `none` to disable thinking.
Responses and Messages use the shared protocol error classes.

## Host web search

All three adapters reject `webSearch`, including `false`, with
`ProviderConfigurationError`. To search, create a `web_search` tool with
`createDeepSeekSearchBackend` and `createWebSearchTool` from
`@sortedyuan/coding-tools`, then register it with the runtime. The backend
calls `/v1/tools/search` using the configured API key and base URL; successful
requests contribute `web-search` usage. MaybeCode configures this through
`apps.maybecode.webSearch.hostTool: { backend: "deepseek", provider: "deepseek" }`.
Host search passes through tool permissions. See
[configuration](../../../../docs/en/reference/configuration.md#maybecode-search-and-language-servers).

```ts
import { May, InMemoryContext } from "@sortedyuan/may/core";
import { DeepSeekModel } from "@sortedyuan/providers/deepseek";

const may = new May({
  model: new DeepSeekModel({
    apiKey: process.env.DEEPSEEK_API_KEY!,
    model: "deepseek-flash",
    maxTokens: 4096,
  }),
  context: new InMemoryContext(),
});
```

The Chat adapter uses DeepSeek's streaming Chat Completions endpoint and preserves
`reasoning_content` across tool-call turns. It is built on
`OpenAICompatibleChatModel` and reports failures with the shared
[OpenAI-compatible errors](../openai-compatible/README.md) whose `provider` is
`"DeepSeek"`.

## Live integration test

The regular test suite is fully offline. To run the opt-in test against the
real API, fill in `~/.may/config.json` and run:

```sh
pnpm test:integration:deepseek
```

Expected configuration:

```json
{
  "providers": {
    "deepseek": {
      "adapter": "deepseek-chat",
      "apiKey": "",
      "baseURL": "https://api.deepseek.com"
    }
  },
  "models": {
    "deepseek": {
      "provider": "deepseek",
      "model": "deepseek-flash"
    }
  },
  "defaultModel": "deepseek"
}
```

Do not commit this file or print its contents in logs.

See the [DeepSeek API documentation](https://api-docs.deepseek.com/zh-cn/).
