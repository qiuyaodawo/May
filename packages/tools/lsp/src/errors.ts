import { MayError } from "@sortedyuan/may/core";

/** @experimental */
export class LspError<Code extends string = string> extends MayError<Code> {}

/** @experimental */
export class LspTimeoutError extends LspError<"LSP_TIMEOUT"> {
  constructor(message = "", options?: ErrorOptions) {
    super("LSP_TIMEOUT", message, options);
  }
}
/** @experimental */
export class LspServerNotFoundError extends LspError<"LSP_SERVER_NOT_FOUND"> {
  constructor(message = "", options?: ErrorOptions) {
    super("LSP_SERVER_NOT_FOUND", message, options);
  }
}
/** @experimental */
export class LspServerExitedError extends LspError<"LSP_SERVER_EXITED"> {
  constructor(message = "", options?: ErrorOptions) {
    super("LSP_SERVER_EXITED", message, options);
  }
}
/** @experimental */
export class LspRenameConflictError extends LspError<"LSP_RENAME_CONFLICT"> {
  constructor(message = "", options?: ErrorOptions) {
    super("LSP_RENAME_CONFLICT", message, options);
  }
}
/** @experimental */
export class LspRenameWriteError extends LspError<"LSP_RENAME_WRITE_ERROR"> {
  constructor(message = "", options?: ErrorOptions) {
    super("LSP_RENAME_WRITE_ERROR", message, options);
  }
}
/** @experimental */
export class LspProtocolError extends LspError<"LSP_PROTOCOL_ERROR"> {
  constructor(message = "", options?: ErrorOptions) {
    super("LSP_PROTOCOL_ERROR", message, options);
  }
}
