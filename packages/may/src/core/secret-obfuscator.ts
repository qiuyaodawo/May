import { definePlugin, type PluginDefinition } from "../plugin/index.js";
import { services } from "../services/index.js";
import { runtimeHooks } from "./hooks.js";
import { omitUndefined } from "./omit-undefined.js";
import type { Model, ModelRequest } from "./model.js";
import type { ContentPart, Message } from "./types.js";

/** @experimental */
export interface SecretObfuscatorOptions {
  readonly secrets?: readonly string[];
  readonly patterns?: readonly RegExp[];
}

const tokenPattern = /__MAY_SECRET_\d+__/gu;

/** @experimental */
export function createSecretObfuscatorPlugin(options: SecretObfuscatorOptions = {}): PluginDefinition {
  const secrets = [...new Set(options.secrets)].sort((a, b) => b.length - a.length);
  if (secrets.some((secret) => secret.length === 0)) throw new TypeError("Secrets must be nonempty");
  const patterns = (options.patterns ?? []).map(
    ({ source, flags }) => new RegExp(source, flags.replace(/[gy]/gu, "") + "g"),
  );
  return definePlugin({
    id: "may.secret-obfuscator",
    version: "1.0.0",
    scope: "application",
    requires: [{ service: services.modelWrappers }],
    requiresHooks: [runtimeHooks.toolBefore, runtimeHooks.toolResult],
    setup(context) {
      const obfuscator = new SecretObfuscator(secrets, patterns);
      context.defer(
        context.get(services.modelWrappers).add((model) => obfuscator.wrap(model), {
          id: context.pluginId,
          order: 1_000,
          pluginOrder: context.pluginOrder,
        }),
      );
      context.on(
        runtimeHooks.toolBefore,
        (tool) => ({
          ...tool,
          input: mapData(tool.input, (text) => obfuscator.restore(text)),
        }),
        { order: -100 },
      );
      context.on(
        runtimeHooks.toolResult,
        (tool) => ({
          ...tool,
          content: tool.content.map((part) => obfuscator.part(part, false)),
        }),
        { order: 1_000 },
      );
    },
  });
}

class SecretObfuscator {
  private readonly tokens = new Map<string, string>();
  private readonly values = new Map<string, string>();
  private readonly reserved = new Set<string>();
  private sequence = 0;

  constructor(
    private readonly secrets: readonly string[],
    private readonly patterns: readonly RegExp[],
  ) {
    this.reserve(secrets.join("\n"));
  }

  private reserve(text: string): void {
    for (const [token] of text.matchAll(tokenPattern)) {
      if (token !== undefined && !this.values.has(token)) this.reserved.add(token);
    }
  }

  private token(value: string): string {
    const known = this.tokens.get(value);
    if (known !== undefined) return known;
    let token: string;
    do {
      token = `__MAY_SECRET_${++this.sequence}__`;
    } while (this.reserved.has(token));
    this.values.set(token, value);
    this.tokens.set(value, token);
    return token;
  }

  hide(text: string, preserveTokens = true): string {
    this.reserve(text);
    const matches: { start: number; end: number; value: string; priority: number }[] = [];
    for (const match of text.matchAll(tokenPattern)) {
      const value = match[0];
      if (this.values.has(value)) {
        matches.push({ start: match.index, end: match.index + value.length, value, priority: preserveTokens ? 0 : 1 });
      }
    }
    for (const secret of this.secrets) {
      for (let start = text.indexOf(secret); start !== -1; start = text.indexOf(secret, start + 1)) {
        matches.push({ start, end: start + secret.length, value: secret, priority: 1 });
      }
    }
    for (const pattern of this.patterns) {
      for (const match of text.matchAll(pattern)) {
        const value = match[0];
        if (value !== "") matches.push({ start: match.index, end: match.index + value.length, value, priority: 1 });
      }
    }
    matches.sort((a, b) => a.start - b.start || b.end - a.end || a.priority - b.priority);
    let position = 0;
    let result = "";
    for (const match of matches) {
      if (match.start < position) continue;
      result += text.slice(position, match.start) + (match.priority === 0 ? match.value : this.token(match.value));
      position = match.end;
    }
    return result + text.slice(position);
  }

  restore(text: string): string {
    return text.replace(tokenPattern, (token) => this.values.get(token) ?? token);
  }

  part(part: ContentPart, preserveTokens: boolean): ContentPart {
    const hide = (value: string) => this.hide(value, preserveTokens);
    if (part.type === "text") {
      const text = hide(part.text);
      return omitUndefined({
        ...part,
        text,
        citations: part.citations?.map(({ range, ...citation }) =>
          omitUndefined({ ...mapData(citation, hide), range: text === part.text ? range : undefined }),
        ),
      });
    }
    if (part.type === "reasoning") return { ...part, text: hide(part.text) };
    if (part.type === "json") return { ...part, value: mapData(part.value, hide) };
    if (part.type === "resource") return { ...mapData(part, hide), type: part.type };
    const source = part.source;
    if (source.type === "base64") {
      const decoded = Buffer.from(source.data, "base64").toString("utf8");
      if (hide(decoded) !== decoded || hide(source.data) !== source.data) {
        return { type: "text", text: "[Media containing a registered secret was omitted.]" };
      }
      return part;
    }
    return {
      ...mapData(part, hide),
      type: part.type,
      source:
        source.type === "url" ? { type: "url", url: hide(source.url) } : { type: "file", fileId: hide(source.fileId) },
    };
  }

  private message(message: Message): Message {
    const preserveTokens = message.role === "assistant" || (message.role === "tool" && message.isError !== true);
    const content = message.content.map((part) => this.part(part, preserveTokens));
    if (message.role === "tool") this.assertSafeIdentifiers([message.name, message.toolCallId]);
    if (message.role !== "assistant") return { ...message, content };
    const hide = (value: string) => this.hide(value);
    return omitUndefined({
      ...message,
      content,
      toolCalls: message.toolCalls?.map((call) => {
        this.assertSafeIdentifiers([call.id, call.name]);
        const input = mapData(call.input, hide);
        const rawInput =
          call.rawInput === undefined
            ? undefined
            : JSON.stringify(input) === JSON.stringify(call.input)
              ? this.hide(call.rawInput)
              : JSON.stringify(input);
        return { id: call.id, name: call.name, input, ...omitUndefined({ rawInput }) };
      }),
      serverToolCalls: message.serverToolCalls?.map((call) => {
        this.assertSafeIdentifiers([call.id, call.kind, call.name]);
        return { ...mapData(call, hide), id: call.id, kind: call.kind, name: call.name, status: call.status };
      }),
      modelState:
        message.modelState === undefined
          ? undefined
          : { ...message.modelState, data: mapData(message.modelState.data, hide) },
    });
  }

  private request(request: ModelRequest): ModelRequest {
    const hide = (value: string) => this.hide(value);
    this.reserve(JSON.stringify(request));
    this.assertSafeIdentifiers(request.tools.map((tool) => tool.name));
    if (request.responseFormat?.type === "jsonSchema") this.assertSafeIdentifiers([request.responseFormat.name]);
    return omitUndefined({
      ...request,
      messages: request.messages.map((message) => this.message(message)),
      metadata: mapData(request.metadata, hide),
      responseFormat:
        request.responseFormat?.type === "jsonSchema"
          ? { ...request.responseFormat, schema: mapData(request.responseFormat.schema, hide) }
          : request.responseFormat,
      tools: request.tools.map((tool) => ({
        ...tool,
        description: hide(tool.description),
        inputSchema: mapData(tool.inputSchema, hide),
      })),
    });
  }

  private assertSafeIdentifiers(identifiers: readonly string[]): void {
    if (identifiers.some((identifier) => this.hide(identifier) !== identifier)) {
      throw new Error("A provider protocol identifier contains a registered secret");
    }
  }

  wrap(model: Model): Model {
    const compactor = model.contextCompactor;
    const preflight = model.preflight;
    return {
      get supportsRequestRecording() {
        return model.supportsRequestRecording === true;
      },
      get reportsAttempts() {
        return model.reportsAttempts;
      },
      get capabilityVersion() {
        return model.capabilityVersion;
      },
      get configuration() {
        return model.configuration;
      },
      get limits() {
        return model.limits;
      },
      get tokenPrices() {
        return model.tokenPrices;
      },
      ...(compactor === undefined
        ? {}
        : {
            contextCompactor: {
              name: compactor.name,
              compact: (snapshot, options) => {
                this.reserve(JSON.stringify(snapshot));
                return compactor.compact(
                  omitUndefined({
                    ...snapshot,
                    instructions:
                      snapshot.instructions === undefined ? undefined : this.hide(snapshot.instructions, false),
                    messages: snapshot.messages.map((message) => this.message(message)),
                    metadata: mapData(snapshot.metadata, (value) => this.hide(value)),
                  }),
                  options,
                );
              },
            } satisfies NonNullable<Model["contextCompactor"]>,
          }),
      ...(preflight === undefined
        ? {}
        : {
            preflight: (request: ModelRequest, options: Parameters<NonNullable<Model["preflight"]>>[1]) =>
              preflight.call(model, this.request(request), options),
          }),
      stream: (request, options) => model.stream(this.request(request), options),
    };
  }
}

function mapData<T>(value: T, map: (value: string) => string): T {
  if (typeof value === "string") return map(value) as T;
  if (Array.isArray(value)) return value.map((child: unknown) => mapData(child, map)) as T;
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, mapData(child, map)])) as T;
}
