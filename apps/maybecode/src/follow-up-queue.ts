import { randomUUID } from "node:crypto";

/** @experimental */
export interface MaybeCodeFollowUp {
  readonly id: string;
  readonly message: string;
}

export class FollowUpQueue {
  private readonly items = new Map<string, MaybeCodeFollowUp>();

  enqueue(message: string): MaybeCodeFollowUp {
    if (!message.trim()) throw new Error("Provide a follow-up message");
    const item = Object.freeze({ id: randomUUID(), message });
    this.items.set(item.id, item);
    return item;
  }

  list(): readonly MaybeCodeFollowUp[] {
    return [...this.items.values()];
  }

  first(): MaybeCodeFollowUp | undefined {
    return this.items.values().next().value;
  }

  cancel(id = this.first()?.id): boolean {
    return id !== undefined && this.items.delete(id);
  }

  clear(): void {
    this.items.clear();
  }
}
