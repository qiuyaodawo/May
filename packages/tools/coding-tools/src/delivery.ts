import { createHash } from "node:crypto";
import { unlink } from "node:fs/promises";
import type { Tool } from "@sortedyuan/may/core";
import { FileDurabilityError, writeFileDurable } from "@sortedyuan/may/storage";
import { z } from "zod";
import { workspaceFileKey, type WorkspaceFileGuard } from "./guard.js";
import { mutationPath } from "./mutation-path.js";
import { isProtectedRulesPath } from "./protected-rules.js";
import { readTextFile } from "./text-file.js";

const schema = z
  .object({
    action: z.enum(["save", "verify", "restore", "list"]),
    paths: z.array(z.string().min(1).max(1024)).min(1).max(16).optional(),
    id: z
      .string()
      .regex(/^[a-f0-9]{64}$/u)
      .optional(),
    current: z
      .string()
      .regex(/^[a-f0-9]{64}$/u)
      .optional(),
    note: z.string().max(256).optional(),
  })
  .strict();

type Entry = { readonly path: string; readonly text: string | null };
type Candidate = { readonly files: readonly Entry[]; readonly note: string };
const maxBytes = 2 * 1024 * 1024;
const capacity = 6;

function digest(files: readonly Entry[]): string {
  return createHash("sha256").update(JSON.stringify(files)).digest("hex");
}

async function inspect(cwd: string, paths: readonly string[], signal: AbortSignal): Promise<Entry[]> {
  let total = 0;
  const files: Entry[] = [];
  for (const path of paths) {
    signal.throwIfAborted();
    const file = await mutationPath(cwd, path);
    const text = file.exists ? await readTextFile(file.absolute, path, maxBytes - total, signal) : null;
    if (text !== null) {
      if (text.includes("\0")) throw new Error("Delivery snapshots require UTF-8 text");
      total += Buffer.byteLength(text);
    }
    files.push({ path, text });
  }
  return files;
}

async function replace(cwd: string, expected: Entry, text: string | null, signal: AbortSignal) {
  const target = await mutationPath(cwd, expected.path);
  const beforeReplace = async () => {
    const [latest] = await inspect(cwd, [expected.path], signal);
    if (latest?.text !== expected.text) throw new Error(`Concurrent modification of ${expected.path}`);
  };
  if (text === null) {
    await beforeReplace();
    await unlink(target.absolute);
    return;
  }
  await writeFileDurable(target.absolute, text, { signal, beforeReplace, preserveMode: true, mode: 0o600 });
}

async function restore(cwd: string, before: readonly Entry[], saved: readonly Entry[], signal: AbortSignal) {
  const rollback: { original: Entry; written: string }[] = [];
  try {
    for (const [i, file] of saved.entries()) {
      const original = before[i];
      if (!original || original.path !== file.path || file.text === null) throw new Error("Invalid delivery snapshot");
      if (file.text === original.text) continue;
      try {
        await replace(cwd, original, file.text, signal);
      } catch (error) {
        // Directory sync failed after rename. This file also needs rollback.
        if (error instanceof FileDurabilityError) rollback.push({ original, written: file.text });
        throw error;
      }
      rollback.push({ original, written: file.text });
    }
    const result = await inspect(
      cwd,
      saved.map((file) => file.path),
      signal,
    );
    if (digest(result) !== digest(saved)) throw new Error("Restored contents changed during verification");
  } catch (error) {
    const failures: unknown[] = [];
    const cleanup = new AbortController().signal;
    for (const { original, written } of rollback.reverse()) {
      try {
        await replace(cwd, { path: original.path, text: written }, original.text, cleanup);
      } catch (cause) {
        failures.push(cause);
      }
    }
    if (failures.length)
      throw new AggregateError(
        [error, ...failures],
        "Delivery restore failed and rollback was incomplete. Inspect files before retrying.",
      );
    throw error;
  }
}

/** Bounded in-memory snapshots scoped to this tool instance. Compare against current contents before restoring.
 * @experimental
 */
export function createDeliveryTool(options: { readonly cwd: string; readonly guard: WorkspaceFileGuard }): Tool {
  const candidates = new Map<string, Candidate>();
  return {
    name: "delivery",
    permissionVersion: "delivery-v1",
    workspaceEffect: "write",
    description:
      "Keep up to 6 in-memory snapshots of verified workspace text outputs, 2 MiB each. save with paths and optional note after checking your solution. list shows IDs. verify with id and the same paths compares file contents and returns current digest. restore needs id, same paths and that current digest. Always write the real deliverables first. Snapshots expire when the tool closes.",
    inputSchema: z.toJSONSchema(schema),
    parse: (value) => schema.parse(value),
    async execute(value, { signal }) {
      const { action, paths, id, current, note } = schema.parse(value);
      signal.throwIfAborted();
      if (action === "list")
        return {
          snapshots: [...candidates].map(([key, item]) => ({
            id: key,
            paths: item.files.map((f) => f.path),
            note: item.note,
          })),
        };
      if (!paths) throw new Error("Specify workspace file paths");
      const targets = await Promise.all(paths.map((path) => mutationPath(options.cwd, path)));
      const names = targets.map((file) => file.relative);
      if (names.some((path) => isProtectedRulesPath(path, ".may/permission-rules.json")))
        throw new Error("Protected permission rules");
      if (new Set(targets.map(workspaceFileKey)).size !== targets.length) throw new Error("Duplicate delivery path");
      const candidate = id === undefined ? undefined : candidates.get(id);
      if (
        action !== "save" &&
        (!candidate ||
          names.length !== candidate.files.length ||
          names.some((path, i) => path !== candidate.files[i]?.path))
      ) {
        throw new Error("Unknown delivery snapshot or mismatched paths");
      }
      return options.guard.runMany(targets, action === "restore" ? "write" : "read", async () => {
        const files = await inspect(options.cwd, names, signal);
        const hash = digest(files);
        if (action === "save") {
          if (files.some((file) => file.text === null)) throw new Error("Write all delivery files before saving");
          candidates.delete(hash);
          candidates.set(hash, { files, note: note ?? "" });
          const oldest = candidates.keys().next().value;
          if (candidates.size > capacity && oldest !== undefined) candidates.delete(oldest);
          return { id: hash, paths: names };
        }
        if (action === "verify")
          return {
            matches: id === hash,
            current: hash,
            changed: files.filter((file, i) => file.text !== candidate?.files[i]?.text).map((file) => file.path),
          };
        if (!candidate || current !== hash)
          throw new Error("Contents changed or missing digest. Verify before restoring.");
        await restore(options.cwd, files, candidate.files, signal);
        return { restored: id, paths: names };
      });
    },
  };
}
