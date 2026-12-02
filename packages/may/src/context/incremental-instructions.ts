import { createHash } from "node:crypto";
import type { Message, UserMessage } from "../core/index.js";

/** @experimental */
export interface InstructionSourceEntry {
  readonly id: string;
  readonly text: string;
}

interface HashedEntry extends InstructionSourceEntry {
  readonly hash: string;
}

/** @experimental */
export class IncrementalInstructionTracker {
  private current: ReadonlyMap<string, HashedEntry>;
  private baseline: string;
  private epoch = 0;
  private nextEpoch = 0;

  constructor(entries: readonly InstructionSourceEntry[] = []) {
    this.current = hashEntries(entries);
    this.baseline = render(this.current);
  }

  get instructions(): string {
    return this.baseline;
  }

  update(entries: readonly InstructionSourceEntry[]): UserMessage | undefined {
    const next = hashEntries(entries);
    const ids = [...new Set([...this.current.keys(), ...next.keys()])].sort();
    const changes = ids.flatMap((id) => {
      const previous = this.current.get(id);
      const updated = next.get(id);
      if (previous?.hash === updated?.hash) return [];
      return [
        {
          id,
          operation: updated === undefined ? "remove" : previous === undefined ? "add" : "replace",
          ...(updated === undefined ? {} : { text: updated.text }),
        },
      ];
    });
    this.current = next;
    if (changes.length === 0) return undefined;
    return {
      role: "user",
      content: [{ type: "text", text: `[Host instruction source update]\n${JSON.stringify(changes)}` }],
      hostInstructionDelta: true,
    };
  }

  advanceEpoch(): void {
    this.prepareEpoch().commit();
  }

  prepareEpoch(): { readonly instructions: string; readonly commit: () => void } {
    const epoch = ++this.nextEpoch;
    const instructions = render(this.current);
    return {
      instructions,
      commit: () => {
        if (epoch <= this.epoch) return;
        this.epoch = epoch;
        this.baseline = instructions;
      },
    };
  }
}

/** @experimental */
export function createIncrementalInstructionTracker(
  entries?: readonly InstructionSourceEntry[],
): IncrementalInstructionTracker {
  return new IncrementalInstructionTracker(entries);
}

export function isInstructionDelta(message: Message): boolean {
  return message.role === "user" && message.hostInstructionDelta === true;
}

function hashEntries(entries: readonly InstructionSourceEntry[]): ReadonlyMap<string, HashedEntry> {
  const result = new Map<string, HashedEntry>();
  const ids = new Set<string>();
  for (const { id, text } of entries) {
    if (typeof id !== "string" || id.trim() === "" || typeof text !== "string") {
      throw new TypeError("Each instruction source requires an ID and text");
    }
    if (ids.has(id)) throw new TypeError(`Duplicate instruction source: ${id}`);
    ids.add(id);
    if (text === "") continue;
    const hash = createHash("sha256")
      .update(JSON.stringify([id, text]))
      .digest("hex");
    result.set(id, { id, text, hash });
  }
  return result;
}

function render(entries: ReadonlyMap<string, HashedEntry>): string {
  return [
    "Messages marked [Host instruction source update] add, replace, or remove the host instructions for their named source.",
    ...[...entries.values()].map(({ id, text }) => `[Instruction source ${JSON.stringify(id)}]\n${text}`),
  ].join("\n\n");
}
