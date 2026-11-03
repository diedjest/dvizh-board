import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  MAT2D_IDENTITY,
  PATH_CMD,
  PATH_CMD_ARITY,
  PathBuilder,
  dashArray,
  isPathWellFormed,
  pathCoordCount,
  type DrawContext,
  type PathData,
} from '../src/index';

/** Evaluates a cubic Bezier at t. */
function cubicAt(
  p0: [number, number],
  p1: [number, number],
  p2: [number, number],
  p3: [number, number],
  t: number,
): [number, number] {
  const u = 1 - t;
  const w = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
  const pts = [p0, p1, p2, p3];
  let x = 0;
  let y = 0;
  pts.forEach((p, i) => {
    x += (w[i] ?? 0) * p[0];
    y += (w[i] ?? 0) * p[1];
  });
  return [x, y];
}

/** Walks a path made only of moves and cubics and returns the largest radial error from `c`. */
function maxRadialError(p: PathData, cx: number, cy: number, r: number): number {
  let ci = 0;
  let cur: [number, number] = [0, 0];
  let worst = 0;
  for (const cmd of p.cmds) {
    const c = p.coords;
    if (cmd === PATH_CMD.moveTo || cmd === PATH_CMD.lineTo) {
      cur = [c[ci] ?? 0, c[ci + 1] ?? 0];
      ci += 2;
    } else if (cmd === PATH_CMD.cubicTo) {
      const p1: [number, number] = [c[ci] ?? 0, c[ci + 1] ?? 0];
      const p2: [number, number] = [c[ci + 2] ?? 0, c[ci + 3] ?? 0];
      const p3: [number, number] = [c[ci + 4] ?? 0, c[ci + 5] ?? 0];
      for (let i = 0; i <= 8; i += 1) {
        const [x, y] = cubicAt(cur, p1, p2, p3, i / 8);
        worst = Math.max(worst, Math.abs(Math.hypot(x - cx, y - cy) - r));
      }
      cur = p3;
      ci += 6;
    }
  }
  return worst;
}

describe('PathBuilder', () => {
  it('encodes commands and operands in order', () => {
    const p = new PathBuilder().moveTo(1, 2).lineTo(3, 4).quadTo(5, 6, 7, 8).close().build();
    expect([...p.cmds]).toEqual([
      PATH_CMD.moveTo,
      PATH_CMD.lineTo,
      PATH_CMD.quadTo,
      PATH_CMD.close,
    ]);
    expect([...p.coords]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(isPathWellFormed(p)).toBe(true);
  });

  it('starts a subpath when a line or curve comes first', () => {
    const p = new PathBuilder().lineTo(1, 1).build();
    expect([...p.cmds]).toEqual([PATH_CMD.moveTo]);
    expect(new PathBuilder().close().build().cmds.length).toBe(0);
  });

  it('builds a rectangle as a closed four-corner polygon', () => {
    const p = new PathBuilder().rect(10, 20, 30, 40).build();
    expect([...p.coords]).toEqual([10, 20, 40, 20, 40, 60, 10, 60]);
    expect(p.cmds.at(-1)).toBe(PATH_CMD.close);
  });

  it('keeps arc points on the circle (cubic error under 3e-4 of the radius)', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -50, max: 50, noNaN: true }),
        fc.double({ min: -50, max: 50, noNaN: true }),
        fc.double({ min: 0.5, max: 200, noNaN: true }),
        fc.double({ min: -7, max: 7, noNaN: true }),
        fc.double({ min: -7, max: 7, noNaN: true }),
        (cx, cy, r, a0, a1) => {
          const p = new PathBuilder().arc(cx, cy, r, a0, a1).build();
          expect(isPathWellFormed(p)).toBe(true);
          // Float32 storage adds ~1e-7 relative error on top of the Bezier approximation.
          expect(maxRadialError(p, cx, cy, r)).toBeLessThan(r * 3e-4 + 1e-3);
        },
      ),
    );
  });

  it('reaches the end angle with the last cubic', () => {
    const p = new PathBuilder().arc(0, 0, 10, 0, Math.PI / 2).build();
    const n = p.coords.length;
    expect(p.coords[n - 2]).toBeCloseTo(0, 5);
    expect(p.coords[n - 1]).toBeCloseTo(10, 5);
  });

  it('caps a sweep at one turn and splits it into at most 90 degree segments', () => {
    const p = new PathBuilder().arc(0, 0, 1, 0, 100).build();
    const cubics = p.cmds.filter((c) => c === PATH_CMD.cubicTo).length;
    expect(cubics).toBe(4);
    const down = new PathBuilder().arc(0, 0, 1, 0, -Math.PI).build();
    expect(down.cmds.filter((c) => c === PATH_CMD.cubicTo).length).toBe(2);
    expect(down.coords[down.coords.length - 2]).toBeCloseTo(-1, 5);
  });

  it('builds a closed circle', () => {
    const p = new PathBuilder().circle(5, 5, 2).build();
    expect(p.cmds.at(-1)).toBe(PATH_CMD.close);
    expect(maxRadialError(p, 5, 5, 2)).toBeLessThan(1e-3);
  });

  it('reports the current point', () => {
    const b = new PathBuilder();
    expect(b.current).toBeUndefined();
    b.moveTo(1, 2).lineTo(3, 4);
    expect(b.current).toEqual({ x: 3, y: 4 });
    b.close();
    expect(b.current).toEqual({ x: 1, y: 2 });
  });
});

describe('path validation', () => {
  it('counts operands per command', () => {
    expect(PATH_CMD_ARITY).toHaveLength(5);
    expect(pathCoordCount(Uint8Array.from([0, 3, 4]))).toBe(8);
  });

  it('rejects unknown commands and operand mismatches', () => {
    expect(pathCoordCount(Uint8Array.from([0, 9]))).toBe(-1);
    expect(isPathWellFormed({ cmds: Uint8Array.from([0]), coords: new Float32Array(3) })).toBe(
      false,
    );
    expect(isPathWellFormed({ cmds: Uint8Array.from([9]), coords: new Float32Array(0) })).toBe(
      false,
    );
  });
});

describe('dashArray', () => {
  it('is empty for solid lines and unusable widths', () => {
    expect(dashArray('solid', 2)).toEqual([]);
    expect(dashArray('dashed', 0)).toEqual([]);
    expect(dashArray('dashed', Number.NaN)).toEqual([]);
    expect(dashArray('dotted', -1)).toEqual([]);
  });

  it('scales with the width and keeps hairlines visibly dashed', () => {
    expect(dashArray('dashed', 2)).toEqual([12, 8]);
    expect(dashArray('dotted', 2)).toEqual([2, 4]);
    expect(dashArray('dashed', 0.25)).toEqual([6, 4]);
  });
});

describe('DrawContext', () => {
  it('can be implemented by a plain object (interface only, no DOM)', () => {
    const calls: string[] = [];
    const dc: DrawContext = {
      save: () => calls.push('save'),
      restore: () => calls.push('restore'),
      transform: (m) => calls.push(`transform:${m.join(',')}`),
      clipRect: () => calls.push('clip'),
      fillPath: () => calls.push('fill'),
      strokePath: () => calls.push('stroke'),
      text: () => calls.push('text'),
      glyphs: () => calls.push('glyphs'),
      image: () => calls.push('image'),
      setBlend: (mode) => calls.push(`blend:${mode}`),
      setAlpha: (a) => calls.push(`alpha:${a}`),
    };
    dc.save();
    dc.transform(MAT2D_IDENTITY);
    dc.restore();
    expect(calls).toEqual(['save', 'transform:1,0,0,1,0,0', 'restore']);
    expect(Object.isFrozen(MAT2D_IDENTITY)).toBe(true);
  });
});
