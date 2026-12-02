import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const EXAMPLES_DIR = path.join(ROOT, "examples");

function walkExampleScripts(directory) {
  const results = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) results.push(...walkExampleScripts(full));
    else if (entry.isFile() && entry.name.endsWith(".mjs")) results.push(full);
  }
  return results;
}

function parseNamedRelativeImports(source) {
  const imports = [];
  const pattern = /import\s*\{([^}]+)\}\s*from\s*["'](\.[^"']+)["']/gu;
  for (const match of source.matchAll(pattern)) {
    const names = match[1]
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
      .map((item) => item.split(/\s+as\s+/u)[0].trim());
    imports.push({ specifier: match[2], names });
  }
  return imports;
}

test("all example scripts have valid syntax and import existing exports from local dist targets", async () => {
  const files = walkExampleScripts(EXAMPLES_DIR);
  assert.ok(files.length > 0, "Expected at least one example script under examples/");
  for (const file of files) {
    execFileSync(process.execPath, ["--check", file], { cwd: ROOT, stdio: "pipe" });
    const source = readFileSync(file, "utf8");
    for (const { specifier, names } of parseNamedRelativeImports(source)) {
      const target = path.resolve(path.dirname(file), specifier);
      const moduleNamespace = await import(pathToFileURL(target).href);
      for (const name of names) {
        assert.ok(
          Object.hasOwn(moduleNamespace, name),
          `${path.relative(ROOT, file)} imports missing export "${name}" from "${specifier}"`,
        );
      }
    }
  }
});
