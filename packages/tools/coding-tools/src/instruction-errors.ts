/** @experimental */
export type CodingInstructionsErrorCode =
  | "CODING_INSTRUCTIONS_INVALID_OPTION"
  | "CODING_INSTRUCTIONS_INVALID_WORKSPACE"
  | "CODING_INSTRUCTIONS_READ_FAILED"
  | "CODING_INSTRUCTIONS_NOT_A_FILE"
  | "CODING_INSTRUCTIONS_UNSAFE_LINK"
  | "CODING_INSTRUCTIONS_OUTSIDE_WORKSPACE"
  | "CODING_INSTRUCTIONS_TOO_LARGE"
  | "CODING_INSTRUCTIONS_INVALID_UTF8"
  | "CODING_INSTRUCTIONS_EMPTY";

/** @experimental */
export class CodingInstructionsError extends Error {
  readonly code: CodingInstructionsErrorCode;

  constructor(code: CodingInstructionsErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "CodingInstructionsError";
    this.code = code;
  }
}

export function invalidOption(message: string): CodingInstructionsError {
  return new CodingInstructionsError("CODING_INSTRUCTIONS_INVALID_OPTION", message);
}
