import { MayError } from "@sortedyuan/may/core";

/** @experimental */
export class MayConfigError<Code extends string = string> extends MayError<Code> {}

/** @experimental */
export class MayConfigFileError extends MayConfigError<"MAY_CONFIG_FILE_ERROR"> {
  readonly path: string;

  constructor(path: string, options?: ErrorOptions) {
    super("MAY_CONFIG_FILE_ERROR", `Unable to read May config at ${path}`, options);
    this.path = path;
  }
}

/** @experimental */
export class MayConfigWriteError extends MayConfigError<"MAY_CONFIG_WRITE_ERROR"> {
  readonly path: string;
  /** True when the configuration file was replaced on disk before a post-rename durability step (such as directory `fsync`) failed. */
  readonly replaced: boolean;

  constructor(path: string, problem?: string, options?: ErrorOptions & { readonly replaced?: boolean }) {
    super(
      "MAY_CONFIG_WRITE_ERROR",
      `Unable to update May config at ${path}${problem === undefined ? "" : `: ${problem}`}`,
      options,
    );
    this.path = path;
    this.replaced = options?.replaced === true;
  }
}

/** @experimental */
export class MayConfigParseError extends MayConfigError<"MAY_CONFIG_PARSE_ERROR"> {
  readonly path: string;

  constructor(path: string, options?: ErrorOptions) {
    super("MAY_CONFIG_PARSE_ERROR", `May config at ${path} is not valid JSON`, options);
    this.path = path;
  }
}

/** @experimental */
export class MayConfigValidationError extends MayConfigError<"MAY_CONFIG_VALIDATION_ERROR"> {
  readonly path: string;
  readonly field: string;

  constructor(path: string, field: string, problem: string, options?: ErrorOptions) {
    super("MAY_CONFIG_VALIDATION_ERROR", `Invalid May config at ${path}: ${field} ${problem}`, options);
    this.path = path;
    this.field = field;
  }
}

/** @experimental */
export class MayConfigResolutionError extends MayConfigError<"MAY_CONFIG_RESOLUTION_ERROR"> {
  constructor(message: string, options?: ErrorOptions) {
    super("MAY_CONFIG_RESOLUTION_ERROR", message, options);
  }
}
