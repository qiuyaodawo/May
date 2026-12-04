import type { ContextFactory } from "@sortedyuan/may/context";
import {
  instructionProjection,
  textContent,
  type Message,
  type ModelRequest,
  type ProjectedInstructions,
} from "@sortedyuan/may/core";

type Subscribe = (listener: () => void) => () => void;

export function wrapGoalContext(
  factory: ContextFactory,
  instructions: () => string,
  reminder: () => string,
  subscribe: Subscribe,
): ContextFactory {
  return {
    async create(options) {
      let projection: ProjectedInstructions | undefined;
      const source = () => {
        const base = [options.instructionsSource?.() ?? options.instructions, instructions()]
          .filter(Boolean)
          .join("\n\n");
        const tail = reminder();
        const rendered = [base, tail].filter(Boolean).join("\n\n");
        projection = tail === "" ? undefined : { base, tail, rendered };
        return rendered;
      };
      const managed = await factory.create({ ...options, instructions: source(), instructionsSource: source });
      subscribe(() => managed.controller?.invalidateMeasurement?.());
      return {
        ...managed,
        context: {
          async snapshot(snapshotOptions) {
            const snapshot = await managed.context.snapshot(snapshotOptions);
            return projection?.rendered === snapshot.instructions && projection !== undefined
              ? { ...snapshot, [instructionProjection]: projection }
              : snapshot;
          },
          append: (messages, appendOptions) => managed.context.append(messages, appendOptions),
        },
      };
    },
  };
}

export function projectGoalRequest(
  request: ModelRequest & { [instructionProjection]?: ProjectedInstructions },
): ModelRequest {
  const { [instructionProjection]: projection, ...providerRequest } = request;
  if (projection === undefined) throw new Error("Goal execution requires its wrapped ContextFactory instructions");
  const { base, tail, rendered } = projection;
  const [system, ...remaining] = providerRequest.messages;
  if (system?.role !== "system" || system.content[0]?.type !== "text" || system.content[0].text !== rendered)
    throw new Error("Goal execution requires its wrapped ContextFactory instructions");
  const preserved = [...(base === "" ? [] : textContent(base)), ...system.content.slice(1)];
  const messages: Message[] = [
    ...(preserved.length === 0 ? [] : [{ ...system, content: preserved }]),
    ...remaining,
    { role: "system", content: textContent(tail) },
  ];
  return { ...providerRequest, messages };
}
