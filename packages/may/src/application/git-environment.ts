const secretEnvironmentPattern = /(?:TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY|APIKEY)/iu;
const guardedGitEnvironmentKeys = new Set(["editor", "pager", "prefix", "ssh_askpass", "visual"]);

export function sanitizedGitEnv(allowEnvironment: readonly string[] = []): Record<string, string> {
  const allowed = new Set(allowEnvironment.map((name) => name.toLowerCase().trim()));
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined || secretEnvironmentPattern.test(key)) continue;
    const normalized = key.toLowerCase().trim();
    if (!allowed.has(normalized) && (normalized.startsWith("git_") || guardedGitEnvironmentKeys.has(normalized))) {
      continue;
    }
    env[key] = value;
  }
  return env;
}
