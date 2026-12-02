import type { DesktopBridgeApi, DesktopConfigStatus, DesktopOnboardingConfigInput } from "../shared/types.js";
import { btn, el } from "./dom.js";

interface ProviderPreset {
  readonly id: string;
  readonly label: string;
  readonly adapter: DesktopOnboardingConfigInput["adapter"];
  readonly baseURL: string;
  readonly apiKeyEnv: string;
  readonly defaultModel: string;
}

const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: "openai-responses",
    label: "OpenAI",
    adapter: "openai-responses",
    baseURL: "https://api.openai.com/v1",
    apiKeyEnv: "OPENAI_API_KEY",
    defaultModel: "gpt-4.1",
  },
  {
    id: "anthropic-messages",
    label: "Anthropic",
    adapter: "anthropic-messages",
    baseURL: "https://api.anthropic.com",
    apiKeyEnv: "ANTHROPIC_API_KEY",
    defaultModel: "claude-sonnet-4-5",
  },
  {
    id: "google-gemini",
    label: "Google Gemini",
    adapter: "google-gemini",
    baseURL: "https://generativelanguage.googleapis.com/v1beta",
    apiKeyEnv: "GEMINI_API_KEY",
    defaultModel: "gemini-2.5-pro",
  },
  {
    id: "deepseek-chat",
    label: "DeepSeek",
    adapter: "deepseek-chat",
    baseURL: "https://api.deepseek.com",
    apiKeyEnv: "DEEPSEEK_API_KEY",
    defaultModel: "deepseek-chat",
  },
  {
    id: "kimi-chat",
    label: "Kimi",
    adapter: "kimi-chat",
    baseURL: "https://api.moonshot.ai/v1",
    apiKeyEnv: "MOONSHOT_API_KEY",
    defaultModel: "kimi-k2-0905-preview",
  },
  {
    id: "zhipu-chat",
    label: "Zhipu GLM",
    adapter: "zhipu-chat",
    baseURL: "https://open.bigmodel.cn/api/paas/v4",
    apiKeyEnv: "ZHIPU_API_KEY",
    defaultModel: "glm-4.6",
  },
  {
    id: "openai-chat-completions",
    label: "Custom OpenAI 兼容",
    adapter: "openai-chat-completions",
    baseURL: "https://api.openai.com/v1",
    apiKeyEnv: "OPENAI_API_KEY",
    defaultModel: "gpt-4o-mini",
  },
];

export interface OnboardingViewOptions {
  readonly configPath: string;
  readonly onSaved: (status: DesktopConfigStatus) => void;
  readonly onSkipAttach?: () => void;
}

/**
 * First-run configuration screen when `~/.may/config.json` does not exist yet.
 * Writes config atomically through main-process `createMayConfig` before booting workspace hosts.
 */
export function createOnboardingView(bridge: DesktopBridgeApi, options: OnboardingViewOptions): HTMLElement {
  const card = el("section", "desktop-onboarding");
  card.setAttribute("aria-label", "初始化模型配置");

  const heading = el("h1", "desktop-empty-title", "配置模型以启动 MaybeCode");
  const subtitle = el(
    "p",
    "desktop-empty-sub",
    `未检测到配置文件（${options.configPath || "~/.may/config.json"}）。选择模型提供商并完成初始化，配置将原子写入本地。`,
  );

  const form = el("form", "onboarding-form");

  // Provider selector pills (monochrome, no native <select>)
  const providerGroup = el("div", "onboarding-field");
  providerGroup.append(el("label", "onboarding-label", "模型提供商"));
  const presetGrid = el("div", "onboarding-presets");
  presetGrid.setAttribute("role", "radiogroup");
  presetGrid.setAttribute("aria-label", "选择模型提供商");

  let selectedPreset: ProviderPreset = PROVIDER_PRESETS[0] ?? {
    id: "openai-responses",
    label: "OpenAI",
    adapter: "openai-responses",
    baseURL: "https://api.openai.com/v1",
    apiKeyEnv: "OPENAI_API_KEY",
    defaultModel: "gpt-4.1",
  };
  let credentialMode: "env" | "key" = "env";
  let saving = false;

  const baseUrlInput = el("input", "token-input");
  baseUrlInput.type = "url";
  baseUrlInput.required = true;
  baseUrlInput.placeholder = "https://api.openai.com/v1";
  baseUrlInput.setAttribute("aria-label", "API Base URL");

  const modelInput = el("input", "token-input");
  modelInput.type = "text";
  modelInput.required = true;
  modelInput.placeholder = "gpt-4.1";
  modelInput.setAttribute("aria-label", "模型 ID");

  const envInput = el("input", "token-input");
  envInput.type = "text";
  envInput.placeholder = "OPENAI_API_KEY";
  envInput.setAttribute("aria-label", "API Key 环境变量名");

  const keyInput = el("input", "token-input");
  keyInput.type = "password";
  keyInput.autocomplete = "off";
  keyInput.placeholder = "sk-...";
  keyInput.setAttribute("aria-label", "API Key");

  const presetButtons: HTMLButtonElement[] = [];
  const applyPreset = (preset: ProviderPreset) => {
    selectedPreset = preset;
    baseUrlInput.value = preset.baseURL;
    modelInput.value = preset.defaultModel;
    envInput.value = preset.apiKeyEnv;
    for (const item of presetButtons) {
      const active = item.dataset.presetId === preset.id;
      item.classList.toggle("active", active);
      item.setAttribute("aria-checked", String(active));
    }
  };

  for (const preset of PROVIDER_PRESETS) {
    const pill = btn(preset.label, () => applyPreset(preset), "button onboarding-preset");
    pill.dataset.presetId = preset.id;
    pill.setAttribute("role", "radio");
    presetButtons.push(pill);
    presetGrid.append(pill);
  }
  providerGroup.append(presetGrid);

  // Credential mode toggle
  const credGroup = el("div", "onboarding-field");
  credGroup.append(el("label", "onboarding-label", "凭据方式"));
  const modeRow = el("div", "onboarding-mode-row");
  const envRow = el("div", "onboarding-field");
  envRow.append(el("label", "onboarding-label", "API Key 环境变量名"), envInput);
  const keyRow = el("div", "onboarding-field");
  keyRow.append(el("label", "onboarding-label", "API Key（写入 0600 本地配置文件）"), keyInput);

  const envModeBtn = btn("使用环境变量（推荐）", () => setCredMode("env"), "button onboarding-mode-btn active");
  const keyModeBtn = btn("直接填写 API Key", () => setCredMode("key"), "button onboarding-mode-btn");
  modeRow.append(envModeBtn, keyModeBtn);
  credGroup.append(modeRow);

  const setCredMode = (mode: "env" | "key") => {
    credentialMode = mode;
    envModeBtn.classList.toggle("active", mode === "env");
    keyModeBtn.classList.toggle("active", mode === "key");
    envRow.hidden = mode !== "env";
    keyRow.hidden = mode !== "key";
    envInput.required = mode === "env";
    keyInput.required = mode === "key";
  };

  const urlField = el("div", "onboarding-field");
  urlField.append(el("label", "onboarding-label", "API Base URL"), baseUrlInput);

  const modelField = el("div", "onboarding-field");
  modelField.append(el("label", "onboarding-label", "默认模型 ID"), modelInput);

  const errorBox = el("p", "dialog-error");
  errorBox.setAttribute("role", "alert");
  errorBox.hidden = true;

  const actions = el("div", "desktop-empty-actions onboarding-actions");
  const submitBtn = el("button", "button primary", "保存配置并继续");
  submitBtn.type = "submit";
  actions.append(submitBtn);
  if (options.onSkipAttach) {
    actions.append(btn("或附着已有 /web 会话", options.onSkipAttach, "button"));
  }

  form.append(providerGroup, urlField, modelField, credGroup, envRow, keyRow, errorBox, actions);
  card.append(heading, subtitle, form);

  applyPreset(selectedPreset);
  setCredMode("env");

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (saving || !bridge.saveInitialConfig) return;
    saving = true;
    submitBtn.disabled = true;
    submitBtn.textContent = "正在保存…";
    errorBox.hidden = true;
    errorBox.textContent = "";

    const payload: DesktopOnboardingConfigInput = {
      adapter: selectedPreset.adapter,
      baseURL: baseUrlInput.value.trim(),
      model: modelInput.value.trim(),
      credentialMode,
      ...(credentialMode === "env" ? { apiKeyEnv: envInput.value.trim() } : { apiKey: keyInput.value.trim() }),
    };

    bridge
      .saveInitialConfig(payload)
      .then((status) => {
        options.onSaved(status);
      })
      .catch((error: unknown) => {
        errorBox.textContent = error instanceof Error ? error.message : "保存配置文件失败。";
        errorBox.hidden = false;
      })
      .finally(() => {
        saving = false;
        submitBtn.disabled = false;
        submitBtn.textContent = "保存配置并继续";
      });
  });

  return card;
}
