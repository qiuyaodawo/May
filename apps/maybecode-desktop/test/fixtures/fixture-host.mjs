import { writeFile } from "node:fs/promises";
import { AgentWorkspace, defineAgent } from "@sortedyuan/may";
import { InMemorySessionStore } from "@sortedyuan/may/session";
import { InMemorySessionCatalog } from "@sortedyuan/may/session/catalog";
import { ApplicationUiHost } from "@sortedyuan/ui-client/application";
import { startUiServer } from "@sortedyuan/ui-client/server";

const token = process.env.MAYBECODE_CONTROL_TOKEN ?? "";
if (!token) throw new Error("Missing token");
const workspace = process.argv.at(-1) ?? process.cwd();
const shutdownMarker = process.env.MAYBECODE_SHUTDOWN_MARKER?.trim();
const store = new InMemorySessionStore();

const definition = defineAgent({
  model: {
    async *stream(request) {
      const last = request.messages.at(-1);
      if (last?.role === "tool") {
        yield {
          type: "response.completed",
          message: { role: "assistant", content: [{ type: "text", text: "Approved and completed" }] },
        };
        return;
      }
      const text = last?.role === "user" ? last.content.map((p) => p.text ?? "").join("") : "";
      if (text.includes("approve-me")) {
        yield {
          type: "response.completed",
          message: {
            role: "assistant",
            content: [],
            toolCalls: [{ id: "approval-call-1", name: "protected_action", input: { action: "deploy" } }],
          },
        };
        return;
      }
      yield {
        type: "response.completed",
        message: { role: "assistant", content: [{ type: "text", text: `Echo: ${text}` }] },
      };
    },
  },
  tools: [
    {
      name: "protected_action",
      description: "Requires approval",
      inputSchema: { type: "object", properties: { action: { type: "string" } } },
      execute: () => "executed",
    },
  ],
  permissionPolicy: () => "ask",
  sessionHistory: false,
  requestRecording: "off",
});

const app = await AgentWorkspace.open({
  workspace,
  store,
  catalog: new InMemorySessionCatalog(),
  openApplication: (selection) => definition.open({ ...selection, store }),
});
const host = new ApplicationUiHost(app, {
  product: { id: "maybecode", title: "MaybeCode", subtitle: "Fixture", resourceKind: "session", suggestions: [] },
});
const server = await startUiServer({ host, token, port: 0, assets: new Map(), close: () => host.close() });
process.stdout.write(
  `${JSON.stringify({ type: "maybecode.web.ready", url: server.url, hostId: host.hostId, workspace })}\n`,
);

let closing;
const stop = () => {
  closing ??= server.close().catch(() => undefined);
};
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
process.stdin.resume();
process.stdin.once("end", stop);
process.stdin.once("close", stop);
await server.closed;
if (shutdownMarker) {
  await writeFile(shutdownMarker, "graceful-closed\n", "utf8");
}
