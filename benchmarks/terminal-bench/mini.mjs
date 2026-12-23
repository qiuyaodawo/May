import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, linkSync, mkdirSync, openSync, closeSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { options, hash } from "./profiles.mjs";
import { experiment, metrics, save } from "./experiment.mjs";
import { scripted } from "./transport-fixture.mjs";

const tasks = {
  totals: {
    instruction:
      "Read input.json, a list of [account, signed amount] entries. Sum the amounts for each account. Write only a JSON object mapping each account to its net amount to answer.json. Check your result.",
    input: [
      ["red", 10],
      ["blue", -4],
      ["gold", 6],
      ["blue", 1],
      ["red", -2],
      ["gold", -6],
    ],
    expected: { red: 8, blue: -3, gold: 0 },
  },
  order: {
    instruction:
      "In input.json each key is a build target and its value lists its prerequisites. Write a JSON array containing all targets in build order to answer.json. At each step choose the alphabetically first ready target. Check your result.",
    input: {
      test: ["compile", "lint"],
      lint: ["deps"],
      bundle: ["test"],
      compile: ["deps"],
      deps: [],
      release: ["bundle", "docs"],
      docs: [],
    },
    expected: ["deps", "compile", "docs", "lint", "test", "bundle", "release"],
  },
  handoff: {
    instruction: [
      "Reconcile two warehouses. input.json lists signed inventory changes for each warehouse.",
      "You must use delegate_tasks to assign the independent west warehouse analysis to a worker with files: [].",
      "Tell the worker to use only the read tool on input.json, report the west net change with arithmetic, and never write files or use shell.",
      "Wait for that report. As the main Agent, use read on input.json, check the worker's arithmetic and compute east yourself.",
      "Then use write yourself to save only a JSON object to answer.json. Use keys west, east and total with integer values. total is their sum.",
      "Use read on answer.json to verify your result before finishing.",
    ].join(" "),
    input: { west: [17, -8, 4, -12, 5, 7], east: [-6, 13, -7, 0, -11, 2] },
    expected: { west: 13, east: -9, total: 4 },
  },
};

function fixture(task) {
  return scripted([
    { name: "shell", input: { command: "cat input.json" } },
    { name: "write", input: { path: "answer.json", content: JSON.stringify(tasks[task].expected) } },
  ]);
}

const images = new Map();
async function setup({ current, baseline, base, directory, records }) {
  for (const build of [current, baseline]) {
    if (!build || !records.some((r) => r.source.sha256 === build.source.sha256)) continue;
    if (images.has(build.source.sha256)) continue;
    const context = join(directory, build.source.sha256);
    mkdirSync(context);
    for (const name of ["mini.Dockerfile", "mini.py", "usage.py", "launch-agent.sh"])
      copyFileSync(join(import.meta.dirname, name), join(context, name));
    linkSync(build.archive, join(context, "runtime.tar"));
    linkSync(join(base, "runner.tar"), join(context, "runner.tar"));
    copyFileSync(
      join(base, "venv/lib/python3.12/site-packages/harbor/agents/installed/acp_runner.py"),
      join(context, "acp_runner.py"),
    );
    const imageKey = createHash("sha256").update(build.source.sha256);
    for (const file of ["mini.Dockerfile", "mini.py", "usage.py", "launch-agent.sh", "runner.tar", "acp_runner.py"])
      imageKey.update(hash(join(context, file)));
    const tag = "may-terminal-mini:" + imageKey.digest("hex");
    if (spawnSync("docker", ["image", "inspect", tag], { windowsHide: true, stdio: "ignore" }).status !== 0)
      execFileSync("docker", ["build", "--pull=false", "--tag", tag, "-f", join(context, "mini.Dockerfile"), context], {
        windowsHide: true,
        stdio: "inherit",
      });
    images.set(build.source.sha256, tag);
  }
}

async function trial({ connection, record, build, id, name, dir }) {
  const { input, instruction, expected } = tasks[record.task];
  record.taskChecksum = hash(join(import.meta.dirname, "mini.mjs"));
  const container = "may-" + id + "-" + name.toLowerCase();
  const fd = openSync(join(dir, "agent.log"), "wx");
  let child;
  try {
    child = spawn(
      "docker",
      ["run", "--rm", "--init", "--cpus=2", "--memory=2g", "--name", container, "-i", images.get(build.source.sha256)],
      { stdio: ["pipe", "pipe", fd], windowsHide: true, timeout: 360000 },
    );
    const data = [];
    let size = 0;
    child.stdout.on("data", (buf) => {
      size += buf.length;
      if (size > 12 * 1024 * 1024) {
        child.kill();
        return;
      }
      data.push(buf);
    });
    child.stdin.on("error", () => child.kill());
    child.stdin.end(JSON.stringify({ connection, input, instruction, handoff: record.task === "handoff" }));
    const [code] = await once(child, "close");
    if (code !== 0) throw Error("Docker mini trial failed. Inspect agent.log");
    const token = connection.providers.local.apiKey;
    const {
      usage,
      summary,
      code: agentCode,
      events,
      answer,
    } = JSON.parse(Buffer.concat(data).toString().replaceAll(token, "[redacted]"));
    save(join(dir, "summary.json"), summary);
    if (events) writeFileSync(join(dir, "acp-events.jsonl"), events);
    let matched = false;
    if (typeof answer === "string") {
      writeFileSync(join(dir, "answer.json"), answer);
      try {
        matched = isDeepStrictEqual(JSON.parse(answer), expected);
      } catch {
        /* Invalid JSON fails acceptance. */
      }
    }
    const error =
      summary.error?.type ?? (agentCode !== 0 || !summary.prompt_response ? "IncompleteAgentRun" : undefined);
    return {
      ...metrics({ summary, usage }),
      error,
      reward: Number(matched),
      delivered: answer !== null,
      costUsd: null,
    };
  } finally {
    closeSync(fd);
    if (child?.exitCode !== 0) spawnSync("docker", ["rm", "-f", container], { windowsHide: true, timeout: 15000 });
  }
}

const args = process.argv.slice(2);
const selected = options(args, Object.keys(tasks), true);
const report = await experiment({
  options: selected,
  mode: selected.live ? "mini-live" : "mini-transport-only",
  fixture: selected.live ? undefined : fixture,
  setup,
  trial,
});
if (!selected.live && report.records.some((record) => !record.success || record.toolErrors || record.toolCalls !== 2))
  process.exitCode = 1;
