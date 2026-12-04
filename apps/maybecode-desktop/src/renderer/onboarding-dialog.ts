import { BUILTIN_PROVIDER_PRESETS } from "@sortedyuan/providers/presets";
import { createErrorBanner, createFormField } from "@sortedyuan/web-ui";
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

const PRESET_LABELS: Readonly<Partial<Record<DesktopOnboardingConfigInput["adapter"], string>>> = {
  "openai-responses": "OpenAI",
  "openai-chat-completions": "Custom OpenAI 兼容",
  "zhipu-chat": "Zhipu GLM",
};

const PROVIDER_PRESETS: readonly ProviderPreset[] = BUILTIN_PROVIDER_PRESETS.map((preset) => ({
  id: preset.adapter,
  label: PRESET_LABELS[preset.adapter] ?? preset.name,
  adapter: preset.adapter,
  baseURL: preset.url,
  apiKeyEnv: preset.env,
  defaultModel: preset.defaultModel,
}));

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

  const urlField = createFormField({
    label: "API Base URL",
    labelClassName: "onboarding-field onboarding-label",
    type: "url",
    required: true,
    placeholder: "https://api.openai.com/v1",
  });
  const modelField = createFormField({
    label: "默认模型 ID",
    labelClassName: "onboarding-field onboarding-label",
    type: "text",
    required: true,
    placeholder: "gpt-4.1",
  });
  modelField.control.setAttribute("aria-label", "模型 ID");

  const envField = createFormField({
    label: "API Key 环境变量名",
    labelClassName: "onboarding-field onboarding-label",
    type: "text",
    placeholder: "OPENAI_API_KEY",
  });
  const keyField = createFormField({
    label: "API Key（写入 0600 本地配置文件）",
    labelClassName: "onboarding-field onboarding-label",
    type: "password",
    autocomplete: "off",
    placeholder: "sk-...",
  });
  keyField.control.setAttribute("aria-label", "API Key");

  const presetButtons: HTMLButtonElement[] = [];
  const applyPreset = (preset: ProviderPreset) => {
    selectedPreset = preset;
    urlField.control.value = preset.baseURL;
    modelField.control.value = preset.defaultModel;
    envField.control.value = preset.apiKeyEnv;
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

  const credGroup = el("div", "onboarding-field");
  credGroup.append(el("label", "onboarding-label", "凭据方式"));
  const modeRow = el("div", "onboarding-mode-row");
  const envModeBtn = btn("使用环境变量（推荐）", () => setCredMode("env"), "button onboarding-mode-btn active");
  const keyModeBtn = btn("直接填写 API Key", () => setCredMode("key"), "button onboarding-mode-btn");
  modeRow.append(envModeBtn, keyModeBtn);
  credGroup.append(modeRow);

  const setCredMode = (mode: "env" | "key") => {
    credentialMode = mode;
    envModeBtn.classList.toggle("active", mode === "env");
    keyModeBtn.classList.toggle("active", mode === "key");
    envField.setHidden(mode !== "env");
    keyField.setHidden(mode !== "key");
    envField.control.required = mode === "env";
    keyField.control.required = mode === "key";
  };

  const errorBanner = createErrorBanner("dialog-error");
  const actions = el("div", "desktop-empty-actions onboarding-actions");
  const submitBtn = el("button", "button primary", "保存配置并继续");
  submitBtn.type = "submit";
  actions.append(submitBtn);
  if (options.onSkipAttach) {
    actions.append(btn("或附着已有 /web 会话", options.onSkipAttach, "button"));
  }

  form.append(
    providerGroup,
    urlField.root,
    modelField.root,
    credGroup,
    envField.root,
    keyField.root,
    errorBanner.element,
    actions,
  );
  card.append(heading, subtitle, form);

  applyPreset(selectedPreset);
  setCredMode("env");

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (saving || !bridge.saveInitialConfig) return;
    saving = true;
    submitBtn.disabled = true;
    submitBtn.textContent = "正在保存…";
    errorBanner.clear();

    const payload: DesktopOnboardingConfigInput = {
      adapter: selectedPreset.adapter,
      baseURL: urlField.control.value.trim(),
      model: modelField.control.value.trim(),
      credentialMode,
      ...(credentialMode === "env"
        ? { apiKeyEnv: envField.control.value.trim() }
        : { apiKey: keyField.control.value.trim() }),
    };

    bridge
      .saveInitialConfig(payload)
      .then((status) => {
        options.onSaved(status);
      })
      .catch((error: unknown) => {
        errorBanner.show(error, "保存配置文件失败。");
      })
      .finally(() => {
        saving = false;
        submitBtn.disabled = false;
        submitBtn.textContent = "保存配置并继续";
      });
  });

  return card;
}
