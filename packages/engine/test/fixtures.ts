import type { BoardId } from '@dvizh/platform';
import { deterministicId, type BoardRecord, type PageId, type PageRecord } from '@dvizh/schema';
import { encodeOps, encodeRecords, type DocStore, type DocRecord, type Op } from '@dvizh/store';
import { MemoryBoard, type StoredOp } from './memory-platform';

export const BOARD_ID: BoardId = 'board:01JC8Z3Q5R7T9V1W2X3Y4Z5A6B';

export function newMemoryBoard(
  over: { schemaVersion?: number; actorId?: string } = {},
): MemoryBoard {
  return new MemoryBoard(BOARD_ID, {
    title: 'Algebra',
    schemaVersion: over.schemaVersion ?? 1,
    actorId: over.actorId ?? 'actor-1',
  });
}

export function pageId(n: number): PageId {
  return deterministicId('page', n);
}

export function boardRecord(pageIds: readonly PageId[] = [pageId(1)]): BoardRecord {
  return {
    id: BOARD_ID,
    typeName: 'board',
    title: 'Algebra',
    createdAt: 1_000,
    pageOrder: [...pageIds],
    settings: { angleMode: 'rad', defaultUnit: 'unit', decimals: 3, exprParserVersion: 1 },
  };
}

export function pageRecord(n: number, title = `Page ${n}`): PageRecord {
  return {
    id: pageId(n),
    typeName: 'page',
    boardId: BOARD_ID,
    title,
    background: {
      pattern: 'blank',
      spacing: 40,
      subdivisions: 1,
      theme: 'light',
      colorOverride: null,
      patternColorOverride: null,
    },
    defaultPlaneId: null,
  };
}

/** Puts a board with one page into `store` (user origin, so it is logged like an edit). */
export function seed(store: DocStore, pages = 1): void {
  const ids = Array.from({ length: pages }, (_, i) => pageId(i + 1));
  store.transact((tx) => {
    tx.put(boardRecord(ids));
    for (let i = 1; i <= pages; i += 1) tx.put(pageRecord(i));
  });
}

export function recordsOf(store: DocStore): readonly DocRecord[] {
  return store.getSnapshot().records;
}

/** Writes a snapshot straight into `board`, as an earlier session would have left it. */
export function writeSnapshotDirect(
  board: MemoryBoard,
  records: readonly unknown[],
  schemaVersion: number,
): void {
  board.snapshot = encodeRecords(records as DocRecord[]);
  board.snapshotSchemaVersion = schemaVersion;
  board.snapshotOpSeq = board.lastSeq;
}

export function appendDirect(
  board: MemoryBoard,
  ops: readonly Op[],
  n = board.ops.length + 1,
): void {
  const row: StoredOp = {
    seq: board.lastSeq + 1,
    txId: `tx:${n}`,
    actor: 'actor-1',
    hlc: ops[0]?.hlc ?? '000000000000001-000000-actor-1',
    ts: 2_000 + n,
    data: encodeOps(ops),
    synced: false,
  };
  board.ops.push(row);
}
