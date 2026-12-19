---
"@sortedyuan/providers": minor
"@sortedyuan/config": minor
"@sortedyuan/maybecode": minor
---

Add `deepseek-responses` and `deepseek-messages` for DeepSeek and compatible gateways. The DeepSeek Chat preset now defaults to `deepseek-flash` and supports JSON objects and image tool results. Responses handles plaintext reasoning and sends the current `reasoning.summary` field for OpenAI summaries.

**Breaking TypeScript change:** When reading an `OpenAICompatibleMessage` with role `tool`, check `typeof message.content === "string"` before using string methods. Image-enabled dialects can return an array of content parts.
