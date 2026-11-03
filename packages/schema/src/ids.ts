/**
 * Identifiers (ARCHITECTURE.md section 6.1).
 *
 * An id is a lowercase prefix, a colon and a canonical ULID (26 upper-case Crockford base32
 * characters, first character 0-7). Upper-case only: ids are map keys, so `item:abc` and
 * `item:ABC` must not both be valid spellings of one id.
 */
import { monotonicFactory } from 'ulid';
import { z } from 'zod';

export type Id<P extends string> = `${P}:${string}`;
export type BoardId = Id<'board'>;
export type PageId = Id<'page'>;
export type ItemId = Id<'item'>;
export type NodeId = Id<'node'>;
export type CellId = Id<'cell'>;
export type BlobHash = `sha256:${string}`;
export type FractionalIndex = string;

export const ID_PREFIXES = ['board', 'page', 'item', 'node', 'cell'] as const;
export type IdPrefix = (typeof ID_PREFIXES)[number];

const PREFIX_RE = /^[a-z][a-z0-9]*$/;
const ULID_RE = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const BLOB_HASH_RE = /^sha256:[0-9a-f]{64}$/;
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function assertPrefix(prefix: string): void {
  if (!PREFIX_RE.test(prefix)) {
    throw new RangeError(`Invalid id prefix: ${JSON.stringify(prefix)}`);
  }
}

/** True when `value` is a canonical ULID (no prefix). */
export function isUlid(value: unknown): value is string {
  return typeof value === 'string' && ULID_RE.test(value);
}

/** True when `value` is `<prefix>:<canonical ULID>`. */
export function isId<P extends string>(prefix: P, value: unknown): value is Id<P> {
  if (typeof value !== 'string') return false;
  const cut = prefix.length;
  return (
    value.length === cut + 27 &&
    value.startsWith(prefix) &&
    value.charCodeAt(cut) === 58 /* ':' */ &&
    ULID_RE.test(value.slice(cut + 1))
  );
}

/** Returns the prefix of a well-formed id, or null. */
export function idPrefix(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const colon = value.indexOf(':');
  if (colon <= 0) return null;
  const prefix = value.slice(0, colon);
  return PREFIX_RE.test(prefix) && isUlid(value.slice(colon + 1)) ? prefix : null;
}

export interface IdGeneratorOptions {
  /** Millisecond clock. Defaults to `Date.now`. */
  now?: () => number;
  /** Source of randomness in [0, 1). Defaults to the platform CSPRNG. */
  random?: () => number;
}

export type IdGenerator = <P extends string>(prefix: P) => Id<P>;

/**
 * Creates a generator whose ids sort strictly increasing even within one millisecond
 * (monotonic ULIDs). Inject `now` and `random` for deterministic tests.
 */
export function createIdGenerator(opts: IdGeneratorOptions = {}): IdGenerator {
  const factory = monotonicFactory(opts.random);
  const now = opts.now;
  return <P extends string>(prefix: P): Id<P> => {
    assertPrefix(prefix);
    const time = now === undefined ? undefined : now();
    return `${prefix}:${factory(time)}`;
  };
}

let sharedGenerator: IdGenerator | undefined;

/** Generates a fresh id with the shared monotonic generator. */
export function newId<P extends string>(prefix: P): Id<P> {
  sharedGenerator ??= createIdGenerator();
  return sharedGenerator(prefix);
}

/**
 * A valid id derived from a non-negative integer: `deterministicId('item', 1)` is always the
 * same string, and ids sort by `n`. Meant for tests and fixtures, never for real records.
 */
export function deterministicId<P extends string>(prefix: P, n: number): Id<P> {
  assertPrefix(prefix);
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new RangeError(`deterministicId needs a non-negative safe integer, got ${n}`);
  }
  let rest = n;
  let digits = '';
  while (rest > 0) {
    digits = CROCKFORD.charAt(rest % 32) + digits;
    rest = Math.floor(rest / 32);
  }
  return `${prefix}:${digits.padStart(26, '0')}`;
}

/** Zod schema for ids with the given prefix. The inferred type is `Id<P>`. */
export function idSchema<P extends string>(prefix: P): z.ZodType<Id<P>> {
  assertPrefix(prefix);
  return z.custom<Id<P>>((value) => isId(prefix, value), {
    error: `Expected an id of the form "${prefix}:<ULID>"`,
  });
}

export const BoardIdSchema: z.ZodType<BoardId> = idSchema('board');
export const PageIdSchema: z.ZodType<PageId> = idSchema('page');
export const ItemIdSchema: z.ZodType<ItemId> = idSchema('item');
export const NodeIdSchema: z.ZodType<NodeId> = idSchema('node');
export const CellIdSchema: z.ZodType<CellId> = idSchema('cell');

export function isBlobHash(value: unknown): value is BlobHash {
  return typeof value === 'string' && BLOB_HASH_RE.test(value);
}

/** `sha256:` followed by 64 lower-case hex digits. */
export const BlobHashSchema: z.ZodType<BlobHash> = z.custom<BlobHash>(isBlobHash, {
  error: 'Expected "sha256:" followed by 64 lower-case hex digits',
});

/** Builds a `BlobHash` from a hex digest (case-insensitive). Throws on a malformed digest. */
export function blobHashFromHex(hex: string): BlobHash {
  const candidate = `sha256:${hex.toLowerCase()}`;
  if (!isBlobHash(candidate)) throw new RangeError(`Not a SHA-256 hex digest: ${hex}`);
  return candidate;
}

/** Z-order key (fractional indexing). Ordering is the store's concern; the schema only needs a key. */
export const FractionalIndexSchema: z.ZodType<FractionalIndex> = z.string().min(1);
