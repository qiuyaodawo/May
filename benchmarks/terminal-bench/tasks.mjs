import { readdirSync } from "node:fs";

export function localTasks(directory, defaultName) {
  const local = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/u.test(entry.name))
    .map((entry) => entry.name);
  // Never silently replace a missing default with another locally present task.
  return [defaultName, ...local.filter((name) => name !== defaultName)];
}

export function verifyArtifacts(files, manifest) {
  return (
    files.length > 0 &&
    files.every((file) =>
      manifest.some(
        (entry) =>
          entry.source === file &&
          entry.status === "ok" &&
          entry.type === "file" &&
          (entry.service == null || entry.service === "main"),
      ),
    )
  );
}

// Keep aggregate verifier evidence only. Reasons can contain private test cases.
export function verifierMetrics(task, details) {
  const checks = details?.reward?.components?.flatMap((component) => component.detail?.criteria ?? []);
  if (!checks?.length) return {};
  const result = { checksPassed: checks.filter((check) => check.value === 1).length, checksTotal: checks.length };
  if (task !== "sound-change-cascade") return result;
  for (const group of ["train", "hidden"]) {
    const check = checks.find((entry) => entry.name === "test_" + group + "_exact_match");
    if (check?.value === 1) {
      result[group + "MatchRate"] = 1;
      continue;
    }
    const match = /^(\d+)\/(\d+) (train|hidden test) pairs failed\.(?:\r?\n|$)/u.exec(check?.reasoning);
    if (check?.value !== 0 || !match || !match[3].startsWith(group)) continue;
    const failed = Number(match[1]);
    const total = Number(match[2]);
    if (!Number.isSafeInteger(total) || failed < 1 || failed > total) continue;
    result[group + "Matches"] = { matched: total - failed, total };
    result[group + "MatchRate"] = (total - failed) / total;
  }
  return result;
}
