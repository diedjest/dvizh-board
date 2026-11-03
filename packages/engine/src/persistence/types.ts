/**
 * Public types of persistence (ARCHITECTURE.md section 15.2).
 */
import type { Migration } from '@dvizh/schema';
import type { BoardReport } from '@dvizh/store';

/** Why a flush ran. Used for diagnostics and tests; every reason does the same work. */
export type FlushReason = 'timer' | 'blur' | 'page-switch' | 'close' | 'manual' | 'retry';

/** Why a board cannot be edited. */
export type ReadOnlyReason = 'schema-too-new';

/**
 * Something the loader noticed and worked around. The board still opens; the UI decides whether
 * to tell the user.
 */
export interface LoadIssue {
  readonly kind:
    /** An op batch could not be decoded or applied and was skipped. */
    | 'op-batch-skipped'
    /** A board written by a newer schema could not be read completely. */
    | 'newer-schema-unreadable'
    /** A newer-schema snapshot had records that failed this build's structural checks. */
    | 'record-rejected';
  readonly message: string;
}

export type PersistenceState =
  /** Everything committed so far is on disk. */
  | 'saved'
  /** Changes are waiting for the next flush. */
  | 'dirty'
  /** A write is in flight. */
  | 'saving'
  /** The last write failed; the changes are kept and the write is retried. */
  | 'error'
  /** Nothing is ever written. */
  | 'read-only'
  | 'closed';

export interface PersistenceStatus {
  readonly state: PersistenceState;
  /** Ops committed but not yet confirmed written (after coalescing). */
  readonly pendingOps: number;
  /** The newest write failure, until a write succeeds. */
  readonly error: Error | null;
  /** Wall-clock time of the last confirmed write, or `null` when none happened yet. */
  readonly lastSavedAt: number | null;
}

export interface PersistenceOptions {
  /** Millisecond clock. Defaults to `Date.now`. */
  readonly now?: () => number;
  /** Longest an edit waits before it is written. Defaults to 300 ms (section 15.2). */
  readonly flushDelayMs?: number;
  /** Snapshot when more than this many ops are unsnapshotted. Defaults to 5,000 (section 15.2). */
  readonly compactAfterOps?: number;
  /** First and largest delay between retries of a failed write. Default 1 s and 10 s. */
  readonly retryDelayMs?: number;
  readonly maxRetryDelayMs?: number;
  /** Migrations to run on load. Defaults to the schema package's list. */
  readonly migrations?: readonly Migration[];
  /**
   * Awaited before the first migrated write, so the host can keep a `.bak` copy of the original
   * (section 15.3). No port offers a backup yet, so the default is to do nothing.
   */
  readonly beforeMigratedWrite?: () => Promise<void>;
  /** Called each time a flush starts, with the reason. For diagnostics and tests. */
  readonly onFlush?: (reason: FlushReason) => void;
  /** Passed to the `DocStore`: validate every written record (dev mode). */
  readonly validate?: boolean;
}

/** What loading found, for the UI and for tests. */
export interface LoadReport {
  readonly issues: readonly LoadIssue[];
  /** `validateBoard` after load, with repairs applied when the board is writable. */
  readonly board: BoardReport;
  /** Whether the document was migrated to the current schema while loading. */
  readonly migrated: boolean;
  /** Op-log rows replayed on top of the snapshot. */
  readonly replayedBatches: number;
}
