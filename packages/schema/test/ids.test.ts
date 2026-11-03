import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  BlobHashSchema,
  BoardIdSchema,
  CellIdSchema,
  FractionalIndexSchema,
  ItemIdSchema,
  NodeIdSchema,
  PageIdSchema,
  blobHashFromHex,
  createIdGenerator,
  deterministicId,
  idPrefix,
  idSchema,
  isBlobHash,
  isId,
  isUlid,
  newId,
} from '../src/index';

const ULID = '01JC8Z3K4M5N6P7Q8R9S0T1V2W';

describe('ids', () => {
  it('newId produces a prefixed canonical ULID', () => {
    for (const prefix of ['board', 'page', 'item', 'node', 'cell']) {
      const id = newId(prefix);
      expect(id).toMatch(new RegExp(`^${prefix}:[0-7][0-9A-HJKMNP-TV-Z]{25}$`));
      expect(isId(prefix, id)).toBe(true);
    }
  });

  it('ids from one generator sort strictly increasing, even within one millisecond', () => {
    const gen = createIdGenerator({ now: () => 1_700_000_000_000 });
    const ids = Array.from({ length: 500 }, () => gen('item'));
    expect(new Set(ids).size).toBe(500);
    expect([...ids].sort()).toEqual(ids);
  });

  it('is deterministic when the clock and randomness are injected', () => {
    const make = () => createIdGenerator({ now: () => 1_700_000_000_000, random: () => 0.25 });
    const a = make();
    const b = make();
    expect([a('node'), a('node')]).toEqual([b('node'), b('node')]);
  });

  it('encodes the timestamp in the first ten characters', () => {
    const early = createIdGenerator({ now: () => 1_000_000_000_000 })('item');
    const late = createIdGenerator({ now: () => 2_000_000_000_000 })('item');
    expect(early < late).toBe(true);
  });

  it('rejects malformed prefixes', () => {
    for (const prefix of ['', 'Item', '1x', 'a:b', 'a b']) {
      expect(() => newId(prefix)).toThrow(RangeError);
      expect(() => idSchema(prefix)).toThrow(RangeError);
    }
  });

  it('isId requires the exact prefix, colon and a canonical upper-case ULID', () => {
    expect(isId('item', `item:${ULID}`)).toBe(true);
    expect(isId('item', `node:${ULID}`)).toBe(false);
    expect(isId('item', `items:${ULID}`)).toBe(false);
    expect(isId('item', `item:${ULID.toLowerCase()}`)).toBe(false);
    expect(isId('item', `item:${ULID}0`)).toBe(false);
    expect(isId('item', `item:${ULID.slice(1)}`)).toBe(false);
    expect(isId('item', `item;${ULID}`)).toBe(false);
    expect(isId('item', `item:${ULID.replace('0', 'U')}`)).toBe(false); // U is not Crockford base32
    expect(isId('item', `item:8${ULID.slice(1)}`)).toBe(false); // first char > 7 overflows 48-bit time
    expect(isId('item', `item:`)).toBe(false);
    expect(isId('item', 42)).toBe(false);
    expect(isId('item', null)).toBe(false);
  });

  it('isUlid and idPrefix', () => {
    expect(isUlid(ULID)).toBe(true);
    expect(isUlid(`item:${ULID}`)).toBe(false);
    expect(idPrefix(`page:${ULID}`)).toBe('page');
    expect(idPrefix(ULID)).toBeNull();
    expect(idPrefix(`Page:${ULID}`)).toBeNull();
    expect(idPrefix(`page:${ULID}x`)).toBeNull();
    expect(idPrefix(undefined)).toBeNull();
  });

  it('each typed schema accepts only its own prefix', () => {
    const schemas = {
      board: BoardIdSchema,
      page: PageIdSchema,
      item: ItemIdSchema,
      node: NodeIdSchema,
      cell: CellIdSchema,
    };
    for (const [own, schema] of Object.entries(schemas)) {
      for (const other of Object.keys(schemas)) {
        expect(schema.safeParse(`${other}:${ULID}`).success).toBe(own === other);
      }
      expect(schema.safeParse(ULID).success).toBe(false);
      expect(schema.safeParse(undefined).success).toBe(false);
    }
  });

  it('deterministicId is valid, stable, ordered and total on safe integers', () => {
    expect(deterministicId('item', 0)).toBe('item:00000000000000000000000000');
    expect(deterministicId('item', 1)).toBe(deterministicId('item', 1));
    expect(deterministicId('item', 32)).toBe('item:00000000000000000000000010');
    fc.assert(
      fc.property(fc.nat({ max: Number.MAX_SAFE_INTEGER }), fc.nat({ max: 1_000_000 }), (a, d) => {
        const b = Math.min(a + d, Number.MAX_SAFE_INTEGER);
        const x = deterministicId('node', a);
        const y = deterministicId('node', b);
        expect(isId('node', x)).toBe(true);
        expect(x <= y).toBe(a <= b);
      }),
    );
    expect(() => deterministicId('item', -1)).toThrow(RangeError);
    expect(() => deterministicId('item', 1.5)).toThrow(RangeError);
    expect(() => deterministicId('item', Number.MAX_SAFE_INTEGER + 1)).toThrow(RangeError);
  });
});

describe('BlobHash', () => {
  const hex = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

  it('accepts sha256 plus 64 lower-case hex digits', () => {
    expect(BlobHashSchema.safeParse(`sha256:${hex}`).success).toBe(true);
    expect(isBlobHash(`sha256:${hex}`)).toBe(true);
  });

  it('rejects other lengths, algorithms, case and non-strings', () => {
    for (const bad of [
      `sha256:${hex.slice(1)}`,
      `sha256:${hex}0`,
      `sha1:${hex}`,
      `sha256:${hex.toUpperCase()}`,
      `sha256:${'g'.repeat(64)}`,
      hex,
      'sha256:',
      '',
      7,
      null,
    ]) {
      expect(BlobHashSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('blobHashFromHex normalises case and rejects malformed digests', () => {
    expect(blobHashFromHex(hex.toUpperCase())).toBe(`sha256:${hex}`);
    expect(() => blobHashFromHex('abc')).toThrow(RangeError);
    expect(() => blobHashFromHex(`${hex}00`)).toThrow(RangeError);
  });
});

describe('FractionalIndex', () => {
  it('is any non-empty string', () => {
    expect(FractionalIndexSchema.safeParse('a0').success).toBe(true);
    expect(FractionalIndexSchema.safeParse('').success).toBe(false);
    expect(FractionalIndexSchema.safeParse(1).success).toBe(false);
  });
});
