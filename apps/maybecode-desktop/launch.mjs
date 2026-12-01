import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const electronBin = require("electron");
const entry = resolve(here, "dist/main/index.js");

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(String(electronBin), [entry, ...process.argv.slice(2)], {
  stdio: "inherit",
  env,
});

child.once("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 0);
});
