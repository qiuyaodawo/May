import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createTestDirectory, selectLiveModelProfile } from "@sortedyuan/test-support";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { GoalController } from "@sortedyuan/goals";
import { AgentApplication } from "@sortedyuan/may";
import { loadMayConfig } from "@sortedyuan/config";
import {
  createModelContextSummarizer,
  InMemoryContextFactory,
  PruneOldToolResultsStrategy,
} from "@sortedyuan/may/context";
import { createBuiltinProviderModel, selectProviderModel } from "@sortedyuan/providers";
import { FileSessionStore } from "@sortedyuan/may/session/file-store";
import { createCodingTools } from "@sortedyuan/coding-tools";

test(
  "independent goal composition verifies real reads across compaction and meters auxiliary model calls",
  { timeout: 90_000 },
  async (t) => {
    const workspace = fileURLToPath(new URL("../../../../..", import.meta.url));
    const directory = await createTestDirectory(t, "may/goal-sdk");
    const heading = (await readFile(join(workspace, "README.md"), "utf8"))
      .split(/\r?\n/u)
      .find((line) => line.startsWith("# "))
      .slice(2)
      .trim();
    let application;
    let compacted = false;
    let summarized = false;
    const goal = new GoalController({
      verify: async (state, signal) => {
        const history = await application.history();
        const reads = history.filter(
          (event) =>
            event.type === "tool.completed" && event.call.name === "read" && event.call.input.path === "README.md",
        );
        if (new Set(reads.map((event) => event.runId)).size >= 2 && state.report.evidence.includes(heading))
          return {
            completed: true,
            evidence: `Verified ${heading} against README.md and two independently recorded read runs.`,
          };
        const result = await application.compactContext(
          new PruneOldToolResultsStrategy({ keepRecentToolResults: 0, minimumResultBytes: 0 }),
        );
        compacted ||= result.changed;
        const before = goal.getGoal().usage.totalTokens;
        const summary = await summarizer.summarize({
          messages: [
            { role: "user", content: [{ type: "text", text: state.objective }] },
            { role: "assistant", content: [{ type: "text", text: state.report.evidence }] },
          ],
          signal,
        });
        summarized ||= goal.getGoal().usage.totalTokens > before;
        return {
          completed: false,
          evidence: `A second read of README.md in a new run is required. Read the first 3 lines again and report the heading. Recorded summary: ${summary}`,
        };
      },
    });
    const config = await loadMayConfig();
    const model = goal.wrapModel(
      createBuiltinProviderModel(selectProviderModel(config, { model: selectLiveModelProfile(config) })),
    );
    const summarizer = createModelContextSummarizer(model, {
      instructions: "Summarize the stated objective and reported result in one short sentence.",
      requestText: "Return the summary.",
    });
    application = await AgentApplication.open({
      session: { store: new FileSessionStore(directory) },
      runtime: {
        model,
        tools: createCodingTools({ cwd: workspace }).filter((tool) => tool.name === "read"),
        toolSource: () => goal.tools(),
      },
      permissions: { permissionPolicy: () => "allow" },
      context: { contextFactory: goal.wrapContextFactory(new InMemoryContextFactory()) },
    });
    const relay = (async () => {
      for await (const _event of application.events) {
        /* drain */
      }
    })();
    t.after(async () => {
      await goal.close();
      await application.close();
      await relay;
    });
    await goal.attach(application, {
      read: async () => {
        const event = [...(await application.history())]
          .reverse()
          .find((event) => event.type === "state.updated" && event.key === "test.goal");
        return event?.value;
      },
      write: (state) => application.recordState("test.goal", state),
    });
    await goal.start(
      "Read the first three lines of README.md and report the first heading through update_goal completed. Follow the verifier's progress instructions for additional checks.",
      { maxRuns: 4, maxTotalTokens: 60000 },
    );
    await goal.wait();
    assert.equal(goal.getGoal().status, "completed", JSON.stringify(goal.getGoal()));
    assert.equal(goal.getGoal().completion.source, "verifier");
    assert.ok(compacted);
    assert.ok(summarized);
    assert.ok(goal.getGoal().calls.some((call) => call.runId === undefined && call.status === "settled"));
    assert.equal((await application.history()).filter((event) => event.type === "input.submitted").length, 1);
  },
);
