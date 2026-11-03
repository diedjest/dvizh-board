export type BoardLoadErrorCode =
  /** The snapshot bytes are not a valid record list. */
  | 'snapshot-unreadable'
  /** The snapshot decoded but the document rejected it. */
  | 'snapshot-rejected'
  /** A migration threw or produced malformed records. */
  | 'migration-failed'
  /** The migrated document could not be written back. */
  | 'migration-write-failed';

/** A board could not be opened at all. `cause` holds the underlying error. */
export class BoardLoadError extends Error {
  readonly code: BoardLoadErrorCode;

  constructor(code: BoardLoadErrorCode, message: string, options?: { cause: unknown }) {
    super(message, options);
    this.name = 'BoardLoadError';
    this.code = code;
  }
}
