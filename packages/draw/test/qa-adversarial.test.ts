/**
 * QA adversarial tests for @dvizh/draw: path construction against independent geometry, builder
 * isolation, and the shared dash rules.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  PATH_CMD,
  PathBuilder,
  dashArray,
  isPathWellFormed,
  pathCoordCount,
  type DashStyle,
  type PathData,
} from '../src/index';

const TWO_PI = 2 * Math.PI;

interface Cubic {
  from: [number, number];
  c1: [number, number];
  c2: [number, number];
  to: [number, number];
}

/** Collects the cubic segments and the first and last point of a path of moves, lines and cubics. */
function readCubics(p: PathData): {
  start: [number, number];
  cubics: Cubic[];
  end: [number, number];
} {
  let i = 0;
  let cur: [number, number] = [Number.NaN, Number.NaN];
  let start: [number, number] = [Number.NaN, Number.NaN];
  let started = false;
  const cubics: Cubic[] = [];
  const at = (k: number): number => p.coords[k] ?? Number.NaN;
  for (const cmd of p.cmds) {
    if (cmd === PATH_CMD.moveTo || cmd === PATH_CMD.lineTo) {
      cur = [at(i), at(i + 1)];
      if (!started) {
        start = cur;
        started = true;
      }
      i += 2;
    } else if (cmd === PATH_CMD.cubicTo) {
      const to: [number, number] = [at(i + 4), at(i + 5)];
      cubics.push({ from: cur, c1: [at(i), at(i + 1)], c2: [at(i + 2), at(i + 3)], to });
      cur = to;
      i += 6;
    }
  }
  return { start, cubics, end: cur };
}

function cubicPoint(c: Cubic, t: number): [number, number] {
  const u = 1 - t;
  const w0 = u * u * u;
  const w1 = 3 * u * u * t;
  const w2 = 3 * u * t * t;
  const w3 = t * t * t;
  return [
    w0 * c.from[0] + w1 * c.c1[0] + w2 * c.c2[0] + w3 * c.to[0],
    w0 * c.from[1] + w1 * c.c1[1] + w2 * c.c2[1] + w3 * c.to[1],
  ];
}

describe('QA: PathBuilder.arc against circle geometry', () => {
  const centre = fc.double({ min: -1e4, max: 1e4, noNaN: true });
  const radius = fc.double({ min: 0.01, max: 1e3, noNaN: true });
  const angle = fc.double({ min: -20, max: 20, noNaN: true });

  it('starts and ends on the circle at the requested angles, within float32 precision', () => {
    fc.assert(
      fc.property(centre, centre, radius, angle, angle, (cx, cy, r, a0, a1) => {
        const path = new PathBuilder().arc(cx, cy, r, a0, a1).build();
        const sweep = Math.max(-TWO_PI, Math.min(TWO_PI, a1 - a0));
        const { start, end } = readCubics(path);
        const slack = 1e-6 * (Math.max(Math.abs(cx), Math.abs(cy)) + r) + 1e-9;
        expect(Math.abs(start[0] - (cx + r * Math.cos(a0)))).toBeLessThanOrEqual(slack);
        expect(Math.abs(start[1] - (cy + r * Math.sin(a0)))).toBeLessThanOrEqual(slack);
        const eventual = Math.abs(sweep) < Number.EPSILON ? a0 : a0 + sweep;
        expect(Math.abs(end[0] - (cx + r * Math.cos(eventual)))).toBeLessThanOrEqual(slack);
        expect(Math.abs(end[1] - (cy + r * Math.sin(eventual)))).toBeLessThanOrEqual(slack);
      }),
      { numRuns: 400 },
    );
  });

  it('every sampled point lies within 3e-4 of the radius and each cubic spans at most 90 degrees', () => {
    fc.assert(
      fc.property(centre, centre, radius, angle, angle, (cx, cy, r, a0, a1) => {
        const path = new PathBuilder().arc(cx, cy, r, a0, a1).build();
        const { cubics } = readCubics(path);
        const sweep = Math.min(TWO_PI, Math.abs(a1 - a0));
        if (sweep < Number.EPSILON) {
          expect(cubics).toHaveLength(0);
          return;
        }
        expect(cubics).toHaveLength(Math.max(1, Math.ceil(sweep / (Math.PI / 2) - 1e-9)));
        const slack = 1e-6 * (Math.max(Math.abs(cx), Math.abs(cy)) + r);
        for (const cubic of cubics) {
          for (let k = 0; k <= 16; k += 1) {
            const [x, y] = cubicPoint(cubic, k / 16);
            const error = Math.abs(Math.hypot(x - cx, y - cy) - r);
            expect(error).toBeLessThanOrEqual(3e-4 * r + slack);
          }
        }
      }),
      { numRuns: 300 },
    );
  });

  it('caps a sweep of several turns at one full turn', () => {
    const many = new PathBuilder().arc(0, 0, 10, 0, 50 * Math.PI).build();
    const one = new PathBuilder().arc(0, 0, 10, 0, TWO_PI).build();
    expect(Array.from(many.cmds)).toEqual(Array.from(one.cmds));
    expect(Array.from(many.coords)).toEqual(Array.from(one.coords));
    const negative = new PathBuilder().arc(0, 0, 10, 0, -50 * Math.PI).build();
    expect(readCubics(negative).cubics).toHaveLength(4);
  });

  it('sweeps a negative angle the other way: 0 to -90 degrees dips below the axis', () => {
    const path = new PathBuilder().arc(0, 0, 10, 0, -Math.PI / 2).build();
    const { cubics, end } = readCubics(path);
    expect(cubics).toHaveLength(1);
    const middle = cubicPoint(cubics[0] as Cubic, 0.5);
    expect(middle[1]).toBeLessThan(0);
    expect(end[0]).toBeCloseTo(0, 5);
    expect(end[1]).toBeCloseTo(-10, 5);
  });

  it('a full circle encloses pi r squared (shoelace over the sampled outline)', () => {
    const r = 37.5;
    const path = new PathBuilder().circle(12, -7, r).build();
    const { cubics } = readCubics(path);
    const pts: [number, number][] = [];
    for (const cubic of cubics) for (let k = 0; k < 64; k += 1) pts.push(cubicPoint(cubic, k / 64));
    let twiceArea = 0;
    pts.forEach((p, idx) => {
      const q = pts[(idx + 1) % pts.length] as [number, number];
      twiceArea += p[0] * q[1] - q[0] * p[1];
    });
    expect(Math.abs(twiceArea / 2 - Math.PI * r * r) / (Math.PI * r * r)).toBeLessThan(1e-3);
  });
});

describe('QA: PathBuilder state', () => {
  type Step =
    | ['move', number, number]
    | ['line', number, number]
    | ['quad', number, number, number, number]
    | ['cubic', number, number, number, number, number, number]
    | ['close']
    | ['rect', number, number, number, number]
    | ['arc', number, number, number, number, number]
    | ['circle', number, number, number];
  const n = fc.double({ min: -1e3, max: 1e3, noNaN: true });
  const step: fc.Arbitrary<Step> = fc.oneof(
    fc.tuple(fc.constant('move' as const), n, n),
    fc.tuple(fc.constant('line' as const), n, n),
    fc.tuple(fc.constant('quad' as const), n, n, n, n),
    fc.tuple(fc.constant('cubic' as const), n, n, n, n, n, n),
    fc.tuple(fc.constant('close' as const)),
    fc.tuple(fc.constant('rect' as const), n, n, n, n),
    fc.tuple(fc.constant('arc' as const), n, n, fc.double({ min: 0, max: 100, noNaN: true }), n, n),
    fc.tuple(fc.constant('circle' as const), n, n, fc.double({ min: 0, max: 100, noNaN: true })),
  );

  function apply(b: PathBuilder, s: Step): void {
    switch (s[0]) {
      case 'move':
        b.moveTo(s[1], s[2]);
        break;
      case 'line':
        b.lineTo(s[1], s[2]);
        break;
      case 'quad':
        b.quadTo(s[1], s[2], s[3], s[4]);
        break;
      case 'cubic':
        b.cubicTo(s[1], s[2], s[3], s[4], s[5], s[6]);
        break;
      case 'close':
        b.close();
        break;
      case 'rect':
        b.rect(s[1], s[2], s[3], s[4]);
        break;
      case 'arc':
        b.arc(s[1], s[2], s[3], s[4], s[5]);
        break;
      case 'circle':
        b.circle(s[1], s[2], s[3]);
        break;
    }
  }

  it('any sequence of calls builds a well-formed path (property)', () => {
    fc.assert(
      fc.property(fc.array(step, { maxLength: 30 }), (steps) => {
        const b = new PathBuilder();
        for (const s of steps) apply(b, s);
        const path = b.build();
        expect(isPathWellFormed(path)).toBe(true);
        expect(pathCoordCount(path.cmds)).toBe(path.coords.length);
        expect(path.cmds).toBeInstanceOf(Uint8Array);
        expect(path.coords).toBeInstanceOf(Float32Array);
      }),
      { numRuns: 300 },
    );
  });

  it('a built path is isolated from the builder and from other builds', () => {
    const b = new PathBuilder().moveTo(0, 0).lineTo(1, 1);
    const first = b.build();
    const frozenCmds = Array.from(first.cmds);
    const frozenCoords = Array.from(first.coords);
    b.lineTo(5, 5).close();
    const second = b.build();
    expect(Array.from(first.cmds)).toEqual(frozenCmds);
    expect(Array.from(first.coords)).toEqual(frozenCoords);
    expect(second.cmds.length).toBe(first.cmds.length + 2);
    first.coords[0] = 99;
    expect(second.coords[0]).toBe(0);
    expect(first.cmds.buffer).not.toBe(second.cmds.buffer);
  });

  it('starts a subpath implicitly and ignores a close with nothing to close', () => {
    expect(new PathBuilder().close().build().cmds).toHaveLength(0);
    const lineFirst = new PathBuilder().lineTo(3, 4).build();
    expect(Array.from(lineFirst.cmds)).toEqual([PATH_CMD.moveTo]);
    const quadFirst = new PathBuilder().quadTo(1, 2, 3, 4).build();
    expect(Array.from(quadFirst.cmds)).toEqual([PATH_CMD.moveTo, PATH_CMD.quadTo]);
    expect(new PathBuilder().current).toBeUndefined();
  });

  it('tracks the current point through close, so the next segment continues from the subpath start', () => {
    const b = new PathBuilder().moveTo(2, 3).lineTo(10, 3).lineTo(10, 9).close();
    expect(b.current).toEqual({ x: 2, y: 3 });
    b.lineTo(7, 7);
    expect(b.current).toEqual({ x: 7, y: 7 });
  });

  it('detects a malformed path', () => {
    expect(pathCoordCount(Uint8Array.from([PATH_CMD.moveTo, 77]))).toBe(-1);
    expect(
      isPathWellFormed({ cmds: Uint8Array.from([PATH_CMD.moveTo]), coords: new Float32Array(1) }),
    ).toBe(false);
    expect(isPathWellFormed({ cmds: new Uint8Array(0), coords: new Float32Array(0) })).toBe(true);
    expect(
      isPathWellFormed({ cmds: Uint8Array.from([PATH_CMD.close]), coords: new Float32Array(0) }),
    ).toBe(true);
  });
});

describe('QA: dashArray', () => {
  const styles: DashStyle[] = ['solid', 'dashed', 'dotted'];

  it('is empty for solid lines and for widths that cannot be dashed', () => {
    for (const w of [0, -2, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      for (const style of styles) expect(dashArray(style, w)).toEqual([]);
    }
    expect(dashArray('solid', 3)).toEqual([]);
  });

  it('gives positive, finite, scaling lengths for dashed and dotted lines (property)', () => {
    fc.assert(
      fc.property(
        fc.constantFrom<DashStyle>('dashed', 'dotted'),
        fc.double({ min: 1e-6, max: 1e4, noNaN: true }),
        (style, width) => {
          const [on, off] = dashArray(style, width) as [number, number];
          expect(on).toBeGreaterThan(0);
          expect(off).toBeGreaterThan(0);
          expect(Number.isFinite(on) && Number.isFinite(off)).toBe(true);
          // Never under one unit, so a hairline stays visibly dashed.
          expect(Math.min(on, off)).toBeGreaterThanOrEqual(1);
          if (style === 'dashed') expect(on).toBeGreaterThan(off);
          else expect(on).toBeLessThan(off);
        },
      ),
    );
    expect(dashArray('dashed', 10)).toEqual([60, 40]);
    expect(dashArray('dotted', 10)).toEqual([10, 20]);
    expect(dashArray('dashed', 0.1)).toEqual([6, 4]);
  });
});
