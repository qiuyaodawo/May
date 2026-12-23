import { loadMayConfig } from "@sortedyuan/config";
import { createBuiltinProviderModel, selectProviderModel } from "@sortedyuan/providers";
import { fileURLToPath } from "node:url";
import { createCollaborationSuite } from "./experiment.mjs";

const selection = selectProviderModel(await loadMayConfig({ path: process.env.MAY_CONFIG_PATH }));
export const { registry, experiment } = createCollaborationSuite({
  id: process.env.MAY_EVAL_EXAMPLE_ID ?? "collaboration",
  repetitions: Number(process.env.MAY_EVAL_REPETITIONS ?? 3),
  modelId: `${selection.profile}:${selection.adapter}:${selection.model}`,
  createModel: () => createBuiltinProviderModel(selection),
  rootDirectory: fileURLToPath(new URL("../../../../.test-output/collaboration-workspaces/", import.meta.url)),
});
