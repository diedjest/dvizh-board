/**
 * Replays ops over raw records, without a `DocStore`.
 *
 * Migration needs this (section 15.3): ops written after the snapshot belong to the snapshot's
 * schema version, so they are folded into the old-version records first and the result is then
 * migrated. A `DocStore` only accepts current-version documents, so this applies the three op
 * kinds directly. It follows the store's semantics: `put` replaces a record, `set` writes one field
 * (`undefined` removes it) and does nothing on a missing record, `remove` of a missing record is a
 * no-op.
 */
import type { RawRecord } from '@dvizh/schema';
import type { Op } from '@dvizh/store';

const NESTED = new Set(['props', 'def', 'style']);

function isPlain(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function setField(record: RawRecord, path: string, val: unknown): RawRecord {
  const dot = path.indexOf('.');
  const next: Record<string, unknown> = { ...record };
  if (dot < 0) {
    if (val === undefined) delete next[path];
    else next[path] = val;
    return next as RawRecord;
  }
  const head = path.slice(0, dot);
  const key = path.slice(dot + 1);
  if (!NESTED.has(head)) return record; // Not a path the store writes; ignore it.
  const container = record[head];
  if (!isPlain(container)) return record; // The store treats this as a no-op as well.
  const inner: Record<string, unknown> = { ...container };
  if (val === undefined) delete inner[key];
  else inner[key] = val;
  next[head] = inner;
  return next as RawRecord;
}

export function replayRaw(
  records: readonly RawRecord[],
  batches: readonly (readonly Op[])[],
): RawRecord[] {
  const byId = new Map<string, RawRecord>();
  for (const record of records) byId.set(record.id, record);
  for (const batch of batches) {
    for (const op of batch) {
      switch (op.o) {
        case 'put':
          byId.set(op.id, op.rec as unknown as RawRecord);
          break;
        case 'set': {
          const current = byId.get(op.id);
          if (current !== undefined) byId.set(op.id, setField(current, op.path, op.val));
          break;
        }
        case 'remove':
          byId.delete(op.id);
          break;
      }
    }
  }
  return [...byId.values()];
}
