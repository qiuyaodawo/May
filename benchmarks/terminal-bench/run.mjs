import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, openSync, closeSync } from "node:fs";
import { join, relative } from "node:path";
import { options, read, root, runtime, suite, work } from "./profiles.mjs";
import { localTasks, verifyArtifacts, verifierMetrics } from "./tasks.mjs";
import { experiment, metrics, save } from "./experiment.mjs";
import { scripted } from "./transport-fixture.mjs";

const [command, ...args] = process.argv.slice(2);
if (!["run", "smoke"].includes(command))
  throw Error("Usage: node benchmarks/terminal-bench/run.mjs run --variants D --tasks sound-change-cascade --repeat 1");
const base = runtime().source.base;
const checkout = ".test-output/" + base + "/official";
const selected = options(args, localTasks(join(root, checkout, "tasks"), suite), command === "smoke");
if (command === "smoke" && selected.live) throw Error("smoke mode cannot use a live model");
const distro = process.env.MAY_TB_DISTRO || "Ubuntu-22.04";
const tasks = JSON.parse(
  execFileSync(
    "wsl.exe",
    [
      "-d",
      distro,
      "--exec",
      ".test-output/" + base + "/venv/bin/python",
      "-B",
      "benchmarks/terminal-bench/task_info.py",
      checkout,
      ...selected.tasks,
    ],
    { cwd: root, encoding: "utf8", windowsHide: true },
  ),
);
const maybe = (path) => (existsSync(path) ? read(path) : null);

async function trial({ connection, build, current, record, id, name, dir }) {
  save(join(dir, "agent.json"), {
    id: "maybecode",
    name: "MaybeCode",
    version: build.source.version,
    description: "May terminal agent",
    distribution: {
      local: {
        cmd: "/opt/may/bin/node",
        args: ["/opt/may/node_modules/@sortedyuan/maybecode/dist/bin.js", "acp", "--config", "/opt/may/config.json"],
      },
    },
  });
  if (current.source.base !== base) throw Error("The prepared runtime changed after task validation");
  const archive = relative(join(work, ".."), build.archive).replaceAll("\\", "/");
  const log = openSync(join(dir, "launch.log"), "wx");
  let code;
  try {
    const proc = spawn(
      "wsl.exe",
      [
        "-d",
        distro,
        "-u",
        "root",
        "--exec",
        "unshare",
        "--mount",
        "bash",
        "benchmarks/terminal-bench/launch.sh",
        current.source.base,
        id,
        name,
        archive,
        record.task,
        record.taskChecksum,
        String(record.agentTimeoutSeconds),
      ],
      {
        cwd: root,
        stdio: ["ignore", log, log],
        windowsHide: true,
        env: { ...process.env, MAY_TB_CONNECTION: JSON.stringify(connection), WSLENV: "MAY_TB_CONNECTION/u" },
      },
    );
    [code] = await once(proc, "exit");
  } finally {
    closeSync(log);
  }
  const jobs = join(dir, "jobs");
  const dirs = (path) =>
    readdirSync(path, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => join(path, e.name));
  const trials = existsSync(jobs)
    ? dirs(jobs)
        .flatMap(dirs)
        .filter((p) => existsSync(join(p, "result.json")))
    : [];
  if (trials.length !== 1) throw Error("No unambiguous Harbor result. Inspect launch.log");
  const path = trials[0];
  const result = read(join(path, "result.json"));
  if (result.task_name !== "terminal-bench/" + record.task || result.task_checksum !== record.taskChecksum)
    throw Error("Harbor task identity or checksum mismatch");
  const summary = maybe(join(path, "agent/acp-summary.json"));
  const usage = maybe(join(path, "agent/may-usage.json"));
  const artifacts = maybe(join(path, "artifacts/manifest.json")) ?? [];
  const delivered = verifyArtifacts(record.taskArtifacts, artifacts);
  const reward = result.verifier_result?.rewards?.reward ?? null;
  const error =
    result.exception_info?.exception_type ??
    summary?.error?.type ??
    (code !== 0 || !summary || reward === null ? "IncompleteHarborTrial" : undefined);
  return {
    ...metrics({ summary, usage }),
    ...verifierMetrics(record.task, maybe(join(path, "verifier/reward-details.json"))),
    delivered,
    reward,
    error,
    costUsd: result.agent_result?.cost_usd ?? null,
    trial: relative(dir, path),
  };
}

await experiment({
  options: selected,
  tasks,
  mode: selected.live ? "terminal-bench" : "transport-only",
  trial,
  fixture: selected.live ? undefined : () => scripted([{ name: "shell", input: { command: "pwd" } }]),
});
