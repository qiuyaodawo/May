import { AnthropicProtocolError } from "./errors.js";

export function requireRecord(value: unknown, name: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new AnthropicProtocolError(`Anthropic ${name} must be an object`);
  }
  return value as Record<string, unknown>;
}

export function optionalRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function requireString(value: unknown, name: string): string {
  if (typeof value !== "string") {
    throw new AnthropicProtocolError(`Anthropic ${name} must be a string`);
  }
  return value;
}
