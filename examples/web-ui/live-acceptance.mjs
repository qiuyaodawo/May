// Opt-in live-provider acceptance: synthetic files, isolated stores, no channels.
import { access, mkdtemp, mkdir, realpath, readFile, writeFile } from "node:fs/promises";
import { join, basename, dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { loadMayConfig } from "@sortedyuan/config";
import { AgentGateway, GatewayHost, gatewaySettings, startGatewayServer } from "@sortedyuan/maybeclaw";
import { openConfiguredMaybeCode } from "@sortedyuan/maybecode";
import { selectProviderModel, createBuiltinProviderModel } from "@sortedyuan/providers";
import { ApplicationUiHost } from "@sortedyuan/ui-client/application";
import { startUiServer } from "@sortedyuan/ui-client/server";
import { webUiAssets } from "@sortedyuan/web-ui/assets";

if (!process.argv.includes("--live"))
  throw new Error("Pass --live to authorize billed model calls against the configured default provider.");
const config = await loadMayConfig();
const selection = selectProviderModel(config);
const resumeIndex = process.argv.indexOf("--resume");
const resuming = resumeIndex !== -1;
const output = fileURLToPath(new URL("../../.test-output/", import.meta.url));
await mkdir(output, { recursive: true });
const root = await realpath(
  resuming ? process.argv[resumeIndex + 1] : await mkdtemp(join(output, "may-live-web-acceptance-")),
);
if (dirname(root) !== (await realpath(output)) || !basename(root).startsWith("may-live-web-acceptance-"))
  throw new Error("Resume must use a live acceptance directory directly under .test-output.");
const workspace = join(root, "workspace");
if (!resuming) {
  await mkdir(workspace);
  await writeFile(
    join(workspace, "greeting.ts"),
    'export function greet(name: string): string {\n  return "Hello, " + name;\n}\n',
  );
  await writeFile(
    join(workspace, "requirements.txt"),
    "验收用虚构需求：问候函数应返回 你好， 加姓名。只修改 greeting.ts，不运行 Shell，不访问其它文件。\n任务统计：苹果 3 个，梨 5 个，总计应为 8 个。\n",
  );
}
// Public only inside this disposable, loopback-only acceptance host; never production.
const token = "public-live-acceptance-token-disposable-only";
const budget = { maxModelCalls: 4, maxSteps: 4, maxToolCalls: 6, maxDurationMs: 120_000, maxTotalTokens: 32_768 };
const audit = resuming
  ? JSON.parse(await readFile(join(root, "acceptance-audit.json"), "utf8"))
  : {
      profile: selection.profile,
      adapter: selection.adapter,
      model: selection.model,
      calls: 0,
      completed: 0,
      reportedTokens: 0,
      interruptedOrFailed: 0,
      injectedFailures: 0,
      events: [],
    };
if (
  audit.profile !== selection.profile ||
  audit.model !== selection.model ||
  !Number.isSafeInteger(audit.calls) ||
  audit.calls < 0
)
  throw new Error("Acceptance audit does not match the current model configuration.");
let faultNext = false;
let writes = Promise.resolve();
const record = () => {
  const json = JSON.stringify(audit, null, 2);
  return (writes = writes.then(() => writeFile(join(root, "acceptance-audit.json"), json)));
};
const limited = (s) =>
  createBuiltinProviderModel({
    ...s,
    options: { ...s.options, maxTokens: 2048, maxOutputTokens: 2048 },
    limits: { ...s.limits, maxOutputTokens: 2048 },
  });
function observed(base) {
  return {
    ...(base.limits ? { limits: base.limits } : {}),
    async *stream(request, options) {
      if (faultNext) {
        faultNext = false;
        audit.injectedFailures++;
        await record();
        throw new Error("验收故障注入：模拟请求失败；本次未调用 Provider。");
      }
      if (audit.calls >= 12 || audit.reportedTokens >= 65_536)
        throw new Error("Live acceptance budget exhausted; no request was sent.");
      const call = ++audit.calls;
      audit.events.push({ call, phase: "started", at: new Date().toISOString() });
      await record();
      let completed = false;
      try {
        for await (const event of base.stream(request, options)) {
          if (event.type === "response.completed") {
            completed = true;
            audit.completed++;
            audit.reportedTokens += event.usage?.totalTokens ?? 0;
            audit.events.push({ call, phase: "completed", usage: event.usage, at: new Date().toISOString() });
            await record();
          }
          yield event;
        }
      } finally {
        if (!completed) {
          audit.interruptedOrFailed++;
          audit.events.push({ call, phase: "interrupted-or-failed", at: new Date().toISOString() });
          await record();
        }
      }
    },
  };
}
const clawConfigPath = join(root, "maybeclaw-config.json");
async function ensureClawConfig() {
  try {
    await access(clawConfigPath);
  } catch {
    const raw = JSON.parse(await readFile(config.path, "utf8"));
    await writeFile(
      clawConfigPath,
      JSON.stringify(
        {
          providers: raw.providers ?? {},
          models: raw.models ?? {},
          ...(raw.defaultModel ? { defaultModel: raw.defaultModel } : {}),
          apps: {
            maybeclaw: {
              version: 2,
              server: { auth: { password: token } },
              agents: [
                {
                  id: "live",
                  adapter: "may",
                  model: selection.profile,
                  readDirectory: workspace,
                  runBudget: budget,
                },
              ],
            },
          },
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );
  }
  return JSON.parse(await readFile(clawConfigPath, "utf8"));
}
async function start() {
  const app = await openConfiguredMaybeCode(
    {
      workspace,
      configPath: config.path,
      dataDirectory: join(root, "code-data"),
      autoResume: true,
      git: false,
      mcp: false,
      observability: false,
      skills: false,
      skillDirectories: [],
      retry: false,
      runBudget: budget,
    },
    { createModel: (selected) => observed(limited(selected)) },
  );
  const codeHost = new ApplicationUiHost(app, {
    product: { id: "maybecode", title: "MaybeCode", resourceKind: "session", subtitle: "", suggestions: [] },
  });
  const codeAssets = new Map(await webUiAssets("MaybeCode", "session"));
  const code = await startUiServer({
    host: codeHost,
    assets: codeAssets,
    token,
    port: 3942,
    close: () => codeHost.close(),
  });
  try {
    const clawConfig = await ensureClawConfig();
    const gateway = new AgentGateway({
      directory: join(root, "claw"),
      configPath: clawConfigPath,
      settings: gatewaySettings(clawConfig),
    });
    const host = await GatewayHost.start({ gateway, adapters: [], startPaused: true });
    const tasks = await startGatewayServer({
      gateway,
      port: 3943,
      status: () => host.status(),
      close: () => host.close(),
    });
    console.log(
      JSON.stringify({
        root,
        code: code.url,
        claw: tasks.url,
        profile: audit.profile,
        adapter: audit.adapter,
        model: audit.model,
        maxCalls: 12,
      }),
    );
    return { close: () => Promise.all([code.close(), tasks.close()]) };
  } catch (error) {
    await code.close();
    throw error;
  }
}
let servers = await start(),
  commands = Promise.resolve();
process.stdin.setEncoding("utf8");
process.stdin.on("data", (data) => {
  commands = commands
    .then(async () => {
      const command = data.trim();
      if (command === "fault") {
        faultNext = true;
        console.log("One pre-request failure armed; no provider outage is being simulated externally.");
      }
      if (command === "restart") {
        await servers.close();
        await delay(4000);
        servers = await start();
      }
      if (command === "stop") {
        await servers.close();
        await record();
        process.stdin.pause();
      }
    })
    .catch(() => {
      console.error("Acceptance control failed; inspect local evidence without printing credentials.");
      process.exitCode = 1;
    });
});
const stop = () => {
  void servers.close().finally(() => process.stdin.pause());
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
