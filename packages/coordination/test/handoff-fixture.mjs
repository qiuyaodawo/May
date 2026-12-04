import { defineAgent } from "@sortedyuan/may";
import { createApplicationAgent } from "../dist/index.js";

export const policy = {
  version: "v1",
  authorize: () => true,
  authorizeDelegation: () => true,
  authorizeMessage: () => true,
  authorizeHandoff: () => true,
};
export const task = (id, agent = id) => ({ id, agent, input: id });
export const answer = (text, toolCalls) => ({
  role: "assistant",
  content: [{ type: "text", text }],
  ...(toolCalls ? { toolCalls } : {}),
});
export const call = (name, input) => ({ id: name, name, input });
export const delegate = (id, role) => answer("", [call("delegate_tasks", { tasks: [task(id, role)] })]);
export const transfer = (agent = "target") =>
  answer("", [call("handoff_task", { agent, input: "Verified facts only" })]);
export const unknown = async () => ({ status: "recovery-required", detail: "Unknown effects" });
export function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
export function adapter(store, respond, capabilities = {}) {
  return createApplicationAgent({
    version: "v1",
    store,
    ...capabilities,
    definition: ({ tools }) =>
      defineAgent({
        tools,
        permissionPolicy: () => "allow",
        requestRecording: "off",
        model: {
          async *stream(request) {
            yield { type: "response.completed", message: await respond(request) };
          },
        },
      }),
  });
}
