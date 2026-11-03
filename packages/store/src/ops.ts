/**
 * Taking ownership of untrusted records and ops (a snapshot, a remote batch, a decoded file).
 */
import { scopeOf } from '@dvizh/schema';
import { hasOwn, ingest, isPlainObject, seal } from './data';
import { isHlc } from './clock';
import { parsePath } from './fields';
import type { DocRecord, Op } from './types';

/** Validates and takes ownership of a record passed to `put`, a snapshot or the codec. */
export function ingestRecord(record: unknown): DocRecord {
  if (!isPlainObject(record)) throw new TypeError('A record must be a plain object');
  const { id, typeName } = record;
  if (typeof id !== 'string' || id === '') throw new TypeError('A record needs a non-empty id');
  if (typeof typeName !== 'string' || scopeOf(typeName) !== 'document') {
    throw new TypeError(`${String(typeName)} is not a document record type`);
  }
  return ingest(record) as DocRecord;
}

/**
 * Validates one op from outside the store and returns a frozen, store-owned copy. Throws
 * `TypeError` (or `RangeError` for a bad field path) without side effects.
 */
export function normalizeOp(raw: unknown): Op {
  if (!isPlainObject(raw)) throw new TypeError('An op must be a plain object');
  const { o, id, hlc } = raw;
  if (typeof id !== 'string' || id === '') throw new TypeError('An op needs a non-empty id');
  if (!isHlc(hlc)) throw new TypeError(`Op ${id} needs a well-formed hlc stamp`);
  switch (o) {
    case 'put': {
      const rec = ingestRecord(raw['rec']);
      if (rec.id !== id) throw new TypeError(`A put for ${id} carries record ${rec.id}`);
      return seal({ o, id, rec, hlc });
    }
    case 'set': {
      const path = raw['path'];
      if (typeof path !== 'string') throw new TypeError(`A set for ${id} needs a path`);
      const parsed = parsePath(path);
      const val = hasOwn(raw, 'val') ? ingest(raw['val']) : undefined;
      if (parsed.container === null && parsed.key === 'id') {
        throw new TypeError('A set cannot change the id of a record');
      }
      if (
        parsed.container === null &&
        parsed.key === 'typeName' &&
        (typeof val !== 'string' || scopeOf(val) !== 'document')
      ) {
        throw new TypeError('A set can only give a record a document type name');
      }
      return seal({ o, id, path, val, hlc });
    }
    case 'remove':
      return seal({ o, id, hlc });
    default:
      throw new TypeError(`Unknown op kind ${JSON.stringify(o)}`);
  }
}
