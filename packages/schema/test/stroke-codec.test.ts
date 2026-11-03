import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  STROKE_POINT_BYTES,
  decodeStrokePointList,
  decodeStrokePoints,
  encodeStrokePointList,
  encodeStrokePoints,
  isValidStrokeBytes,
  strokePointCount,
} from '../src/index';

const f32 = fc.float({ noNaN: true, noDefaultInfinity: true });

describe('stroke point codec', () => {
  it('round-trips an empty stroke', () => {
    const bytes = encodeStrokePoints([]);
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(bytes.byteLength).toBe(0);
    expect(decodeStrokePoints(bytes)).toEqual(new Float32Array(0));
    expect(decodeStrokePointList(bytes)).toEqual([]);
    expect(strokePointCount(bytes)).toBe(0);
    expect(isValidStrokeBytes(bytes)).toBe(true);
    expect(encodeStrokePointList([]).byteLength).toBe(0);
  });

  it('round-trips a single point', () => {
    const bytes = encodeStrokePoints([1.5, -2.25, 0.5]);
    expect(bytes.byteLength).toBe(STROKE_POINT_BYTES);
    expect(Array.from(decodeStrokePoints(bytes))).toEqual([1.5, -2.25, 0.5]);
  });

  it('writes little-endian Float32 regardless of host endianness', () => {
    // 1.0f = 0x3F800000, 2.0f = 0x40000000, 0.5f = 0x3F000000, each stored least significant byte first.
    expect(Array.from(encodeStrokePoints([1, 2, 0.5]))).toEqual([
      0x00, 0x00, 0x80, 0x3f, 0x00, 0x00, 0x00, 0x40, 0x00, 0x00, 0x00, 0x3f,
    ]);
    expect(Array.from(encodeStrokePoints([-0, 0, 0]).slice(0, 4))).toEqual([0, 0, 0, 0x80]);
  });

  it('round-trips arbitrary points to Float32 precision (property)', () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(f32, f32, f32), { maxLength: 200 }), (triples) => {
        const flat = triples.flat();
        const decoded = decodeStrokePoints(encodeStrokePoints(flat));
        expect(decoded.length).toBe(flat.length);
        flat.forEach((v, i) => expect(Object.is(decoded[i], Math.fround(v))).toBe(true));
      }),
    );
  });

  it('is idempotent once in Float32: decode(encode(decode(b))) equals decode(b)', () => {
    fc.assert(
      fc.property(fc.array(f32, { maxLength: 90 }), (values) => {
        const flat = values.slice(0, values.length - (values.length % 3));
        const once = decodeStrokePoints(encodeStrokePoints(flat));
        const twice = decodeStrokePoints(encodeStrokePoints(once));
        expect(twice).toEqual(once);
        expect(encodeStrokePoints(once)).toEqual(encodeStrokePoints(flat));
      }),
    );
  });

  it('round-trips the point-list form', () => {
    const points = [
      { x: 0, y: 0, p: 0.5 },
      { x: 12.5, y: -3.75, p: 1 },
    ];
    expect(decodeStrokePointList(encodeStrokePointList(points))).toEqual(points);
    expect(strokePointCount(encodeStrokePointList(points))).toBe(2);
  });

  it('decodes a view with a byte offset (a subarray of a larger buffer)', () => {
    const encoded = encodeStrokePoints([1, 2, 3, 4, 5, 6]);
    const backing = new Uint8Array(encoded.length + 7);
    backing.set(encoded, 7);
    const view = backing.subarray(7);
    expect(view.byteOffset).toBe(7);
    expect(Array.from(decodeStrokePoints(view))).toEqual([1, 2, 3, 4, 5, 6]);
    expect(isValidStrokeBytes(view)).toBe(true);
  });

  it('rejects a flat array whose length is not a multiple of 3', () => {
    for (const n of [1, 2, 4, 5]) {
      expect(() => encodeStrokePoints(new Array<number>(n).fill(0))).toThrow(RangeError);
    }
  });

  it('rejects a buffer whose length is not a multiple of 12', () => {
    for (const n of [1, 4, 8, 11, 13, 24 + 4]) {
      const bytes = new Uint8Array(n);
      expect(() => decodeStrokePoints(bytes)).toThrow(RangeError);
      expect(() => strokePointCount(bytes)).toThrow(RangeError);
      expect(isValidStrokeBytes(bytes)).toBe(false);
    }
  });

  it('rejects non-finite values on encode, including values that overflow Float32', () => {
    for (const bad of [Number.NaN, Infinity, -Infinity, 1e300, -1e300]) {
      expect(() => encodeStrokePoints([0, bad, 0])).toThrow(RangeError);
    }
    // Largest finite Float32 is fine.
    expect(() => encodeStrokePoints([3.4028234663852886e38, 0, 0])).not.toThrow();
  });

  it('isValidStrokeBytes flags NaN and Infinity bit patterns', () => {
    for (const pattern of [0x7fc00000, 0x7f800000, 0xff800000]) {
      const bytes = new Uint8Array(12);
      new DataView(bytes.buffer).setUint32(4, pattern, true);
      expect(isValidStrokeBytes(bytes)).toBe(false);
    }
  });
});
