import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const LIMIT_BYTES = 20_000;
const BASELINE = "scripts/file-size-baseline.json";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function git(...args) {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

function readJsonFromGit(spec) {
  try {
    return JSON.parse(git("show", spec));
  } catch {
    return undefined;
  }
}

function readBaseline(stagedMode) {
  if (stagedMode) {
    const indexed = readJsonFromGit(`:${BASELINE}`);
    if (Array.isArray(indexed)) return indexed;
  }
  return JSON.parse(readFileSync(path.join(ROOT, BASELINE), "utf8"));
}

function stagedPaths(filter) {
  return git("diff", "--cached", "--name-only", `--diff-filter=${filter}`, "-z").split("\0").filter(Boolean);
}

function trackedPaths() {
  return git("ls-files", "-z").split("\0").filter(Boolean);
}

const AGENT_DOCUMENT_NAMES = new Set(["AGENTS.md", "CLAUDE.md", "SKILL.md"]);
// Keep in sync with the guides linked from the root AGENTS.md.
const AGENT_GUIDES = new Set(["docs/zh-CN/guides/repository-development.md", "docs/zh-CN/guides/npm-release.md"]);

function isAgentDocument(filePath) {
  return AGENT_DOCUMENT_NAMES.has(filePath.split("/").at(-1)) || AGENT_GUIDES.has(filePath);
}

// Lockfiles, generated reports and records, and documents written for people: agents do not read these whole.
export function isExempt(filePath) {
  return (
    filePath === "pnpm-lock.yaml" ||
    filePath === "scripts/api-stability.json" ||
    filePath === BASELINE ||
    filePath.startsWith("api/") ||
    filePath.startsWith("docs/i18n/") ||
    filePath.endsWith(".schema.json") ||
    (filePath.endsWith(".md") && !isAgentDocument(filePath))
  );
}

export function checkFileSizeEntries(entries, baselineEntries, options = {}) {
  const baseline = new Set(baselineEntries);
  const failures = [];
  for (const { filePath, bytes } of entries) {
    if (isExempt(filePath)) continue;
    if (bytes > LIMIT_BYTES && !baseline.has(filePath)) {
      failures.push(
        `${filePath} is ${bytes} bytes (about ${Math.ceil(bytes / 4)} tokens); the limit is ${LIMIT_BYTES} bytes (5,000 tokens). ` +
          "Divide it into several files by responsibility, then commit again.",
      );
    }
    if (bytes <= LIMIT_BYTES && baseline.has(filePath)) {
      failures.push(`${filePath} is now within the limit (${bytes} bytes). Remove it from ${BASELINE}.`);
    }
  }
  for (const deleted of options.deletedPaths ?? []) {
    if (baseline.has(deleted)) failures.push(`${deleted} is deleted. Remove it from ${BASELINE}.`);
  }
  if (options.previousBaselineEntries) {
    const previous = new Set(options.previousBaselineEntries);
    for (const entry of baselineEntries) {
      if (!previous.has(entry)) {
        failures.push(`Adding ${entry} to ${BASELINE} is forbidden. Divide the file instead.`);
      }
    }
  }
  return failures;
}

if (
  import.meta.url === `file:///${process.argv[1]?.replaceAll("\\", "/")}` ||
  process.argv[1]?.endsWith("check-file-size.mjs")
) {
  const allMode = process.argv.includes("--all");
  const baselineEntries = readBaseline(!allMode);
  const entries = [];
  const deletedPaths = [];
  let previousBaselineEntries;

  if (allMode) {
    const tracked = new Set(trackedPaths());
    for (const filePath of tracked) {
      if (isExempt(filePath)) continue;
      const absolute = path.join(ROOT, filePath);
      if (!existsSync(absolute)) {
        deletedPaths.push(filePath);
        continue;
      }
      entries.push({ filePath, bytes: statSync(absolute).size });
    }
    for (const entry of baselineEntries) {
      if (!tracked.has(entry) || !existsSync(path.join(ROOT, entry))) deletedPaths.push(entry);
    }
  } else {
    const staged = stagedPaths("ACMR");
    if (staged.includes(BASELINE)) {
      const headBaseline = readJsonFromGit(`HEAD:${BASELINE}`);
      if (Array.isArray(headBaseline)) previousBaselineEntries = headBaseline;
    }
    for (const filePath of staged) {
      if (isExempt(filePath)) continue;
      entries.push({ filePath, bytes: Number(git("cat-file", "-s", `:${filePath}`)) });
    }
    deletedPaths.push(...stagedPaths("D"));
  }

  const failures = checkFileSizeEntries(entries, baselineEntries, {
    deletedPaths,
    previousBaselineEntries,
  });

  if (failures.length > 0) {
    console.error(`File size check failed:\n${failures.map((failure) => `- ${failure}`).join("\n")}`);
    process.exit(1);
  }
}
