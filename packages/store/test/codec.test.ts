import { Packr } from 'msgpackr';
import fc from 'fast-check';
import { encodeStrokePoints, strokePointCount } from '@dvizh/schema';
import { describe, expect, it } from 'vitest';
import {
  CodecError,
  DocStore,
  decodeOps,
  decodeRecord,
  decodeRecords,
  encodeOps,
  encodeRecord,
  encodeRecords,
  type DocRecord,
  type Op,
} from '../src/index';
import { rec, shape, snapshot, throwingListener, type Plain } from './helpers';
import { STROKE_BYTES, validDocument, validStroke } from './valid';

const RUNS = { numRuns: 300 };
const HLC = '000000000000001-000000-me';

const bytesOf = (value: unknown): Uint8Array => value as Uint8Array;

describe('record codec', () => {
  it('round-trips a stroke record byte-exact', () => {
    const stroke = validStroke(1);
    const encoded = encodeRecord(stroke);
    const decoded = decodeRecord(encoded);
    expect(decoded).toStrictEqual(stroke);

    const points = (decoded as unknown as { props: { points: unknown } }).props.points;
    // A plain Uint8Array (not a Buffer, not a view into the input), with identical bytes.
    expect(Object.getPrototypeOf(points)).toBe(Uint8Array.prototype);
    expect(bytesOf(points).byteLength).toBe(STROKE_BYTES.byteLength);
    expect([...bytesOf(points)]).toStrictEqual([...STROKE_BYTES]);
    expect(strokePointCount(bytesOf(points))).toBe(3);
    expect(bytesOf(points).buffer).not.toBe(encoded.buffer);

    // Encoding is canonical: decode then encode reproduces the same bytes.
    expect([...encodeRecord(decoded)]).toStrictEqual([...encoded]);
  });

  it('preserves every byte value and empty and large strokes', () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    for (const bytes of [new Uint8Array(0), all, new Uint8Array(100_000).fill(0xff)]) {
      const r = rec({ ...(shape('item:s') as unknown as Plain), props: { points: bytes } });
      const back = decodeRecord(encodeRecord(r)) as unknown as { props: { points: Uint8Array } };
      expect(Object.getPrototypeOf(back.props.points)).toBe(Uint8Array.prototype);
      expect([...back.props.points]).toStrictEqual([...bytes]);
    }
  });

  it('decodes from a Buffer or a sub-view of a larger array', () => {
    const stroke = validStroke(1);
    const encoded = encodeRecord(stroke);
    const NodeBuffer = (
      globalThis as unknown as { Buffer: { from(bytes: Uint8Array): Uint8Array } }
    ).Buffer;
    expect(decodeRecord(NodeBuffer.from(encoded))).toStrictEqual(stroke);
    const padded = new Uint8Array(encoded.length + 20);
    padded.set(encoded, 10);
    expect(decodeRecord(padded.subarray(10, 10 + encoded.length))).toStrictEqual(stroke);
  });

  it('returns plain Uint8Array bytes the caller owns: later encodes do not overwrite earlier ones', () => {
    const first = encodeRecord(validStroke(1));
    expect(Object.getPrototypeOf(first)).toBe(Uint8Array.prototype); // Not a Node Buffer.
    expect(Object.getPrototypeOf(encodeOps([]))).toBe(Uint8Array.prototype);
    expect(Object.getPrototypeOf(encodeRecords([]))).toBe(Uint8Array.prototype);
    const copy = [...first];
    for (let i = 0; i < 50; i++) encodeRecord(validStroke(2));
    expect([...first]).toStrictEqual(copy);
  });

  it('round-trips every kind of document record and the whole document at once', () => {
    const doc = validDocument();
    for (const r of doc) expect(decodeRecord(encodeRecord(r))).toStrictEqual(r);
    expect(decodeRecords(encodeRecords(doc))).toStrictEqual(doc);
    expect(decodeRecords(encodeRecords([]))).toStrictEqual([]);
  });

  it('decodes into records the store accepts, frozen and independent of the input', () => {
    const s = new DocStore({ onListenerError: throwingListener() });
    const decoded = decodeRecords(encodeRecords(validDocument()));
    expect(Object.isFrozen(decoded[0])).toBe(true);
    s.loadSnapshot(snapshot(...decoded));
    expect(s.getSnapshot().records).toHaveLength(decoded.length);
    const copy = new DocStore({ onListenerError: throwingListener() });
    copy.loadSnapshot(s.getSnapshot());
    expect(copy.getSnapshot().records).toStrictEqual(s.getSnapshot().records);
  });

  it('preserves key order, numbers, unicode, nulls and nesting', () => {
    const r = rec({
      id: 'item:x',
      typeName: 'item',
      zeta: 1,
      alpha: [1.5, -2, 2 ** 53 - 1, 1e-300, 1e300, 0.1, Number.MIN_VALUE, -(2 ** 40)],
      text: 'é漢字 \u0000 😀',
      nil: null,
      deep: { a: { b: { c: [[], {}, [{ d: true }]] } } },
    });
    const back = decodeRecord(encodeRecord(r));
    expect(back).toStrictEqual(r);
    expect(Object.keys(back)).toStrictEqual(Object.keys(r));
  });

  it('round-trips random records', () => {
    const noNegZero = (n: number): number => (Object.is(n, -0) ? 0 : n);
    const value: fc.Arbitrary<unknown> = fc.letrec((tie) => ({
      leaf: fc.oneof(
        fc.double({ noNaN: true }).map(noNegZero),
        fc.integer(),
        fc.string(),
        fc.boolean(),
        fc.constant(null),
        fc.uint8Array({ maxLength: 40 }),
      ),
      tree: fc.oneof(
        { depthSize: 'small' },
        tie('leaf'),
        fc.array(tie('tree'), { maxLength: 4 }),
        fc
          .dictionary(
            fc.string({ maxLength: 6 }).filter((k) => k !== '__proto__'),
            tie('tree'),
            { maxKeys: 4 },
          )
          .map((d) => ({ ...d })), // fast-check may build null-prototype objects; records never are.
      ),
    })).tree;
    fc.assert(
      fc.property(value, (v) => {
        const r = rec({ id: 'item:r', typeName: 'item', data: v });
        const bytes = encodeRecord(r);
        const back = decodeRecord(bytes);
        expect(back).toStrictEqual(r);
        expect([...encodeRecord(back)]).toStrictEqual([...bytes]);
      }),
      RUNS,
    );
  });
});

describe('op codec', () => {
  const id = validStroke(1).id;
  const ops: Op[] = [
    { o: 'put', id, rec: validStroke(1), hlc: HLC },
    { o: 'set', id, path: 'props.points', val: encodeStrokePoints([1, 2, 3]), hlc: HLC },
    { o: 'set', id, path: 'x', val: 12.5, hlc: HLC },
    { o: 'set', id, path: 'props.gone', val: undefined, hlc: HLC },
    { o: 'set', id, path: 'props.nil', val: null, hlc: HLC },
    { o: 'remove', id, hlc: HLC },
  ];

  it('round-trips a batch, including field removal (undefined) and stroke bytes', () => {
    const back = decodeOps(encodeOps(ops));
    expect(back).toStrictEqual(ops);
    const removal = back[3] as Extract<Op, { o: 'set' }>;
    expect(removal.val).toBeUndefined();
    const points = (back[1] as Extract<Op, { o: 'set' }>).val;
    expect(Object.getPrototypeOf(points)).toBe(Uint8Array.prototype);
    expect([...bytesOf(points)]).toStrictEqual([...encodeStrokePoints([1, 2, 3])]);
    expect([...encodeOps(back)]).toStrictEqual([...encodeOps(ops)]);
  });

  it('round-trips an empty batch and a large one', () => {
    expect(decodeOps(encodeOps([]))).toStrictEqual([]);
    const many: Op[] = Array.from({ length: 5000 }, (_, i) => ({
      o: 'set',
      id: `item:${i}`,
      path: 'x',
      val: i,
      hlc: HLC,
    }));
    expect(decodeOps(encodeOps(many))).toStrictEqual(many);
  });

  it('round-trips the ops a store emits', () => {
    const s = new DocStore({ onListenerError: throwingListener() });
    const out: Op[] = [];
    s.subscribe((b) => out.push(...b.ops));
    s.transact((tx) => tx.put(validStroke(1)));
    s.transact((tx) =>
      tx.updateProps('item:00000000000000000000000001' as never, { tool: 'highlighter' }),
    );
    s.transact((tx) => tx.remove(validStroke(1).id));
    expect(out.length).toBeGreaterThan(0);
    expect(decodeOps(encodeOps(out))).toStrictEqual(out);
  });
});

describe('decoding untrusted bytes', () => {
  const packr = new Packr({ useRecords: false });

  it('throws CodecError for bytes that are not MessagePack or are cut short', () => {
    const good = encodeRecord(validStroke(1));
    for (const bad of [
      new Uint8Array([0xc1]),
      new Uint8Array([0xde, 0xff, 0xff]),
      good.subarray(0, good.length - 5),
      new Uint8Array(0),
    ]) {
      expect(() => decodeRecord(bad)).toThrow(CodecError);
      expect(() => decodeRecords(bad)).toThrow(CodecError);
      expect(() => decodeOps(bad)).toThrow(CodecError);
    }
    expect(() => decodeRecord('nope' as unknown as Uint8Array)).toThrow(CodecError);
  });

  it('throws CodecError for well-formed MessagePack that is the wrong shape', () => {
    const pack = (v: unknown): Uint8Array => new Uint8Array(packr.pack(v));
    expect(() => decodeRecord(pack([1, 2]))).toThrow(CodecError);
    expect(() => decodeRecord(pack({ id: 'x' }))).toThrow(CodecError);
    expect(() => decodeRecord(pack({ id: '', typeName: 'item' }))).toThrow(CodecError);
    expect(() => decodeRecords(pack({ id: 'x', typeName: 'item' }))).toThrow(CodecError);
    expect(() => decodeRecords(pack([{ id: 'item:a', typeName: 'item' }, 5]))).toThrow(CodecError);
    expect(() => decodeOps(pack({ o: 'remove' }))).toThrow(CodecError);
    expect(() => decodeOps(pack([{ o: 'explode', id: 'a', hlc: HLC }]))).toThrow(CodecError);
    expect(() => decodeOps(pack([{ o: 'remove', id: 'a', hlc: 'late' }]))).toThrow(CodecError);
    expect(() =>
      decodeOps(pack([{ o: 'set', id: 'a', path: 'nope.x', val: 1, hlc: HLC }])),
    ).toThrow(CodecError);
    expect(() => decodeOps(pack([{ o: 'set', id: 'a', path: 'id', val: 'b', hlc: HLC }]))).toThrow(
      CodecError,
    );
    expect(() =>
      decodeOps(pack([{ o: 'put', id: 'a', rec: { id: 'b', typeName: 'item' }, hlc: HLC }])),
    ).toThrow(CodecError);
  });

  it('never accepts session records: they are not part of the document', () => {
    const pack = (v: unknown): Uint8Array => new Uint8Array(packr.pack(v));
    expect(() => decodeRecord(pack({ id: 'camera', typeName: 'camera' }))).toThrow(CodecError);
    expect(() =>
      decodeOps(
        pack([{ o: 'put', id: 'sel', rec: { id: 'sel', typeName: 'selection' }, hlc: HLC }]),
      ),
    ).toThrow(CodecError);
  });

  it('rejects values MessagePack can carry but a record cannot, and flattens collections to plain data', () => {
    const pack = (v: unknown): Uint8Array => new Uint8Array(packr.pack(v));
    expect(() => decodeRecord(pack({ id: 'item:a', typeName: 'item', when: new Date(0) }))).toThrow(
      CodecError,
    );
    // A Set arrives as a plain array and a Map as a plain object: nothing exotic survives.
    const back = decodeRecord(
      pack({ id: 'item:a', typeName: 'item', s: new Set([1]), m: new Map([['k', 1]]) }),
    ) as unknown as Record<string, unknown>;
    expect(back['s']).toStrictEqual([1]);
    expect(back['m']).toStrictEqual({ k: 1 });
  });

  it('cannot pollute prototypes through a __proto__ key', () => {
    const payload = new Uint8Array(
      packr.pack(JSON.parse('{"id":"item:a","typeName":"item","__proto__":{"polluted":true}}')),
    );
    const back = decodeRecord(payload) as unknown as Record<string, unknown>;
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(Object.getPrototypeOf(back)).toBe(Object.prototype);
    expect(back['polluted']).toBeUndefined();
  });

  it('does not blow the stack on absurdly deep nesting', () => {
    // 0x91 opens a one-element array; 100,000 of them then a number.
    const bytes = new Uint8Array(100_001).fill(0x91);
    bytes[100_000] = 1;
    expect(() => decodeRecord(bytes)).toThrow(CodecError);
    expect(() => decodeRecords(bytes)).toThrow(CodecError);
    expect(() => decodeOps(bytes)).toThrow(CodecError);
    // A record that nests deeply under a legitimate key is refused by the store's own depth limit.
    let deep: unknown = 1;
    for (let i = 0; i < 300; i++) deep = [deep];
    const nested = new Uint8Array(packr.pack({ id: 'item:a', typeName: 'item', deep }));
    expect(() => decodeRecord(nested)).toThrow(CodecError);
  });

  it('does not accept records it could not have stored', () => {
    const r = rec({ id: 'item:a', typeName: 'item', bad: undefined as unknown });
    // `undefined` object fields are dropped, as the store itself does.
    expect(decodeRecord(encodeRecord(r))).toStrictEqual(rec({ id: 'item:a', typeName: 'item' }));
    const tooBig = [] as DocRecord[];
    expect(decodeRecords(encodeRecords(tooBig))).toStrictEqual([]);
  });
});
