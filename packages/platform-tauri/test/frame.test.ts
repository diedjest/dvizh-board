import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { decodeFrame, encodeFrame, MAX_FRAME_PARTS } from '../src/frame';

/** The same bytes as `GOLDEN` in `apps/desktop/src-tauri/src/frame.rs`. */
const GOLDEN = Uint8Array.from([3, 0, 0, 0, 2, 0, 0, 0, 0x61, 0x62, 0, 0, 0, 0, 1, 0, 0, 0, 0xff]);

describe('binary frame', () => {
  it('encodes the golden vector shared with the native shell', () => {
    const frame = encodeFrame([
      Uint8Array.from([0x61, 0x62]),
      new Uint8Array(0),
      Uint8Array.of(0xff),
    ]);
    expect([...frame]).toEqual([...GOLDEN]);
  });

  it('decodes the golden vector shared with the native shell', () => {
    const parts = decodeFrame(GOLDEN);
    expect(parts.map((p) => [...p])).toEqual([[0x61, 0x62], [], [0xff]]);
  });

  it('an empty frame has zero parts', () => {
    expect([...encodeFrame([])]).toEqual([0, 0, 0, 0]);
    expect(decodeFrame(Uint8Array.of(0, 0, 0, 0))).toEqual([]);
  });

  it('round-trips arbitrary binary parts exactly', () => {
    fc.assert(
      fc.property(fc.array(fc.uint8Array({ maxLength: 300 }), { maxLength: 20 }), (parts) => {
        const decoded = decodeFrame(encodeFrame(parts));
        expect(decoded.map((p) => [...p])).toEqual(parts.map((p) => [...p]));
      }),
      { numRuns: 200 },
    );
  });

  it('decodes parts as views, so a frame inside a larger buffer works', () => {
    const frame = encodeFrame([Uint8Array.of(7, 8, 9)]);
    const padded = new Uint8Array(frame.length + 10);
    padded.set(frame, 5);
    const parts = decodeFrame(padded.subarray(5, 5 + frame.length));
    expect([...(parts[0] ?? [])]).toEqual([7, 8, 9]);
  });

  it('rejects every malformed frame with invalid_response', () => {
    const truncated = GOLDEN.subarray(0, GOLDEN.length - 1);
    const trailing = Uint8Array.from([...GOLDEN, 0]);
    const cases: Record<string, Uint8Array> = {
      empty: new Uint8Array(0),
      'short header': Uint8Array.of(1, 0),
      truncated,
      trailing,
      'absurd count': Uint8Array.of(255, 255, 255, 255),
      'absurd length': Uint8Array.of(1, 0, 0, 0, 255, 255, 255, 255),
      'length beyond buffer': Uint8Array.of(1, 0, 0, 0, 5, 0, 0, 0, 1, 2),
      'count beyond buffer': Uint8Array.of(2, 0, 0, 0, 0, 0, 0, 0),
    };
    for (const [name, bytes] of Object.entries(cases)) {
      expect(() => decodeFrame(bytes), name).toThrowError(/malformed binary frame/);
      try {
        decodeFrame(bytes);
      } catch (error) {
        expect((error as { code?: string }).code, name).toBe('invalid_response');
      }
    }
  });

  it('never throws anything but a typed error on random input', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 64 }), (bytes) => {
        try {
          decodeFrame(bytes);
        } catch (error) {
          expect((error as { code?: string }).code).toBe('invalid_response');
        }
      }),
      { numRuns: 500 },
    );
  });

  it('refuses to encode more parts than the shell accepts', () => {
    expect(() =>
      encodeFrame(new Array<Uint8Array>(MAX_FRAME_PARTS + 1).fill(new Uint8Array(0))),
    ).toThrow(RangeError);
  });
});
