/**
 * Port interfaces (ARCHITECTURE.md section 16.1). Interfaces only: `platform-tauri` and
 * `platform-web` implement them, `engine` and `ui` consume them.
 *
 * Document data crosses every port as opaque bytes (`Uint8Array`, MessagePack on the TypeScript
 * side). Adapters never interpret it (ADR-014).
 */
import type { BlobHash, BoardId } from '@dvizh/schema';

export interface Platform {
  readonly boards: BoardRepository;
  readonly settings: SettingsPort;
  readonly files: FilePort;
  readonly workers: WorkerPort;
  readonly shell: ShellPort;
  readonly info: PlatformInfo;
}

export interface PlatformInfo {
  readonly kind: 'desktop' | 'web' | 'tablet';
  /** Lower-case operating system name, for example `windows`, `macos`, `linux`. */
  readonly os: string;
  readonly version: string;
  readonly features: {
    readonly lowLatencyCanvas: boolean;
    readonly predictedEvents: boolean;
  };
}

// ---------------------------------------------------------------------------------------------
// Boards
// ---------------------------------------------------------------------------------------------

/** One row of the board library. Times are Unix milliseconds. */
export interface BoardSummary {
  readonly id: BoardId;
  readonly title: string;
  readonly createdAt: number;
  /** Time of the newest recorded change, or `createdAt` for an untouched board. */
  readonly updatedAt: number;
  readonly schemaVersion: number;
}

/** Input of {@link BoardRepository.create}. */
export interface NewBoard {
  /** Omit to let the adapter generate one. */
  readonly id?: BoardId;
  readonly title: string;
  /** The document schema version the first snapshot and ops will be written under. */
  readonly schemaVersion: number;
  /** The replica that creates the board. Omit to let the adapter generate one. */
  readonly actorId?: string;
}

/** Container-level facts about a board (the `meta` table plus log positions). */
export interface BoardMeta {
  readonly id: BoardId;
  readonly title: string;
  readonly createdAt: number;
  readonly actorId: string;
  /** Current document schema version (`meta.schema_version`). */
  readonly schemaVersion: number;
  /** Ops with `seq` up to here are inside the snapshot; 0 when there is no snapshot. */
  readonly snapshotOpSeq: number;
  /** Schema version the snapshot bytes were written under, or `null` without a snapshot. */
  readonly snapshotSchemaVersion: number | null;
  /** Highest `seq` in the op log; 0 when it is empty. The next appended batch gets `lastSeq + 1`. */
  readonly lastSeq: number;
  readonly thumbnail: Uint8Array | null;
  readonly sessionState: Uint8Array | null;
}

/** One transaction's operations, as stored in `oplog`. */
export interface OpBatchEnvelope {
  /** Assigned by storage. Absent when appending, present when reading `unsyncedOps`. */
  readonly seq?: number;
  readonly txId: string;
  readonly actor: string;
  readonly hlc: string;
  readonly ts: number;
  /** MessagePack-encoded `Op[]`. Opaque to the platform layer. */
  readonly data: Uint8Array;
}

/** What {@link BoardSession.loadState} returns. */
export interface BoardState {
  /** The compacted document, or `null` for a board that was never snapshotted. */
  readonly snapshot: Uint8Array | null;
  /** Op batches after the snapshot, oldest first. */
  readonly ops: Uint8Array[];
  readonly meta: BoardMeta;
}

export interface BoardRepository {
  list(): Promise<BoardSummary[]>;
  create(init: NewBoard): Promise<BoardId>;
  open(id: BoardId): Promise<BoardSession>;
  delete(id: BoardId): Promise<void>;
  duplicate(id: BoardId): Promise<BoardId>;
  importFile(source: FileHandleRef): Promise<BoardId>;
  exportFile(id: BoardId, target: FileHandleRef): Promise<void>;
}

export interface BoardSession {
  loadState(): Promise<BoardState>;
  appendOps(batch: OpBatchEnvelope[]): Promise<void>;
  writeSnapshot(opSeq: number, data: Uint8Array): Promise<void>;
  putBlob(hash: BlobHash, mime: string, data: Uint8Array): Promise<void>;
  getBlob(hash: BlobHash): Promise<Uint8Array | null>;
  /**
   * Sets one container value. Writable keys: `title`, `schema_version` (decimal digits),
   * `actor_id`, `thumbnail`, `session_state`.
   */
  setMeta(key: string, value: Uint8Array): Promise<void>;
  // Phase 2 sync
  unsyncedOps(afterSeq: number, limit: number): Promise<OpBatchEnvelope[]>;
  markSynced(seqs: number[]): Promise<void>;
  close(): Promise<void>;
}

// ---------------------------------------------------------------------------------------------
// Settings, files, shell
// ---------------------------------------------------------------------------------------------

/** Preferences: one JSON object (theme, shortcuts, default pen, autosave settings). */
export interface SettingsPort {
  /** The saved preferences, or `{}` before the first save. */
  load(): Promise<Readonly<Record<string, unknown>>>;
  /** Replaces the saved preferences. Values must be JSON-serialisable. */
  save(settings: Readonly<Record<string, unknown>>): Promise<void>;
}

/**
 * An opaque reference to a file the user chose in a dialog. The platform never exposes the path;
 * `name` is the bare file name, for display.
 */
export interface FileHandleRef {
  readonly id: string;
  readonly name: string;
}

export interface FileFilter {
  /** Already translated. */
  readonly name: string;
  /** Extensions without a dot, for example `['dvizh']`. */
  readonly extensions: readonly string[];
}

export interface PickOptions {
  /** Already translated. */
  readonly title?: string;
  /** Suggested file name in a save dialog. */
  readonly defaultName?: string;
  readonly filters?: readonly FileFilter[];
}

export interface FilePort {
  /** `null` when the user cancels. */
  pickOpen(opts: PickOptions): Promise<FileHandleRef | null>;
  /** `null` when the user cancels. */
  pickSave(opts: PickOptions): Promise<FileHandleRef | null>;
  /** Reads a file chosen with {@link pickOpen}. */
  read(h: FileHandleRef): Promise<Uint8Array>;
  /** Writes a file chosen with {@link pickSave}, replacing it atomically. */
  write(h: FileHandleRef, data: Uint8Array): Promise<void>;
}

export interface ShellPort {
  /** Sets the native window title. */
  setTitle(title: string): Promise<void>;
}

// ---------------------------------------------------------------------------------------------
// Workers
// ---------------------------------------------------------------------------------------------

/** The part of a DOM `Worker` the rest of the app uses. A real `Worker` satisfies it. */
export interface PlatformWorker {
  postMessage(message: unknown, transfer?: readonly unknown[]): void;
  terminate(): void;
  addEventListener(
    type: 'message' | 'error' | 'messageerror',
    listener: (event: { readonly data?: unknown }) => void,
  ): void;
  removeEventListener(
    type: 'message' | 'error' | 'messageerror',
    listener: (event: { readonly data?: unknown }) => void,
  ): void;
}

export interface WorkerPort {
  plot(): PlatformWorker;
  tex(): PlatformWorker;
  cas(): PlatformWorker;
  /** Resolves a bundled resource (Pyodide `indexURL`, fonts) to a loadable URL. */
  resourceUrl(path: string): string;
}
