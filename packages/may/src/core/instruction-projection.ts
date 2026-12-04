/** @experimental */
export const instructionProjection = Symbol("instructionProjection");

/** @experimental */
export interface ProjectedInstructions {
  readonly base: string;
  readonly tail: string;
  readonly rendered: string;
}
