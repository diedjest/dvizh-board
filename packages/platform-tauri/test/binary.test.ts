import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { decodeBinary, encodeBase64, optionalBytes } from '../src/binary';

const ALL_BYTES = Uint8Array.from({ length: 256 }, (_, i) => i);

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return (error as { code?: string }).code;
  }
  return undefined;
}

describe('decodeBinary', () => {
  it('passes a Uint8Array through without copying', () => {
    const bytes = Uint8Array.of(1, 2, 3);
    expect(decodeBinary(bytes)).toBe(bytes);
  });

  it('wraps an ArrayBuffer (what desktop Tauri returns for a raw Response)', () => {
    const buffer = ALL_BYTES.slice().buffer;
    const decoded = decodeBinary(buffer);
    expect([...decoded]).toEqual([...ALL_BYTES]);
    expect(decoded.buffer).toBe(buffer);
  });

  it('honours the offset and length of a view', () => {
    const backing = new Uint8Array([9, 9, 1, 2, 3, 9]);
    const view = new DataView(backing.buffer, 2, 3);
    expect([...decodeBinary(view)]).toEqual([1, 2, 3]);
    const sixteen = new Uint16Array([0x0201, 0x0403]);
    expect([...decodeBinary(sixteen)]).toEqual([1, 2, 3, 4]);
  });

  it('reads a number array (Android raw-body fallback)', () => {
    expect([...decodeBinary([0, 1, 127, 128, 255])]).toEqual([0, 1, 127, 128, 255]);
    expect(decodeBinary([]).length).toBe(0);
  });

  it('reads base64 (Android fallback), with or without padding', () => {
    const cases: [string, number[]][] = [
      ['', []],
      ['Zg==', [0x66]],
      ['Zg', [0x66]],
      ['Zm8=', [0x66, 0x6f]],
      ['Zm9v', [0x66, 0x6f, 0x6f]],
      ['/+8A', [0xff, 0xef, 0x00]],
    ];
    for (const [text, expected] of cases) expect([...decodeBinary(text)], text).toEqual(expected);
  });

  it('round-trips every byte value through all three forms', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 2000 }), (bytes) => {
        expect([...decodeBinary(encodeBase64(bytes))]).toEqual([...bytes]);
        expect([...decodeBinary([...bytes])]).toEqual([...bytes]);
        expect([...decodeBinary(bytes.slice().buffer)]).toEqual([...bytes]);
      }),
      { numRuns: 100 },
    );
    expect([...decodeBinary(encodeBase64(ALL_BYTES))]).toEqual([...ALL_BYTES]);
  });

  it('handles a base64 payload larger than one conversion chunk', () => {
    const big = Uint8Array.from({ length: 100_000 }, (_, i) => (i * 7) & 0xff);
    expect([...decodeBinary(encodeBase64(big))]).toEqual([...big]);
  });

  it('rejects malformed input with invalid_response', () => {
    const bad: unknown[] = [
      null,
      undefined,
      42,
      {},
      true,
      [256],
      [-1],
      [1.5],
      ['1'],
      [null],
      'Z',
      'Zg=',
      'Zg===',
      'Z=g=',
      'Zm9v!',
      'Zm 9v',
      'Zh==',
      '====',
    ];
    for (const value of bad)
      expect(
        codeOf(() => decodeBinary(value)),
        String(value),
      ).toBe('invalid_response');
  });
});

describe('optionalBytes', () => {
  it('reads the presence flag', () => {
    expect(optionalBytes(Uint8Array.of(0))).toBeNull();
    expect([...(optionalBytes(Uint8Array.of(1)) ?? [9])]).toEqual([]);
    expect([...(optionalBytes(Uint8Array.of(1, 5, 6)) ?? [])]).toEqual([5, 6]);
  });

  it('rejects anything else', () => {
    for (const bytes of [
      new Uint8Array(0),
      Uint8Array.of(2),
      Uint8Array.of(0, 1),
      Uint8Array.of(255, 1),
    ]) {
      expect(codeOf(() => optionalBytes(bytes))).toBe('invalid_response');
    }
  });
});
