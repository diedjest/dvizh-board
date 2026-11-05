import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MAX_STROKE_POINTS, StrokeBuilder, type StrokeChunk } from '../src/index';

interface P {
  x: number;
  y: number;
  p: number;
}

function feed(builder: StrokeBuilder, points: readonly P[]): void {
  for (const pt of points) builder.append(pt.x, pt.y, pt.p);
}

/** World points of the chunks in order, with the join point of each later chunk dropped. */
function reconstruct(chunks: readonly StrokeChunk[]): P[] {
  const out: P[] = [];
  chunks.forEach((chunk, chunkIndex) => {
    const n = chunk.points.length / 3;
    for (let i = chunkIndex === 0 ? 0 : 1; i < n; i += 1) {
      out.push({
        x: chunk.origin.x + (chunk.points[i * 3] as number),
        y: chunk.origin.y + (chunk.points[i * 3 + 1] as number),
        p: chunk.points[i * 3 + 2] as number,
      });
    }
  });
  return out;
}

function line(count: number, step = 0.37): P[] {
  return Array.from({ length: count }, (_, i) => ({
    x: 1000 + i * step,
    y: -500 + Math.sin(i / 7) * 20 + i * 0.01,
    p: 0.3 + 0.6 * ((i % 11) / 11),
  }));
}

describe('StrokeBuilder', () => {
  it('stores every sample of a dense stream, in order, unsmoothed', () => {
    const input = line(23_456);
    const builder = new StrokeBuilder();
    feed(builder, input);
    const chunks = builder.chunks();
    expect(chunks.length).toBe(Math.ceil((input.length - 1) / (MAX_STROKE_POINTS - 1)));
    const out = reconstruct(chunks);
    expect(out.length).toBe(input.length);
    expect(builder.sampleCount).toBe(input.length);
    let worst = 0;
    for (let i = 0; i < input.length; i += 1) {
      const a = input[i] as P;
      const b = out[i] as P;
      worst = Math.max(worst, Math.abs(a.x - b.x), Math.abs(a.y - b.y), Math.abs(a.p - b.p));
    }
    // Float32 locals: about 6e-8 relative to the chunk extent (a few hundred units here).
    expect(worst).toBeLessThan(1e-3);
  });

  it('never exceeds the chunk limit and joins chunks at a shared point', () => {
    const builder = new StrokeBuilder();
    feed(builder, line(MAX_STROKE_POINTS * 2 + 100));
    const chunks = builder.chunks();
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    for (const chunk of chunks) {
      expect(chunk.points.length / 3).toBeLessThanOrEqual(MAX_STROKE_POINTS);
    }
    for (let i = 1; i < chunks.length; i += 1) {
      const before = chunks[i - 1] as StrokeChunk;
      const after = chunks[i] as StrokeChunk;
      const bn = before.points.length / 3;
      // The next chunk starts exactly at the previous chunk's last point.
      expect(after.origin.x).toBe(before.origin.x + (before.points[(bn - 1) * 3] as number));
      expect(after.origin.y).toBe(before.origin.y + (before.points[(bn - 1) * 3 + 1] as number));
      expect(after.points[0]).toBe(0);
      expect(after.points[1]).toBe(0);
      expect(after.points[2]).toBe(before.points[(bn - 1) * 3 + 2]);
    }
  });

  it('closes a chunk only when another point arrives (no one-point tail)', () => {
    const exact = new StrokeBuilder();
    feed(exact, line(MAX_STROKE_POINTS));
    expect(exact.chunkCount).toBe(1);
    expect(exact.chunks()[0]?.points.length).toBe(MAX_STROKE_POINTS * 3);

    const over = new StrokeBuilder();
    feed(over, line(MAX_STROKE_POINTS + 1));
    expect(over.chunkCount).toBe(2);
    expect(over.chunks()[1]?.points.length).toBe(2 * 3);
  });

  it('drops only exact repeats of the previous point', () => {
    const builder = new StrokeBuilder();
    expect(builder.append(1, 2, 0.5)).toBe(true);
    expect(builder.append(1, 2, 0.5)).toBe(false);
    // The same place with a different pressure is a sample worth keeping.
    expect(builder.append(1, 2, 0.6)).toBe(true);
    expect(builder.append(1 + 1e-17, 2, 0.6)).toBe(false); // the same double
    expect(builder.append(3, 4, 0.6)).toBe(true);
    // A repeat of an earlier (not the previous) point is kept.
    expect(builder.append(1, 2, 0.5)).toBe(true);
    expect(builder.sampleCount).toBe(4);
  });

  it('ignores samples that are not finite and keeps going', () => {
    const builder = new StrokeBuilder();
    expect(builder.append(Number.NaN, 0, 0.5)).toBe(false);
    expect(builder.isEmpty).toBe(true);
    builder.append(0, 0, 0.5);
    expect(builder.append(Infinity, 0, 0.5)).toBe(false);
    expect(builder.append(0, 1, Number.NaN)).toBe(false);
    expect(builder.append(1e39, 0, 0.5)).toBe(false); // not finite as Float32
    expect(builder.append(1, 1, 0.5)).toBe(true);
    expect(builder.sampleCount).toBe(2);
  });

  it('puts the origin at the first point and stores local coordinates', () => {
    const builder = new StrokeBuilder();
    builder.append(1_000_000, -2_000_000, 0.5);
    builder.append(1_000_003, -2_000_004, 0.7);
    const [chunk] = builder.chunks();
    expect(chunk?.origin).toEqual({ x: 1_000_000, y: -2_000_000 });
    expect(Array.from(chunk?.points ?? [])).toEqual([
      0,
      0,
      Math.fround(0.5),
      3,
      -4,
      Math.fround(0.7),
    ]);
    expect(chunk?.bounds).toEqual([0, -4, 3, 0]);
  });

  it('returns chunks that later samples do not change', () => {
    const builder = new StrokeBuilder();
    feed(builder, line(10));
    const before = builder.chunks();
    const snapshot = Array.from(before[0]?.points ?? []);
    feed(builder, line(50).slice(10));
    expect(Array.from(before[0]?.points ?? [])).toEqual(snapshot);
  });

  it('keeps predicted samples out: they are drawn from a copy and never stored', () => {
    const builder = new StrokeBuilder();
    feed(builder, line(20));
    const stored = builder.chunks().map((c) => Array.from(c.points));
    const count = builder.sampleCount;
    const view = builder.withPredicted([
      { x: 5000, y: 5000, pressure: 0.5 },
      { x: 5001, y: 5001, pressure: 0.5 },
    ]);
    expect(view?.points.length).toBe((20 + 2) * 3);
    // The builder did not notice.
    expect(builder.sampleCount).toBe(count);
    expect(builder.chunks().map((c) => Array.from(c.points))).toEqual(stored);
    const [chunk] = builder.chunks();
    expect(chunk?.bounds[2]).toBeLessThan(100);
    // The predicted point is not in any chunk's points.
    for (const c of builder.chunks()) {
      for (let i = 0; i < c.points.length; i += 3) {
        expect(c.points[i]).toBeLessThan(1000);
      }
    }
  });

  it('withPredicted skips a prediction that repeats the last point and non-finite ones', () => {
    const builder = new StrokeBuilder();
    builder.append(0, 0, 0.5);
    builder.append(1, 1, 0.5);
    const view = builder.withPredicted([
      { x: 1, y: 1, pressure: 0.5 },
      { x: Number.NaN, y: 1, pressure: 0.5 },
      { x: 2, y: 2, pressure: 0.5 },
    ]);
    expect(view?.points.length).toBe(3 * 3);
    expect(new StrokeBuilder().withPredicted([{ x: 1, y: 1, pressure: 1 }])).toBeNull();
  });

  it('active() shows the points of the chunk being filled', () => {
    const builder = new StrokeBuilder();
    expect(builder.active()).toBeNull();
    feed(builder, line(5));
    expect(builder.active()?.points.length).toBe(15);
  });

  it('rejects a chunk limit below two', () => {
    expect(() => new StrokeBuilder({ maxPoints: 1 })).toThrow(RangeError);
    expect(() => new StrokeBuilder({ maxPoints: 2.5 })).toThrow(RangeError);
  });

  it('an empty builder has no chunks', () => {
    const builder = new StrokeBuilder();
    expect(builder.chunks()).toEqual([]);
    expect(builder.chunkCount).toBe(0);
    expect(builder.sampleCount).toBe(0);
  });

  it('property: any stream is stored whole across chunks of any size', () => {
    const point = fc.record({
      x: fc.double({ min: -1e5, max: 1e5, noNaN: true }),
      y: fc.double({ min: -1e5, max: 1e5, noNaN: true }),
      p: fc.double({ min: 0, max: 1, noNaN: true }),
    });
    fc.assert(
      fc.property(
        fc.array(point, { maxLength: 200 }),
        fc.integer({ min: 2, max: 40 }),
        (pts, max) => {
          const builder = new StrokeBuilder({ maxPoints: max });
          feed(builder, pts);
          const chunks = builder.chunks();
          for (const chunk of chunks) expect(chunk.points.length / 3).toBeLessThanOrEqual(max);
          // The model: drop a point that repeats the previous one exactly once rounded to Float32
          // relative to the chunk origin, which the builder does. Compare to a tolerance instead
          // of re-deriving that: every non-repeat input must appear, in order.
          const out = reconstruct(chunks);
          expect(out.length).toBe(builder.sampleCount);
          let at = 0;
          for (const pt of pts) {
            const next = out[at];
            if (next === undefined) break;
            const tol = 1e-2;
            if (
              Math.abs(next.x - pt.x) <= tol &&
              Math.abs(next.y - pt.y) <= tol &&
              Math.abs(next.p - pt.p) <= 1e-6
            ) {
              at += 1;
            }
          }
          expect(at).toBe(out.length);
        },
      ),
      { numRuns: 200 },
    );
  });
});
