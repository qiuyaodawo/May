import { loadMayConfig } from "@sortedyuan/config";
import { selectLiveModelProfile } from "@sortedyuan/test-support";

const config = await loadMayConfig();

export function liveModelProfile() {
  return selectLiveModelProfile(config);
}
