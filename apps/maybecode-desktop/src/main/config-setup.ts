import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createMayConfig } from "@sortedyuan/may/config";
import { hasErrorCode } from "@sortedyuan/may/storage";
import type { DesktopConfigStatus, DesktopOnboardingConfigInput } from "../shared/types.js";

const ALLOWED_ADAPTERS = new Set([
  "openai-responses",
  "openai-chat-completions",
  "anthropic-messages",
  "google-gemini",
  "deepseek-chat",
  "kimi-chat",
  "zhipu-chat",
]);

export function resolveDefaultMayConfigPath(): string {
  const override = process.env.MAY_CONFIG_PATH?.trim();
  if (override) return resolve(override);
  return join(homedir(), ".may", "config.json");
}

export async function checkMayConfigStatus(configPath = resolveDefaultMayConfigPath()): Promise<DesktopConfigStatus> {
  const target = resolve(configPath);
  try {
    await lstat(target);
    return { exists: true, configPath: target };
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) {
      return { exists: false, configPath: target };
    }
    throw error;
  }
}

export async function saveInitialMayConfig(
  input: DesktopOnboardingConfigInput,
  configPath = resolveDefaultMayConfigPath(),
): Promise<DesktopConfigStatus> {
  const adapter = input.adapter.trim();
  if (!ALLOWED_ADAPTERS.has(adapter)) {
    throw new Error(`不支持的模型适配器：${adapter}`);
  }
  const model = input.model.trim();
  if (!model || model.length > 160) {
    throw new Error("请输入有效的模型 ID。");
  }
  const baseURL = input.baseURL.trim();
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(baseURL);
  } catch {
    throw new Error("请输入有效的 API Base URL。");
  }
  if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
    throw new Error("API Base URL 必须使用 http:// 或 https://。");
  }

  const profileName = (input.profileName?.trim() || "default").replace(/[^\w.-]+/gu, "-").slice(0, 64) || "default";
  const credentialMode = input.credentialMode === "key" ? "key" : "env";
  const apiKey = input.apiKey?.trim() ?? "";
  const apiKeyEnv = input.apiKeyEnv?.trim() ?? "";

  if (credentialMode === "key") {
    if (!apiKey || apiKey.length > 512) throw new Error("请输入 API Key。");
  } else {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/u.test(apiKeyEnv)) {
      throw new Error("环境变量名只能包含字母、数字和下划线，且不能以数字开头。");
    }
  }

  const target = resolve(configPath);
  const payload = {
    providers: {
      primary: {
        adapter,
        baseURL,
        ...(credentialMode === "key" ? { apiKey } : { apiKeyEnv }),
      },
    },
    models: {
      [profileName]: {
        provider: "primary",
        model,
      },
    },
    defaultModel: profileName,
  };

  await createMayConfig(target, payload);
  return { exists: true, configPath: target };
}
