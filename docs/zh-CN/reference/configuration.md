# May 配置参考

[English](../../en/reference/configuration.md) | **简体中文**

May 默认读取 `~/.may/config.json`，分别保存命名 Provider 连接、模型配置和应用设置。
配置读取、默认模型更新与 MaybeClaw 鉴权设置更新会先通过 `resolveMayConfigTargetPath(path)`
解析符号链接和别名目录对应的规范目标文件，再通过 `<target-path>.access`
及 `<target-path>.access.gate` 协调本机不同进程的文件访问。首次访问创建这两个
空文件，需要目录写入权限。请将它们与配置文件一起保留。在使用只读配置目录之前，
使用具有目录写入权限的进程调用一次 `loadMayConfig({ path })`；后续读取只需要
配置文件及两个 access 文件的读取权限。
共享同一个配置的所有进程需要一起升级。

`createMayConfig(path, value, { signal? })` 校验并创建新配置，同时创建缺失的父目录。
它使用独占文件访问，将已经同步写入的临时文件通过 hard link 发布到尚未存在的目标。
已有文件和符号链接保持原状，成功或失败后清理临时文件。发布前收到取消信号时，目标
保持不存在；已经发布完成的配置继续保留。存储位置需要支持 hard link。
MaybeCode 在[首次启动配置](../guides/maybecode.md#首次启动配置)中使用该操作。

本文用于查询字段与默认值。应用启动及操作见[MaybeCode](../guides/maybecode.md)和
[MaybeClaw](../guides/maybeclaw.md)。

[`packages/config/may-config.schema.json`](../../../packages/config/may-config.schema.json)
（导出为 `@sortedyuan/config/schema`）描述 `providers`、`models` 和 `defaultModel`。
每个应用持有自己 `apps.<id>` 部分的 schema，并在启动时校验；取值无效时报告带有字段路径的
`MayConfigValidationError`。为了在编辑器中补全整个文件，请把文件关联到使用它的应用的组合 schema：

| 应用      | Schema                                                                                      |
| --------- | ------------------------------------------------------------------------------------------- |
| MaybeCode | `@sortedyuan/maybecode/config/schema`（`apps/maybecode/dist/maybecode-config.schema.json`） |
| MaybeClaw | `apps/maybeclaw/dist/maybeclaw-config.schema.json`                                          |

例如，仓库位于 `E:/code/May` 并已运行 `pnpm build` 时，可以使用以下配置：

```json
{
  "$schema": "file:///E:/code/May/apps/maybecode/dist/maybecode-config.schema.json",
  "providers": {},
  "models": {}
}
```

具体文件 URL 取决于仓库位置。也可以在编辑器的工作区设置中把
`~/.may/config.json` 映射到 schema。应用通过 `@sortedyuan/config` 的
`createApplicationConfigSchema(id, section, title)` 生成组合 schema，并通过
`createApplicationConfigValidator(id, section)` 校验自己的部分。

## 服务端搜索

将 `providers.<name>.options.webSearch` 或 `models.<name>.options.webSearch`
设置为对象，即授权服务端搜索。省略时关闭；`{}` 使用 adapter 默认值启用，
智谱需要提供 `searchEngine`。模型配置整体替换 Provider 配置；`false` 关闭搜索。

| Adapter                   | `webSearch` 字段                                                                                                                                                                                   |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `anthropic-messages`      | `version`（默认 `web_search_20250305`，也支持 `web_search_20260209`、`web_search_20260318`）、`maxUses`、`allowedDomains`、`blockedDomains`、`userLocation`、`allowedCallers`、`responseInclusion` |
| `openai-responses`        | `allowedDomains`、`blockedDomains`、`userLocation`、`searchContextSize`                                                                                                                            |
| `openai-chat-completions` | `userLocation`、`searchContextSize`；要求使用 `gpt-5-search-api`                                                                                                                                   |
| `google-gemini`           | `timeRange: { startTime, endTime }`、`searchTypes: ["web", "image"]`                                                                                                                               |
| `zhipu-chat`              | 必填 `searchEngine`，可选 `count`、`domainFilter`、`recencyFilter`、`contentSize`、`searchPrompt`                                                                                                  |

`userLocation` 接受非空的 `city`、`region`、`country`、`timezone` 字段，至少提供一个。
`searchContextSize` 接受 `low`、`medium`、`high`。两种域名列表互斥。
Anthropic 的 `responseInclusion` 接受 `full`、`none`，要求
`version: "web_search_20260318"`；`allowedCallers` 接受 `direct` 和
`code_execution_20260120`。较新的搜索版本可以调用服务端 code execution。
客户端 function 名称为 `web_search` 时，与 Anthropic 服务端搜索冲突，抛出 `TypeError`。

Gemini 要求同时提供两个时间端点，并按照时间顺序排列。智谱搜索引擎接受
`search_std`、`search_pro`、`search_pro_sogou`、`search_pro_quark`；
`recencyFilter` 接受 `oneDay`、`oneWeek`、`oneMonth`、`oneYear`、`noLimit`，
`contentSize` 接受 `medium`、`high`。无效组合抛出 `ProviderConfigurationError`。
三个 DeepSeek 适配器和 `kimi-chat` 拒绝 `webSearch`，包括 `false`；这些 adapter 使用宿主搜索工具。

能力字段为 `serverTools.webSearch`、`serverTools.webSearchWithFunctions` 和
`serverTools.alwaysSearches`。请求校验按照 `unknownCapabilityPolicy` 检查搜索能力及其与
function 同时使用的能力。Anthropic 能力发现读取 Provider 的搜索能力。
`gpt-5-search-api` 每次回复都会搜索，省略搜索选项时同样如此。

## MaybeCode 搜索与语言服务器

`apps.maybecode.webSearch: false` 关闭宿主搜索，并为接受该选项的 adapter 覆盖服务端搜索配置。
此时选择每次回复都会搜索的模型将失败。其他情况下，通过 `webSearch.hostTool` 配置
`backend`（`deepseek`、`zhipu`、`kimi-formula`）和 `provider`（`providers` 中的名称）。
智谱还需要 `searchEngine`。凭据和 `baseURL` 使用该 Provider 的配置；
Provider 不存在或缺少凭据时，配置加载失败。`webSearch.maxResults` 默认 10，
DeepSeek 和智谱工具的上限为 50。

```json
{
  "apps": {
    "maybecode": {
      "webSearch": {
        "hostTool": { "backend": "deepseek", "provider": "deepseek" },
        "maxResults": 10
      },
      "lsp": {
        "servers": { "typescript": {}, "python": {} },
        "editDiagnostics": true,
        "diagnosticSeverities": ["error", "warning"],
        "startTimeoutMs": 60000,
        "requestTimeoutMs": 15000,
        "diagnosticsTimeoutMs": 3000
      }
    }
  }
}
```

每次 Run 开始时，已启用的服务端搜索优先于配置的宿主工具。
Kimi Formula 宿主工具仅供 `kimi-chat` 使用。`/model` 显示搜索状态。
宿主搜索经过工具审批，并计入用量。

省略 `lsp` 或设置为 `false` 时关闭 LSP。列出服务器即授权其进程执行项目程序。
内置预设为 `typescript`、`python`、`rust`、`go`，服务器按需启动。
每个 `servers.<id>` 接受 `command`、`args`、`languages`（languageId 到扩展名数组）、
`settings`、`initializationOptions`、`env`。可以覆盖预设字段。
自定义 id 必须提供 `command` 和 `languages`；扩展名重复时加载失败。
`editDiagnostics` 默认为 true。其他管理器限制为
`shutdownTimeoutMs: 5000`、`maxFileBytes: 1048576`、`maxResults: 200`、
`maxHoverChars: 8000`、`maxEditDiagnostics: 20`、`maxDiagnostics: 200`、`maxServers: 4`。
输入、诊断状态、重命名恢复和服务器安装见 [LSP 工具](../../../packages/tools/lsp/README.zh-CN.md)。

库的执行环境选项 `cacheDirectory` 提供可写的服务器存储目录；`cachePath` 提供环境中的路径，
容器中为 `/may-cache`。`toEnvironmentPath` 和 `toHostPath` 转换工作区路径，
`spawn(..., { stdin: "pipe" })` 启用 stdio 协议通信。MaybeCode 在数据目录下为每个工作区创建缓存。
容器镜像必须包含配置的服务器及其运行环境；工作区 npm 服务器使用镜像中的 `node`。
容器网络保持 `none`。Go 模块、Cargo 依赖和 Rust 源码需要预先准备在工作区或镜像中。
基于缓存目录的 `HOME`、`XDG_CACHE_HOME`、`GOCACHE` 与
`GOFLAGS=-mod=readonly`、`GOPROXY=off`、`CARGO_NET_OFFLINE=true` 同时设置。

## 顶层字段

| 字段           | 必需 | 说明                                                        |
| -------------- | ---- | ----------------------------------------------------------- |
| `providers`    | 是   | 命名连接，包含 Adapter、凭据、端点和共享选项。              |
| `models`       | 否   | 供 MaybeCode `/model` 等模型选择器展示的命名配置。          |
| `defaultModel` | 否   | 未明确指定模型时选用的配置；MaybeCode `/model` 可以更新它。 |
| `apps`         | 否   | 应用自有设置。                                              |

Provider 字段包括 `adapter`、`apiKey`、`apiKeyEnv`、`baseURL` 和 `options`。
不要同时设置 `apiKey` 与 `apiKeyEnv`。Model 字段包括 `provider`、可选
`adapter`、`model`、`contextWindowTokens`、`maxOutputTokens`、`options`
和 `capabilities`。

模型省略 `adapter` 时继承对应 Provider 连接的 Adapter。Provider 与模型的
`options` 执行浅层合并，模型配置的值优先。

通过 `apiKeyEnv` 引用启动进程的环境变量：

```json
{
  "providers": {
    "cliproxy": {
      "adapter": "openai-responses",
      "apiKeyEnv": "CLIPROXY_API_KEY",
      "baseURL": "http://127.0.0.1:8317/v1",
      "options": { "store": false }
    }
  },
  "models": {
    "cliproxy-high": {
      "provider": "cliproxy",
      "model": "model-id-from-v1-models",
      "options": { "reasoningEffort": "high" }
    }
  },
  "defaultModel": "cliproxy-high"
}
```

MaybeCode 的模型选择器可以持久化新的 `defaultModel`。它会重新读取并校验当前文件，
只更新该顶层字段，再原子替换文件。设置默认值不会自动切换活动模型，除非使用
`/model <profile-prefix> --default`。

## 内置 Adapter 选项

`options` 由 Adapter 定义，内置注册表识别以下选项：

| Adapter                   | 选项                                                                                                                       |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `openai-responses`        | `maxOutputTokens`、`reasoningEffort`、`reasoningSummary`、`serverCompactThreshold`、`store`、`responseFormat`、`webSearch` |
| `openai-chat-completions` | `maxOutputTokens`、`reasoningEffort`、`store`、`responseFormat`、`webSearch`                                               |
| `deepseek-chat`           | `thinking`、`reasoningEffort`、`maxTokens`、`responseFormat`                                                               |
| `deepseek-responses`      | `reasoningEffort`、`maxOutputTokens`、`responseFormat`                                                                     |
| `deepseek-messages`       | `thinking`、`reasoningEffort`、`maxTokens`、`apiVersion`                                                                   |
| `zhipu-chat`              | `thinking`、`clearThinking`、`reasoningEffort`、`maxTokens`、`webSearch`                                                   |
| `kimi-chat`               | `thinking`、`reasoningEffort`、`maxTokens`                                                                                 |
| `anthropic-messages`      | `thinking`、`reasoningEffort`、`maxTokens`、`apiVersion`、`promptCaching`、`webSearch`                                     |
| `google-gemini`           | `maxOutputTokens`、`reasoningEffort`、`thinkingBudget`、`includeThoughts`、`responseFormat`、`webSearch`                   |

DeepSeek Chat 和 Responses 默认使用 `https://api.deepseek.com`，Messages 默认使用
`https://api.deepseek.com/anthropic`。接入中转站时可以覆盖 `baseURL`。May 分别追加
`/chat/completions`、`/responses` 或 `/v1/messages`。Flash 使用模型名 `deepseek-flash`。
Chat 和 Messages 的 `thinking` 可设为 `enabled` 或 `disabled`。Responses 使用
`reasoningEffort: "none"` 关闭思考。开启时可选 `low`、`high`、`max`。Responses
由客户端回传历史输出，不提供服务端压缩。参阅 [DeepSeek 适配器](../../../packages/providers/docs/deepseek/README.md)。

`google-gemini` 的 `baseURL` 包含 API 版本，默认使用
`https://generativelanguage.googleapis.com/v1beta`。兼容服务可以使用
`http://localhost:7861/antigravity/v1`。请求通过 `x-goog-api-key` 认证，路径追加
`/models/{model}:streamGenerateContent?alt=sse`。`reasoningEffort` 对应
`thinkingConfig.thinkingLevel`；`thinkingBudget` 接受大于等于 `-1` 的整数。
effort 与 budget 互斥。`includeThoughts` 为可选布尔值，省略思考选项时使用服务端及
模型的默认行为。通过模型名称选择 effort 的服务可以使用 `gemini-3.8-flash-high`
等名称，无需另外配置 effort。参阅 [Gemini adapter](../../../packages/providers/docs/gemini/README.md)。

常见标量：

- `reasoningEffort` 是非空且由模型定义的字符串。Adapter 序列化所选值，模型能力
  元数据决定 MaybeCode 显示的选项。增强型兼容 Provider 可以通过元数据提供新的等级。
- OpenAI `reasoningSummary`：`auto`、`concise` 或 `detailed`。
- token 限制和 `serverCompactThreshold` 必须为正整数。
- 所有内置 Adapter 接受 `unknownCapabilityPolicy`：`allow`（默认）或
  `require-known`，用于决定请求所需能力未知时的处理方式。

Adapter 在创建模型时校验选项结构，具体模型支持的 reasoning 值通过能力元数据确定。

## 模型能力

May 分别处理模型能力与 Adapter 协议级选项校验。模型能力按以下优先级解析：

1. 模型配置中明确设置的 `capabilities`；
2. Provider 的模型端点，见下文；
3. May 内置目录提供模型限制、视觉和工具能力，推理档位没有内置兜底；
4. 无可靠来源时为 `unknown`。

每个内置 Adapter 都会请求模型端点。地址使用配置的 `baseURL`；没有设置 `baseURL` 时，
使用该 Adapter 默认的服务地址：

| Adapter                                                                                                         | 请求                                      | 认证                               |
| --------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ---------------------------------- |
| `openai-responses`、`openai-chat-completions`、`deepseek-chat`、`deepseek-responses`、`kimi-chat`、`zhipu-chat` | `GET {baseURL}/models?client_version=may` | `Authorization: Bearer`            |
| `anthropic-messages`、`deepseek-messages`                                                                       | `GET {baseURL}/v1/models?limit=1000`      | `x-api-key` 和 `anthropic-version` |
| `google-gemini`                                                                                                 | `GET {baseURL}/models/{model}`            | `x-goog-api-key`                   |

模型列表按 `slug` 匹配 `models[]` 中的条目（CLIProxyAPI 的 Codex 目录），或者按 `id`
匹配 `data[]` 中的条目。May 从匹配条目的 `supported_reasoning_levels`、`reasoning_levels`、`effort.supported_levels`
或 OpenRouter 的 `reasoning.supported_efforts` 读取推理档位。默认值字段为
`default_reasoning_level`、`effort.default_level` 和 `reasoning.default_effort`。
显式返回 `thinking: false` 或 `reasoning: false` 表示不支持推理档位。

许多模型端点只标识模型。能力记录包含经过内容限制的发现诊断，
缓存限制数量与有效时间，并支持明确刷新。未知字段保持 `unknown`。

可以将以下 `models` 片段合并到已有配置，覆盖缺失的能力元数据。
`private-endpoint` 需要指向已有 Provider 连接：

```json
{
  "models": {
    "private-model": {
      "provider": "private-endpoint",
      "model": "private-reasoner",
      "capabilities": {
        "reasoning": {
          "efforts": ["low", "medium", "high"],
          "defaultEffort": "medium"
        }
      }
    },
    "non-reasoning-model": {
      "provider": "private-endpoint",
      "model": "private-chat",
      "capabilities": { "reasoning": false }
    }
  }
}
```

`defaultEffort` 必须属于 `efforts`。明确覆盖具有最高优先级。

### 能力字段声明

模型配置和 Provider 连接的 `capabilities` 都可以声明独立的 `fields`。
模型字段覆盖模型元数据，Provider 字段限制当前连接。有效能力同时考虑
模型、Adapter 和连接。明确的 `false` 表示不支持，任何层级明确不支持时，请求会在
发送之前被拒绝。省略的连接字段不增加限制。

```json
{
  "capabilities": {
    "fields": {
      "input.text": true,
      "input.image": true,
      "input.image.sources": ["url", "base64"],
      "maxImages": 4,
      "maxAttachmentBytes": 10485760,
      "structuredOutput.jsonSchema": true,
      "structuredOutput.schemaDialects": ["draft-07"],
      "structuredOutput.schemaConstraint": { "type": "object" }
    }
  },
  "options": {
    "unknownCapabilityPolicy": "require-known",
    "responseFormat": {
      "type": "jsonSchema",
      "name": "answer",
      "strict": true,
      "schema": {
        "type": "object",
        "properties": { "answer": { "type": "string" } },
        "required": ["answer"],
        "additionalProperties": false
      }
    }
  }
}
```

这个对象属于模型的部分配置。`unknownCapabilityPolicy` 默认使用
`allow`；`require-known` 拒绝未知的请求要求。输入来源、附件大小和 MIME 限制
分别检查；外部附件信息需要由宿主提供。`options.responseFormat` 为 OpenAI
Responses、Chat Completions 和 DeepSeek Responses 配置默认请求格式。DeepSeek Chat
仅支持 `json`。其余三者支持 `json` 和
`jsonSchema`；后者包含 `name`、`schema` 与可选的 `strict`。JSON Schema 使用
Ajv 验证 draft-07 和 2020-12，最终响应也需要通过验证。工具调用的中间响应允许
空正文。`structuredOutput.schemaConstraint` 可以声明 Provider 支持的 Schema
范围。

其他字段包含 `input.audio`、`input.file`、`input.resource`、
`input.audio.sources`、`input.file.sources`、`output.text`、`output.image`、
`output.audio`、`tools`、`tools.maxCalls`、`structuredOutput.json`、
`structuredOutput.schemaDialects`、`contextWindowTokens`、`maxOutputTokens`、
`maxAttachments`、`fileTypes`、`parameters`、`contextCompaction` 和
`reasoning.modes`。数字使用
正整数上限，数组保存允许的值，`parameters` 和
`structuredOutput.schemaConstraint` 使用同步 JSON Schema。`tools.maxCalls`
限制单次模型响应的工具调用数量。公共 API 还提供来源、各个层级的声明、记录版本
和时间、指定字段刷新与有数量限制的请求验证记录。全部 Adapter 支持
`unknownCapabilityPolicy`。使用 `require-known` 时，非空 Provider 参数需要
已知的 `parameters` 范围。`reasoning.modes` 保存允许的 `effort`、`budget`、
`adaptive`、`thinking` 或 `summary` 模式。Context 校验计算输入 token 估计与
请求的输出 token 预留量；缺少估计或预留量时报告 `unknown`。原生 Context
压缩在执行前检查压缩能力和输入支持。验证记录区分 `request-accepted`、
`response-validated` 和 `failed`，保存媒体数量、来源形式与已观测的字节范围，
不会保存正文。

### 模型目录元数据

MaybeCode 在首次创建 Context 预算和切换配置时，先解析所选内置模型的能力。显式指定的 `contextBudget` 优先。首次查询每个接口最多等待 10 秒。查询失败时，仍可使用本地声明和内置默认值。刷新目录会更新后续请求校验和费用估算，已创建的 Context 预算保持不变。

| 目录数据                                                                                                          | May 如何使用                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `context_window`、`context_length`、`max_input_tokens`、`max_output_tokens`、`top_provider.max_completion_tokens` | `contextWindowTokens`、`maxInputTokens` 和 `maxOutputTokens` 用于计算 Context 预算和压缩阈值。Gemini 的 `inputTokenLimit` 和 `outputTokenLimit` 分别限制输入和输出。                                                                                |
| `input_modalities`、`output_modalities`、`modalities`、`architecture`                                             | `inputModalities` 和 `outputModalities` 保留目录中的模态名称。各项 `input.*` 和 `output.*` 能力还受 Adapter 和连接限制。文件仅支持 PDF 时，MIME 类型限于 `application/pdf`。                                                                        |
| `tool_call`、`supported_parameters`                                                                               | 显式工具开关优先。参数列表中的 `tools`、`response_format`、`structured_outputs` 分别表示支持工具、JSON 和 JSON Schema。仅支持 JSON 无法保证严格遵循 Schema。`supportedParameters` 供查阅，可能不完整。校验参数范围仍使用 `parameters` 中的 Schema。 |
| `reasoning`                                                                                                       | `reasoning.mandatory`、`reasoning.defaultEnabled`、`reasoning.persistent` 和 `reasoning.supportsMaxTokens` 记录服务明确返回的开关。请求前校验会拒绝关闭强制推理，也会拒绝设置服务明确不支持的推理预算。                                             |
| `service_tiers`、`native_endpoints`、`api_capabilities`                                                           | `serviceTiers`、`nativeEndpoints` 和 `nativeProtocols` 分别列出服务等级 ID、接口路径和协议名称。May 保持原有 Adapter 和服务配置。                                                                                                                   |
| `pricing`                                                                                                         | `ModelCapabilities.tokenPrices` 保存目录报价，Web UI 显示基础单价。优先级与阶梯计价见[运行预算](../guides/run-budgets.md)。                                                                                                                         |

使用 `models.<profile>.capabilities.fields.maxInputTokens` 单独限制输入。输入既要符合这个上限，也要能放入共享窗口扣除输出预留后的剩余空间。仅知道输入上限时，无需再从中扣除输出预留。若目录中的输出上限达到整个窗口大小且配置未指定输出量，MaybeCode 会保留窗口供输入使用。Messages 请求未指定输出上限时，按默认的 4096 个输出 Token 进行请求前校验。宿主未提供估算时，Provider 封装按每 4 个 UTF-8 字节约 1 个 Token 估算文本和工具定义，排除媒体数据。结果可能与服务端计数不同。

### 请求与响应校验

`Model.preflight` 让 May 和 Model 封装在实际请求尝试和预算预留前执行请求
校验。遭到拒绝的请求不会产生实际 attempt 记录。
Model 封装的 `limits` 返回模型和连接声明中已知的最小上限。发现得到的
限制在能力解析后可用；宿主可以在创建 ContextController 前解析能力，将结果
用于初始预算。能力刷新不会自动修改已有的 Context 预算。模型配置的输出上限
也会作为实际输出预留量参加 preflight 校验。
最终 JSON 或 Schema 校验失败时抛出 `ModelResponseValidationError`，其中
`responseCompleted: true` 表示实际响应已经完成，`usage` 和 `cost` 保存接收的
计量结果。运行环境、预算和 attempt 记录保留实际用量；重试封装不会重试
这些已完成的响应。校验错误使用固定说明，不包含响应正文。

### 推理档位发现

May 精确匹配配置的模型 ID，模型选择器只显示已配置的模型。对于配置了地址的中转站，
如果原接口返回 404、405，找不到模型、缺少窗口或输出上限或输入模态信息，或没有提供有效档位，May 会用 Bearer 认证尝试
同源的 `/v1/models?client_version=may`。请求保留中转站路径前缀，例如
`/team/v1beta` 对应 `/team/v1/models`。May 跳过重复请求，拒绝重定向。
服务明确不支持推理、认证失败、限流或服务端报错时停止查询。回退结果仅补充原接口缺失的信息，
生成请求仍使用原 Adapter。

地址和请求头一致的查询默认共享五分钟的目录缓存。更换凭据后缓存隔离。
离线或无法获得可靠列表时，推理档位为 `unknown`。需要离线切换档位时，可按上文示例设置
`models.<profile>.capabilities.reasoning`。请确认实际调用协议支持目录声明的档位。

### Thinking 对象

以下对象属于 Provider 或模型的 `options`，根据所用 Adapter 选择对应结构。

Kimi 使用对象：

```json
{ "thinking": { "type": "enabled", "keep": "all" } }
```

Anthropic 接受禁用、自适应或明确的 token 预算：

```json
{
  "thinking": {
    "type": "enabled",
    "budgetTokens": 8192,
    "display": "summarized"
  }
}
```

### Anthropic prompt caching

Anthropic `options.promptCaching` 接受 `false` 或对象，例如
`{ "ttl": "5m", "cacheInstructions": true }`。`ttl` 接受 `"5m"`（默认值）或
`"1h"`；`cacheInstructions` 默认使用 `false`。Provider `options` 提供默认值；
模型 `options` 整体替换缓存设置，包括显式 `false` 或 `{}`。
providers package 默认关闭缓存。MaybeCode 对 `anthropic-messages` adapter 默认使用
`{ "ttl": "5m", "cacheInstructions": true }`。Provider 或模型设置覆盖应用默认值。

自动缓存标记最后一个可以缓存的内容块。`cacheInstructions` 同时标记 system 的
最后一个内容块和最后一个工具，使用相同 TTL。缓存最多使用四个断点，自动缓存占用
其中一个。最后一个内容块的 TTL 冲突时返回 HTTP 400。
thinking 历史保持原样，thinking 内容块不会添加显式断点。

五分钟写入价格为基础输入价格的 1.25 倍，一小时写入为 2 倍，读取通常为 0.1 倍。
最小缓存长度取决于模型，例如 Sonnet 4 为 1,024 tokens，Opus 4.6 为 4,096 tokens。
长度不足的提示会正常处理并保持缓存关闭。当前模型长度要求和价格例外参阅
[Anthropic 缓存说明](https://platform.claude.com/docs/en/build-with-claude/prompt-caching)。
兼容端点可能拒绝 `cache_control`，这类端点需要设置 `options.promptCaching: false`。

## 应用插件

MaybeCode 接受 `apps.maybecode.plugins`，MaybeClaw 的 May Agent 接受
`apps.maybeclaw.agents[].plugins`。每项包含本地模块或已安装软件包名称，以及
可选导出名称、配置和启用标记。模块按照配置文件位置解析。参阅
[插件指南](../guides/plugins.md)。

## MaybeCode 项目 Git 管理

`apps.maybecode.git` 默认值为 `{}`，设置 `false` 关闭项目 Git 管理。对象字段包括
`autoCommit`（默认 `true`）、`readOnly`（默认 `false`）、`dataRoot`、`worktreesRoot`
和 `excludedPaths`（项目路径）。路径按照配置文件所在目录解析。记录目录和 worktree
根目录必须位于仓库之外。已有仓库继续使用。首次修改工作区的工具获得权限后，在执行
之前为新项目建立仓库，并保存请求开始修改之前的文件 checkpoint。
完整请求结束后可以创建提交，遵循项目忽略规则。启动和只读请求不创建 checkpoint。
项目目录与磁盘根目录使用相同流程。

`autoCommit: false` 保留 Git 观察和已有版本的 checkpoint，编辑保持未提交。
`readOnly: true` 禁止 Git 初始化和修改，并拒绝改变项目的内置工具操作。无界面宿主
可以通过 `git.authorizeCommit` 要求提交审批。工具审批模式独立配置。分支和文件恢复
见[Git 工作区](../guides/git-workspaces.md)。

## MaybeCode 委派通知

`apps.maybecode.delegationNotifications` 控制子 Agent 自动状态通知，类型为 boolean，
默认值为 `false`。`/delegations notifications on|off|status` 立即修改或查询当前进程
的设置，运行期间同样有效，并在 Session 切换后保留。命令不会修改配置文件。参见
[子 Agent 委派](../guides/subagent-delegation.md#界面)。

## MaybeCode 权限模式

`apps.maybecode.permissionMode` 支持 `"default"`（默认）和 `"yolo"`。YOLO 自动
批准工具请求，权限策略明确禁止的操作继续生效。`--yolo` 和 `--no-yolo` 覆盖配置，
同时使用会校验失败。`/yolo` 和 `/yolo on` 开启模式，`/yolo off` 关闭模式，
`/yolo status` 查询状态。切换前暂停或取消活动 Run、目标和 MCP 操作。当前工作区宿主
在切换 Session、模型以及调整 reasoning effort 时保留模式，工具审批继续使用当前模式。
重新启动后根据启动选项确定，不保存到历史或配置。
`/goal` 使用当前模式。

切换模型和调整 reasoning effort 会在现有 application 和 Session 内更新插件。
切换前需要暂停或完成活动工作，并处理 MCP 交互。更新保留对话历史、已暂停的 Goal、
已启用的 Skill 和持久 notes，刷新模型相关服务及其事件订阅，并保留共享 MCP 连接。
更新失败后暂停接受新的输入，模型更新重试成功后恢复。可以重新选择原来的模型配置
或请求切换的模型配置。成功的更改会记录到 Session 历史，供历史 fork 使用。

终端和 WebUI 显示 **YOLO · Auto-approve**，模式通知使用英文。WebUI 使用
`UiSnapshot.badges`；classic 终端通过 `TerminalIO.updatePrompt` 更新，保留输入和
光标。工具校验、取消和记录继续生效。MCP 用户输入请求需要回答。shell 命令具有
`apps.maybecode.execution` 指定的权限，团队授权独立配置。

`apps.maybecode.persistentRules` 默认值为 `false`。启用后，`edit`、`write` 和 `fetch` 授权
保存到活动项目的 `.may/permission-rules.json`。文件审批显示规范化路径，网络审批使用 URL origin。范围包含
本地用户、项目或 worktree，以及主 Agent；切换 Session 或模型保留匹配规则。宿主
持有单个写入者的锁，关闭时释放。规则文件和锁文件排除在 Git checkpoint 之外。
`/permissions [list|allow <id>|deny <id>|revoke <id>]` 和 WebUI 管理已有范围。
规则记录操作人员，禁止规则优先。`openConfiguredMaybeCode({ persistentRules })`
覆盖配置。参阅[权限策略](../guides/permission-policy.md)。

## MaybeCode 执行和网页访问

`apps.maybecode.execution` 默认值为 `{ "mode": "host" }`。容器模式要求下列全部字段。
`network` 只接受 `"none"`；`memoryBytes` 必须为正的安全整数，`cpuCount` 必须为
正的有限数值，`image` 必须为非空字符串。非法字段抛出 `MayConfigValidationError`，
错误包含对应的字段路径。

```json
{
  "apps": {
    "maybecode": {
      "execution": {
        "mode": "container",
        "image": "nixery.dev/shell/git/ripgrep/util-linux",
        "network": "none",
        "memoryBytes": 1073741824,
        "cpuCount": 2
      },
      "fetch": {
        "maxBytes": 1048576,
        "timeoutMs": 30000,
        "maxRedirects": 5
      }
    }
  }
}
```

要求 Docker Desktop 或兼容运行时，且服务已经启动。启动应用前需要拉取镜像，镜像
必须包含 `bash`、`git`、`rg` 和 `setsid`。只将工作区挂载到 `/workspace`，根目录
只读，提供临时存储，移除 capabilities 并禁止提升权限。Unix 使用宿主 UID:GID，
Windows 使用 `1000:1000`。shell、搜索、委派工具和 team 检查继承执行配置。
文件工具在宿主访问共享工作区，应用关闭时等待清理。MCP server 保持在宿主运行。

`apps.maybecode.fetch` 为可选配置，省略后工具仍然可用。`maxBytes` 默认值为
1,048,576，`timeoutMs` 默认值为 30,000，两者必须为正的安全整数。
`maxRedirects` 默认值为 5，接受非负安全整数。`allowedOrigins` 为可选的
HTTP/HTTPS origin 数组，例如 `["http://127.0.0.1:8080"]`；只允许列出的 origin，
包含宿主明确列出的本地地址。省略时拒绝私有、回环、链路本地和保留地址。
每次重定向独立检查，连接使用通过检查的 DNS 地址。请求不携带宿主凭据或 cookie。
HTML 转换为便于阅读的文字，文字和 JSON 保留内容，其他类型报错。字节限制截断
输出，超时和取消中止请求。网络审批独立于文件和 shell 审批。YOLO 使用现有自动
审批规则，包含持久禁止规则。

## MaybeCode 设置

`apps.maybecode` 识别：

- `skills`：`false` 或 `{ "directories": ["./skills"] }`，见
  [Skills 发现与路径](../guides/skills.md)。
- `runBudget`：每次 Run 的时长、Step、模型及工具调用、token 和估算成本限制，
  见[Run 预算](../guides/run-budgets.md)。
- `maxSteps` 设置主 Run 的步数上限，取正的安全整数，默认值为 32。设为 `null` 可以取消该上限。
  `run` 或 `acp` 命令显式传入的 `--max-steps` 和编程接口传入的 `maxSteps` 优先。
  更小的 `runBudget.maxSteps` 仍然生效。
- `budgetAwareness` 默认为 `true`。主模型请求会包含剩余额度和交付提醒，并缩短重复的大段工具结果。
- `delivery` 默认为 `true`。启用后会提醒模型尽早保存已验证的成果。使用默认可写工具和
  默认权限策略时还会提供[交付物快照](../guides/maybecode.md#在长任务中保留成果)。
- `subagents`：默认启用，`false` 或 `{ "enabled": false }` 关闭。委派指导 `guidance`
  可选 `adaptive`（默认）或 `baseline`。内置 worker 允许同级消息，自定义角色需
  双方显式开启。字段包含 `roles`（`model`、`reasoningEffort`、`instructions`、
  `tools`、`messaging`、`delegateTo`、`runBudget`）、
  `defaultRole`、`limits`（`maxConcurrent`、`maxTasks`、`maxDepth`、`maxTaskTurns`、
  `maxDurationMs`、`maxInputBytes`、`maxOutputBytes`）、子任务 `runBudget`，以及请求
  限制 `maxModelCalls`、`maxTotalTokens`、`reservationTokens`。`background` 默认为 `false`。
  `reserveMainCalls`、`reserveMainTokens` 和 `reserveMainDurationMs` 均默认为零，
  且必须小于对应的请求上限。预留正数 token 时必须设置 `maxTotalTokens`。
  共享调用上限默认为 128。设置 `maxModelCalls: null` 可取消该上限，此时不能设置正数
  `reserveMainCalls`。请求时限允许 1–2,147,483,647 毫秒。指定 `maxCostUsd` 时，
  必须提供 `tokenPrices` 和不超过费用上限的正数 `reservationCostUsd`。
  `reserveMainCostUsd` 默认为零，必须小于费用上限。通过 `defaultBudget`、角色
  `budget` 和 `scheduling` 可以配置分阶段交付与唤醒策略。没有 `roles` 时注册
  `worker`，见[子 Agent 委派](../guides/subagent-delegation.md)。

`autoCompaction.mode` 选择独立的自动压缩模式：`prune-summary`（默认，先裁剪旧工具
结果，仍超阈值时再摘要）、`history-reference`（用历史引用重置较早上下文），或
`provider-native`（仅原生压缩，要求模型支持）。模式之间不会自动降级；压缩后仍超
阈值时停止 Run，已变化的上下文仍会持久化。

手动 `/compact` 默认执行裁剪与摘要。`/compact history-reference` 和
`/compact provider-native` 分别执行独立操作，不改变自动模式。编程接口通过
`autoCompactionMode` 选择同样的模式；显式 `autoCompactionStrategies` 覆盖模式，
空数组 `[]` 禁用自动压缩。

历史引用模式要求保存工作笔记。模型可以用
`get_context_remaining` 查询容量、用 `context_notes` 保存笔记，再调用 `new_context`。
系统在达到重置阈值的 80% 时提醒，达到阈值时需要重置；缺少笔记或笔记过时会阻止重置。
交接、查询与失败处理规则见 [Context 与持久化历史](../concepts/context-and-history.md#历史引用模式的工作记忆)。

以下片段配置指令、压缩、委派、重试、Tracing 与本地 MCP server。将片段合并到
包含 `providers` 和 `models` 的已有配置。启用之前，需要创建引用的指令目录和
server 模块，并在启动环境提供 `MCP_ACCESS_TOKEN`。

```json
{
  "apps": {
    "maybecode": {
      "instructionsDirectory": "instructions/maybecode",
      "autoCompaction": {
        "mode": "prune-summary"
      },
      "subagents": {
        "roles": {
          "worker": { "tools": ["read", "shell", "edit", "write"], "delegateTo": ["worker"] }
        },
        "defaultRole": "worker",
        "limits": { "maxConcurrent": 2, "maxDepth": 3 }
      },
      "retry": {
        "maxAttempts": 3,
        "baseDelayMs": 500,
        "maxDelayMs": 8000,
        "jitterRatio": 0.2
      },
      "observability": {
        "enabled": true,
        "exporter": "file",
        "file": "traces/traces.jsonl",
        "samplingRatio": 1,
        "retentionDays": 60,
        "batch": {
          "maxQueueSize": 2048,
          "maxExportBatchSize": 512,
          "scheduledDelayMs": 5000
        }
      },
      "mcpServers": {
        "workspace": {
          "transport": "stdio",
          "command": "node",
          "args": ["tools/mcp-server.mjs"],
          "cwd": ".",
          "required": false,
          "env": { "ACCESS_TOKEN": "${MCP_ACCESS_TOKEN}" },
          "requestTimeoutMs": 60000,
          "maxTotalTimeoutMs": 300000,
          "maxBufferSize": 10485760,
          "stderrMaxBytes": 16384
        }
      }
    }
  }
}
```

将 `retry` 设为 `false` 可禁用自动重试。相对指令目录以
`config.json` 所在目录为基准解析。

### 可观测性

`observability` 缺失、为 `false` 或包含 `enabled: false` 时禁用可观测性。配置对象
会启用文件 exporter；`enabled` 默认为 `true`，`exporter` 目前只接受 `file`，
`samplingRatio` 默认为 `1`。`file` 是基础路径；MaybeCode 会在扩展名前插入本地日期
`YYYY-MM-DD`。相对路径基于 MaybeCode 数据目录解析，默认文件为
`~/.may/maybecode/traces/traces-YYYY-MM-DD.jsonl`。

`retentionDays` 默认保留包括今天在内的最近 `60` 个本地日历日。每天首次导出时，
MaybeCode 只删除早于保留窗口、且名称与轮转规则匹配的文件。Batch 默认值如上，且
`maxExportBatchSize` 不能超过 `maxQueueSize`。

MaybeCode 会在工作区关闭时刷新 processor。每天的 JSONL 文件只追加，提供运行遥测。
持久化执行事实使用 Session 记录。参阅
[可观测性与 Tracing](../guides/observability.md)。

### MCP server

`mcpServers` 缺失或为 `false` 时禁用 MCP。每个属性名作为 server ID，
用于生成模型可见工具名。配置项默认使用 `stdio` 传输，必须提供 `command`，
还可提供 `args`、`cwd`、`env`、请求超时、总超时、消息缓冲上限和 stderr 末尾
保留上限。Server 默认 required，连接或发现失败会终止启动；将 `required` 设为
`false`，可在记录该 server 失败的同时继续使用应用。将 `enabled` 设为 `false`，即可
在不删除配置的情况下跳过它。

HTTP 端点设置 `transport: "streamable-http"`，必须提供 `url`，可设置 `headers`
（支持 `${NAME}` 环境引用）、`auth`、`required`、请求/总超时及 `protocolMode`。HTTP entry
不接受 `command`、`args`、`cwd`、`env`、`maxBufferSize`、`stderrMaxBytes`；stdio
entry 不接受 `url`/`headers`。`protocolMode` 接受 `legacy` 或 `auto`，stdio 默认
legacy，HTTP 默认 auto。除 loopback 外必须使用 HTTPS，不跟随重定向；尚未实现
自动重连。`auth: { "type": "oauth" }` 启用原生 OAuth，可选字段包括 `account`、
`clientId` 加 `expectedIssuer`、`clientMetadataUrl`、`scopes`、`authorizationOrigins`
和 `callbackPort`。OAuth 与静态 Authorization header 互斥。登录、退出、凭据存储和
origin 限制参阅 [MCP 认证](../guides/mcp-auth.md)。

相对 `cwd` 和省略的 `cwd` 都以当前 MaybeCode workspace 为基准。环境字符串会从
启动进程展开 `${NAME}`，缺失引用会使启动失败。配置文件是明文，因此应优先使用
环境引用。发现的工具会加入名称空间，经过 MaybeCode 的权限与调度流程，每个 Run
使用固定快照；明确刷新、重新连接与目录通知影响后续 Run。`/mcp` 显示 server
状态、协商协议版本、工具、错误和大小受限且已经清理敏感信息的 stderr 末尾片段。
参阅 [MCP 工具](../guides/mcp.md)。

两种传输均接受 `host: { roots: true, sampling: true, legacyRequests: "isolated" }`。
三个选项需要分别启用。Roots/Sampling 还需要交互 UI；headless 使用需要启用并
消费 `mcpInteractions`。旧协议隔离为每次交互工具、read 或 prompt 操作创建新的
进程或 Session，服务端状态仅属于该次操作。同意机制、预算与自定义服务见
[Host 兼容](../guides/mcp.md)。编辑器 schema 包含 HTTP、OAuth 与 Host 字段，
运行时同时检查端点与请求头安全要求。

两种传输接受 `tasks: true`（默认 `false`），要求协议 2026-07-28 和服务端 Tasks
扩展。Stdio 还需要 `protocolMode: "auto"`。MaybeCode 使用
`<dataDirectory>/mcp-tasks` 加密日志，自定义连接池宿主需要注入 `taskJournal`。
存储失败阻止任务创建。Host 输入需要对应服务与交互 UI。控制命令和重启行为见
[长时间任务](../guides/mcp-tasks.md)。

## MaybeCode 终端交互

MaybeCode 保留对话记录的终端界面通过 `MAY_TUI_LEADER` 设置显示操作组合键的起始按键，
默认 `ctrl+g`。应当选择包含修饰键且与输入框快捷键没有冲突的单个按键。
`MAY_CLIPBOARD` 支持 `auto`、`system`、`osc52` 和 `disabled`；本机 auto 使用系统
剪贴板，SSH 需要明确配置 OSC 52 并允许终端写入剪贴板。这些环境设置由界面使用，
不会进入 Agent 的上下文。参阅[终端交互](../guides/maybecode.md#查看-maybecode-对话)。

## MaybeClaw 设置

`apps.maybeclaw` 使用 `version: 2`、可选的 `agents` 列表（省略时规范为 `[]`）、`access`、
`server` 以及 `channels.telegram` / `channels.feishu`。`server.maxConcurrent` 默认值为 4。
启动服务时，缺少 MaybeClaw 配置或管理员认证会进入本机密码初始化页面。初始化保留
已有设置，直接保存 `passwordHash`，并补充缺失的 `version: 2` 和空 Agent 列表。
已有旧配置需要明确迁移。手动配置时，可以填写管理员密码、`version: 2` 和 `agents: []`（或省略 `agents`）启动 Web 控制台，
通过 Web 管理器添加首个 Agent 并创建会话，无需重启服务。保留 May 已有的 `providers` 和 `models`
供 May Agent 使用。
每个 Agent 分别配置模型、启动参数、权限和 `runBudget`。

`apps.maybeclaw.persistentRules` 默认值为 `false`。启用后，规则保存于
`<data-directory>/permission-rules.json`，由 Gateway 持有单个进程的写入锁。
May Agent 规则区分发起者身份、Agent 和规范化的项目路径。服务管理员可以选择
持久授权，并通过 Web 管理器创建、查看和撤销规则。渠道用户继续使用普通审批选项。
管理事件保存在 Gateway 存储中；工具执行与审批事件保存在 Agent Session 历史中。
参阅[权限策略](../guides/permission-policy.md)。

渠道默认关闭，启用时需要
配置允许访问的用户或群聊。Telegram 支持直接填写 `botToken`，或用 `botTokenEnv` 指定环境变量名；
飞书对应 `appSecret` / `appSecretEnv`。每一对字段不能同时填写，都省略时使用默认
环境变量。直接填写的凭据以明文保存，应保护配置文件且不要提交到仓库。
渠道配置变更后重启 `serve`。
Gateway `serve` 需要 `server.auth.password`（10 至 1024 个字符）或自动生成的
`passwordHash`。启动和配置保存时会将密码转换为带随机盐的 Argon2id 哈希，修改密码
会使已有登录失效。`server.auth.sessionMs` 默认为 28800000，接受 1000 至 86400000
毫秒。Web 输入原始密码登录；远程 CLI 从 `MAYBECLAW_ADMIN_PASSWORD` 或
`--password-env` 指定的变量读取密码。
编辑器 schema 为两款产品共享 RunBudget 定义。Agent 定义、权限、聊天入口、认证及
执行/恢复边界参阅 [MaybeClaw 指南](../guides/maybeclaw.md)。

## 维护时的事实来源

Schema 和本文档都是面向用户的参考。新增或修改内置 adapter 选项时，应同时更新
它们以及 `packages/providers/src/builtins.ts` 中的运行时解析。
