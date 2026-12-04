import { resolve } from "node:path";
import { createPatch, diffLines } from "diff";
import { omitUndefined } from "@sortedyuan/may/core";
import { literalPath, regularFile, type GitRepositoryFiles } from "./git-repo.js";
import type { GitDiffFile, GitWorkspaceDiff } from "./git-workspace-types.js";

export async function readGitDiff(
  repo: GitRepositoryFiles,
  options: { readonly from: string; readonly to?: string; readonly file?: string },
): Promise<GitWorkspaceDiff> {
  const { reader, repository } = repo;
  const from = await repo.resolveCommit(options.from);
  const to = options.to === undefined ? undefined : await repo.resolveCommit(options.to);
  const file = options.file === undefined ? undefined : repo.relativeFile(options.file);
  const paths = file === undefined ? [] : [literalPath(file)];
  const args = ["--no-ext-diff", "--no-textconv", "--find-renames", from, ...(to === undefined ? [] : [to])];
  const names = await reader.diffSummary(["--name-status", ...args, "--", ...paths]);
  const files: GitDiffFile[] = [];
  for (const entry of names.files) {
    if (repo.excluded(entry.file) || ("from" in entry && entry.from !== undefined && repo.excluded(entry.from)))
      continue;
    const selection = [
      literalPath(entry.file),
      ...("from" in entry && entry.from !== undefined ? [literalPath(entry.from)] : []),
    ];
    const stats = await reader.diffSummary(["--numstat", ...args, "--", ...selection]);
    const patch = await reader.diff([...args, "--", ...selection]);
    if (patch === "") throw new Error(`Git diff file path could not be resolved: ${entry.file}`);
    const status = "status" in entry ? diffStatus(entry.status) : "unknown";
    files.push({
      path: entry.file,
      ...("from" in entry && entry.from !== undefined ? { previousPath: entry.from } : {}),
      status,
      patch,
      binary: stats.files.some((file) => file.binary),
      insertions: stats.insertions,
      deletions: stats.deletions,
    });
  }
  const untracked =
    to === undefined
      ? (await reader.status(["--untracked-files=all"])).not_added.filter(
          (path) => !repo.excluded(path) && (file === undefined || path === file),
        )
      : [];
  for (const path of untracked) {
    await repo.assertFileParents(path);
    const current = await regularFile(resolve(repository, path));
    if (current === undefined) throw new Error("Untracked file disappeared while reading its changes");
    const binary = current.content.includes(0);
    const text = binary ? "" : current.content.toString("utf8");
    files.push({
      path,
      status: "untracked",
      binary,
      patch: binary ? "" : createPatch(path, "", text),
      insertions: binary
        ? 0
        : diffLines("", text).reduce((count, part) => count + (part.added ? (part.count ?? 0) : 0), 0),
      deletions: 0,
    });
  }
  return omitUndefined({
    from,
    to,
    patch: files.map((file) => file.patch).join("\n"),
    files,
    insertions: files.reduce((count, file) => count + file.insertions, 0),
    deletions: files.reduce((count, file) => count + file.deletions, 0),
    untracked,
  });
}

function diffStatus(value: unknown): GitDiffFile["status"] {
  switch (value) {
    case "A":
      return "added";
    case "D":
      return "deleted";
    case "M":
      return "modified";
    case "R":
      return "renamed";
    case "C":
      return "copied";
    case "T":
      return "typechanged";
    default:
      return "unknown";
  }
}
