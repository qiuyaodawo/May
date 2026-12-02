import { chmod, lstat, mkdir, mkdtemp, readdir, realpath, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import type { Tool } from "@sortedyuan/may/core";
import { z } from "zod";
import { atomicWriteText } from "./atomic-write.js";
import { CodingToolError } from "./errors.js";
import type {
  WorkspaceFileFeedback,
  WorkspaceFileFeedbackResult,
  WorkspaceFileFeedbackTicket,
} from "./file-feedback.js";
import { workspaceFileKey, type WorkspaceFileGuard } from "./guard.js";
import { mutationPath } from "./mutation-path.js";
import { applyWithGit, patchPaths } from "./patch-git.js";
import { readTextFile } from "./text-file.js";

const input = z.object({ patch: z.string().min(1) }).strict();
const maximum = 1024 * 1024;

/** @experimental */
export interface ApplyPatchToolOptions {
  readonly cwd: string;
  readonly guard?: WorkspaceFileGuard;
  readonly fileFeedback?: WorkspaceFileFeedback;
}

/** @experimental */
export interface ApplyPatchToolOutput {
  readonly files: readonly { readonly path: string; readonly kind: "added" | "modified" | "deleted" }[];
  readonly diagnostics?: Readonly<Record<string, WorkspaceFileFeedbackResult["diagnostics"]>>;
}

/** @experimental */
export function createApplyPatchTool(
  options: ApplyPatchToolOptions,
): Tool<{ readonly patch: string }, ApplyPatchToolOutput> {
  let previous: Promise<unknown> = Promise.resolve();
  return {
    name: "apply_patch",
    workspaceEffect: "write",
    description:
      "Apply a unified Git patch to regular UTF-8 workspace files. Every hunk must apply before publication.",
    inputSchema: z.toJSONSchema(input),
    parse: (value) => input.parse(value),
    async execute({ patch }, context) {
      if (Buffer.byteLength(patch) > maximum || patch.includes("\u0000")) {
        throw new CodingToolError("CODING_TOOL_PATCH_INVALID", "apply_patch: expected at most 1 MiB of UTF-8 text");
      }
      context.signal.throwIfAborted();
      const workspace = await realpath(options.cwd);
      const stage = await mkdtemp(join(tmpdir(), "may-patch-"));
      try {
        const strip =
          /^diff --git /mu.test(patch) ||
          /^--- (?:a\/[^\r\n]+|\/dev\/null)\r?\n\+\+\+ b\//mu.test(patch) ||
          /^--- a\/[^\r\n]+\r?\n\+\+\+ \/dev\/null/mu.test(patch)
            ? "-p1"
            : "-p0";
        const paths = patchPaths(await applyWithGit(stage, patch, [strip, "--numstat", "-z"], context.signal));
        const targets = await Promise.all(paths.map((path) => mutationPath(workspace, path, true)));
        if (new Set(targets.map(workspaceFileKey)).size !== targets.length) {
          throw new CodingToolError(
            "CODING_TOOL_PATCH_INVALID",
            "apply_patch: patch targets must be distinct workspace files",
          );
        }
        const run = () => stageAndWrite(workspace, stage, targets, patch, strip, options.fileFeedback, context.signal);
        const result =
          options.guard === undefined ? previous.then(run, run) : options.guard.runMany(targets, "write", run);
        previous = result.then(
          () => undefined,
          () => undefined,
        );
        const { files, tickets } = await result;
        const diagnostics = await Promise.all(
          tickets.map(async ([path, ticket]) => [path, (await ticket.result(context.signal)).diagnostics] as const),
        );
        return { files, ...(diagnostics.length === 0 ? {} : { diagnostics: Object.fromEntries(diagnostics) }) };
      } finally {
        await rm(stage, { force: true, recursive: true });
      }
    },
  };
}

type PatchPath = Awaited<ReturnType<typeof mutationPath>>;
type Snapshot = { readonly text: string; readonly mode: number };

async function snapshot(path: PatchPath, signal: AbortSignal): Promise<Snapshot | undefined> {
  if (!path.exists) return undefined;
  const text = await readTextFile(path.absolute, path.relative, maximum, signal);
  if (text.includes("\u0000")) throw new CodingToolError("CODING_TOOL_PATCH_INVALID", `Binary file: ${path.relative}`);
  return { text, mode: (await lstat(path.absolute)).mode & 0o777 };
}

async function stageAndWrite(
  workspace: string,
  stage: string,
  targets: readonly PatchPath[],
  patch: string,
  strip: string,
  feedback: WorkspaceFileFeedback | undefined,
  signal: AbortSignal,
) {
  const tracked = new Set(targets.map((target) => target.relative));
  const before = new Map<string, Snapshot | undefined>();
  let bytes = 0;
  for (const target of targets) {
    const current = await mutationPath(workspace, target.relative, true);
    const original = await snapshot(current, signal);
    before.set(target.relative, original);
    const path = join(stage, target.relative);
    if (original === undefined) continue;
    bytes += Buffer.byteLength(original.text);
    if (bytes > 8 * maximum) throw new RangeError("Patch exceeds total source byte limit");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, original.text, { flag: "wx", mode: original.mode });
    await chmod(path, original.mode);
  }
  const summary = await applyWithGit(stage, patch, [strip, "--summary"], signal);
  if (/^\s*(?:rename|copy|mode change)|\bmode (?:120000|160000)\b/mu.test(summary)) {
    throw new CodingToolError("CODING_TOOL_PATCH_INVALID", "apply_patch: unsupported file mode, rename, or copy");
  }
  await applyWithGit(stage, patch, [strip], signal);
  for (const entry of await readdir(stage, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const path = relative(stage, join(entry.parentPath, entry.name)).replaceAll("\\", "/");
    if (!entry.isFile() || !tracked.has(path)) throw new Error(`Patch produced an unexpected entry: ${path}`);
  }
  const changes = [];
  for (const target of targets) {
    const updated = await snapshot(await mutationPath(stage, target.relative, true), signal);
    const original = before.get(target.relative);
    if (updated !== undefined && original === undefined && (updated.mode & 0o111) !== 0) {
      throw new CodingToolError("CODING_TOOL_PATCH_INVALID", `Cannot add an executable file: ${target.relative}`);
    }
    if (updated?.text === original?.text) continue;
    const current = await snapshot(await mutationPath(workspace, target.relative, true), signal);
    if (current?.text !== original?.text || current?.mode !== original?.mode)
      throw new Error(`File changed: ${target.relative}`);
    changes.push({ target, original, updated });
  }

  const directories = new Set<string>();
  const applied: typeof changes = [];
  try {
    signal.throwIfAborted();
    for (const change of changes) {
      const { target, updated } = change;
      const current = await mutationPath(workspace, target.relative, true);
      for (const parent of current.missingParents) {
        await mkdir(parent);
        directories.add(parent);
      }
      if (updated === undefined) await unlink(target.absolute);
      else {
        await atomicWriteText(target.absolute, updated.text, signal);
        if (change.original !== undefined) await chmod(target.absolute, change.original.mode);
      }
      applied.push(change);
    }
  } catch (error) {
    const failures: unknown[] = [error];
    const rollback = new AbortController().signal;
    for (const { target, original, updated } of applied.reverse()) {
      try {
        const current = await snapshot(await mutationPath(workspace, target.relative), rollback);
        if (current?.text !== updated?.text) throw new Error(`File changed during patch recovery: ${target.relative}`);
        if (original === undefined) await unlink(target.absolute);
        else {
          await atomicWriteText(target.absolute, original.text, rollback);
          await chmod(target.absolute, original.mode);
        }
      } catch (restoreError) {
        failures.push(restoreError);
      }
    }
    for (const directory of [...directories].reverse()) {
      try {
        await rmdir(directory);
      } catch (restoreError) {
        failures.push(restoreError);
      }
    }
    if (failures.length > 1) throw new AggregateError(failures, "Patch failed and rollback was incomplete");
    throw error;
  }

  const files: ApplyPatchToolOutput["files"] = changes.map(({ target, original, updated }) => ({
    path: target.relative,
    kind: original === undefined ? "added" : updated === undefined ? "deleted" : "modified",
  }));
  const tickets: [string, WorkspaceFileFeedbackTicket][] = [];
  for (const { target, updated } of changes) {
    if (updated === undefined) continue;
    const ticket = feedback?.record(target, updated.text);
    if (ticket !== undefined) tickets.push([target.relative, ticket]);
  }
  return { files, tickets };
}
