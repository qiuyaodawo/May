import { mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { createPatch } from "diff";
import { writeFileDurable } from "@sortedyuan/may/storage";
import { fingerprint, literalPath, regularFile, type GitRepositoryFiles } from "./git-repo.js";
import {
  GitWorkspaceConflictError,
  type GitCheckpoint,
  type GitRestoreFile,
  type GitRestorePreview,
} from "./git-workspace-types.js";

type PreparedRestoreFile = Omit<GitRestoreFile, "targetMode" | "contentBase64"> &
  (
    | { readonly targetMode?: never; readonly contentBase64?: never }
    | { readonly targetMode: "100644" | "100755"; readonly contentBase64: string }
  );

interface PreparedRestorePreview extends GitRestorePreview {
  readonly files: readonly PreparedRestoreFile[];
}

export async function prepareGitRestore(
  repo: GitRepositoryFiles,
  workspace: string,
  checkpoint: GitCheckpoint,
  paths: readonly string[],
): Promise<PreparedRestorePreview> {
  if (!checkpoint.commit || checkpoint.status === "failed" || checkpoint.status === "uncommitted")
    throw new Error("Checkpoint has no complete file version");
  const commit = await repo.resolveCommit(checkpoint.commit);
  if (paths.length === 0) throw new Error("File restoration requires an explicit path selection");
  const files: PreparedRestoreFile[] = [];
  for (const input of [...new Set(paths)]) {
    const path = repo.relativeFile(input);
    if (repo.excluded(path)) throw new Error("Excluded files cannot be restored through a checkpoint preview");
    await repo.assertFileParents(path);
    const before = await regularFile(resolve(repo.repository, path));
    const mode = (await repo.reader.raw(["ls-tree", "--format=%(objectmode)", commit, "--", literalPath(path)])).trim();
    if (mode !== "" && mode !== "100644" && mode !== "100755")
      throw new Error(`Historical file type cannot be restored: ${path}`);
    const beforeFingerprint =
      before === undefined ? {} : { beforeFingerprint: fingerprint(before.content, before.mode) };
    if (mode === "") {
      const binary = before?.content.includes(0) ?? false;
      const patch = binary ? "" : createPatch(path, before?.content.toString("utf8") ?? "", "");
      files.push({ path, ...beforeFingerprint, binary, patch });
      continue;
    }
    const after = await repo.reader.showBuffer([`${commit}:${path}`]);
    const binary = (before?.content.includes(0) ?? false) || after.includes(0);
    const patch = binary ? "" : createPatch(path, before?.content.toString("utf8") ?? "", after.toString("utf8"));
    files.push({
      path,
      ...beforeFingerprint,
      targetMode: mode,
      contentBase64: after.toString("base64"),
      binary,
      patch,
    });
  }
  return { checkpointId: checkpoint.id, commit, workspace, files };
}

export async function applyGitRestore(
  repo: GitRepositoryFiles,
  expected: PreparedRestorePreview,
  preview: GitRestorePreview,
): Promise<readonly string[]> {
  if (expected.commit !== preview.commit || expected.files.length !== preview.files.length)
    throw new GitWorkspaceConflictError("File restoration version has changed");
  for (const [index, current] of expected.files.entries()) {
    const reviewed = preview.files[index];
    if (
      reviewed === undefined ||
      current.path !== reviewed.path ||
      current.beforeFingerprint !== reviewed.beforeFingerprint ||
      current.targetMode !== reviewed.targetMode ||
      current.contentBase64 !== reviewed.contentBase64
    ) {
      throw new GitWorkspaceConflictError(`File changed after restoration preview: ${current.path}`);
    }
  }
  const changed: string[] = [];
  for (const file of expected.files) {
    const target = resolve(repo.repository, file.path);
    await repo.assertFileParents(file.path);
    const current = await regularFile(target);
    if ((current === undefined ? undefined : fingerprint(current.content, current.mode)) !== file.beforeFingerprint)
      throw new GitWorkspaceConflictError(`File changed during restoration: ${file.path}`);
    if (file.targetMode === undefined) {
      if (current !== undefined) {
        await rm(target);
        changed.push(file.path);
      }
      continue;
    }
    const content = Buffer.from(file.contentBase64, "base64");
    if (current?.content.equals(content) && (process.platform === "win32" || current.mode === file.targetMode))
      continue;
    await mkdir(resolve(target, ".."), { recursive: true });
    await writeFileDurable(target, content, file.targetMode === "100755" ? 0o755 : 0o644);
    changed.push(file.path);
  }
  return changed;
}
