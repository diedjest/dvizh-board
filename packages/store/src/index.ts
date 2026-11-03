/**
 * @dvizh/store: the document store. All document writes go through `DocStore.transact`.
 *
 * Pure: no DOM, no I/O.
 */
export { DocStore } from './doc-store';
export type { DocStoreOptions } from './doc-store';
export { RecordNotFoundError, ViewOriginError } from './draft';
export type {
  DocRecord,
  FieldPath,
  HistoryPeek,
  Hlc,
  Op,
  PatchBatch,
  ShallowPatch,
  Snapshot,
  Tx,
  TxOptions,
  TxOrigin,
  Unsubscribe,
} from './types';
