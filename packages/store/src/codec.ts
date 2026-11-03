/**
 * MessagePack codec for records and op batches (ARCHITECTURE.md section 15.1: the `snapshot.data`
 * and `oplog.data` blobs).
 *
 * Decoding treats its input as untrusted. Every record and op is rebuilt by the store's own
 * `ingest` (through `ingestRecord` and `normalizeOp`), so only plain objects, arrays, primitives and
 * plain `Uint8Array` survive: a Date or class instance (which msgpackr can produce from extension
 * types) is rejected, a Set or Map arrives as a plain array or object, and stroke bytes come back as
 * an independent `Uint8Array`, never a Node `Buffer` or a view into the input.
 *
 * Known limits of the format: a negative zero is written as zero, and msgpackr renames an object key
 * `__proto__` to `__proto_` when decoding. Neither occurs in schema-valid records.
 */
import { Packr } from 'msgpackr';
import { ingestRecord, normalizeOp } from './ops';
import type { DocRecord, Op } from './types';

/** The bytes could not be decoded into records or ops. `cause` holds the underlying error. */
export class CodecError extends Error {
  constructor(message: string, options?: { cause: unknown }) {
    super(message, options);
    this.name = 'CodecError';
  }
}

// `useRecords: false` keeps the output plain MessagePack that any other decoder can read.
const packr = new Packr({ useRecords: false, mapsAsObjects: true });

function encode(value: unknown): Uint8Array {
  // msgpackr returns a Node `Buffer` that may share memory with later calls; copy it into a plain
  // `Uint8Array` the caller owns.
  return new Uint8Array(packr.pack(value));
}

function decode(bytes: Uint8Array): unknown {
  if (!(bytes instanceof Uint8Array)) throw new CodecError('Expected a Uint8Array');
  try {
    return packr.unpack(bytes);
  } catch (error) {
    throw new CodecError('The bytes are not valid MessagePack for this document', {
      cause: error,
    });
  }
}

function asArray(value: unknown, what: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new CodecError(`Expected an array of ${what}`);
  return value;
}

function checked<T>(what: string, fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    if (error instanceof CodecError) throw error;
    throw new CodecError(`Invalid ${what}`, { cause: error });
  }
}

export function encodeRecord(record: DocRecord): Uint8Array {
  return encode(record);
}

export function decodeRecord(bytes: Uint8Array): DocRecord {
  const value = decode(bytes);
  return checked('record', () => ingestRecord(value));
}

/** All the records of a snapshot: the `snapshot.data` blob. */
export function encodeRecords(records: readonly DocRecord[]): Uint8Array {
  return encode(records);
}

export function decodeRecords(bytes: Uint8Array): DocRecord[] {
  const list = asArray(decode(bytes), 'records');
  return checked('record', () => list.map((raw) => ingestRecord(raw)));
}

/** One transaction's ops: the `oplog.data` blob. */
export function encodeOps(ops: readonly Op[]): Uint8Array {
  return encode(ops);
}

export function decodeOps(bytes: Uint8Array): Op[] {
  const list = asArray(decode(bytes), 'ops');
  return checked('op', () => list.map((raw) => normalizeOp(raw)));
}
