/**
 * @dvizh/store: the document store. All document writes go through `DocStore.transact`.
 *
 * Pure: no DOM, no I/O.
 */
export { DocStore } from './doc-store';
export type { DocStoreOptions } from './doc-store';
export { RecordNotFoundError, ViewOriginError } from './draft';
export { RecordValidationError, validateBoard } from './validate';
export type {
  BoardIssue,
  BoardRepair,
  BoardReport,
  IssueCode,
  IssueSeverity,
  ValidateBoardOptions,
} from './validate';
export type { IndexedQueries } from './indexes';
export {
  CodecError,
  decodeOps,
  decodeRecord,
  decodeRecords,
  encodeOps,
  encodeRecord,
  encodeRecords,
} from './codec';
export { PersistenceQueue } from './queue';
export type { BatchSource, OpEnvelope, PersistenceQueueOptions } from './queue';
export { HlcClock, compareHlc, formatHlc, isHlc, parseHlc } from './clock';
export type { HlcClockOptions, ParsedHlc } from './clock';
export { createActorId } from './actor';
export type {
  DocRecord,
  FieldPath,
  HistoryPeek,
  Hlc,
  MarkId,
  Op,
  PatchBatch,
  ShallowPatch,
  Snapshot,
  Tx,
  TxOptions,
  TxOrigin,
  Unsubscribe,
} from './types';
