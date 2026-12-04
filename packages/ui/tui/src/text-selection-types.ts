/** @experimental */
export interface TextSpan {
  readonly x: number;
  readonly width: number;
  readonly start: number;
  readonly end: number;
}

/** @experimental */
export interface TextRow {
  readonly sourceId: string;
  readonly source: string;
  readonly start: number;
  readonly end: number;
  readonly spans: readonly TextSpan[];
}

/** @experimental */
export interface TextCopyRange {
  readonly start: number;
  readonly end: number;
}

/** @experimental */
export interface TextDocumentLine {
  readonly value: string;
  /** 未提供时，该行用于界面装饰，不进入复制内容。 */
  readonly copy?: TextCopyRange;
}
