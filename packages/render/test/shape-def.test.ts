import fc from 'fast-check';
import { PATH_CMD } from '@dvizh/draw';
import type { Vec2 } from '@dvizh/geom2d';
import { SHAPE_KINDS, getTheme, type ShapeItem } from '@dvizh/schema';
import { describe, expect, it } from 'vitest';
import { localToWorld } from '../src/geometry';
import { HEAD_MIN, ROUND_RECT_RATIO, isFilled, outlinePolygon, shapeDef } from '../src/index';
import { lineGeometry, headPolygon } from '../src/shape-geometry';
import { Recorder, anchorPoints } from './recorder';
import { shape } from './shape-factory';

const CTX = { item: () => undefined, children: () => [] };
const LIGHT = getTheme('light');
const RC = { theme: LIGHT, smoothing: 'medium' } as const;

const FILL = { color: { token: 'ink.red' }, opacity: 1 } as const;
const AREA_KINDS = SHAPE_KINDS.filter((k) => !['line', 'arrow', 'doubleArrow'].includes(k));

const finite = (min: number, max: number) =>
  fc.double({ min, max, noNaN: true, noDefaultInfinity: true });

function hit(item: ShapeItem, p: Vec2, tol = 0): boolean {
  return shapeDef.hitTest(item, p, tol, CTX);
}

describe('shape schema agreement', () => {
  it('every factory shape parses', () => {
    for (const kind of SHAPE_KINDS) expect(() => shape(kind)).not.toThrow();
  });
});

describe('bounds', () => {
  it('contain the whole outline, the stroke and the heads, for every kind and rotation (property)', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...SHAPE_KINDS),
        finite(1, 300),
        finite(1, 300),
        finite(-6, 6),
        finite(-1e4, 1e4),
        finite(-1e4, 1e4),
        finite(0, 20),
        (kind, w, h, rotation, x, y, width) => {
          const points: [number, number][] | undefined =
            kind === 'line' || kind === 'arrow' || kind === 'doubleArrow'
              ? [
                  [0, 0],
                  [w, h],
                ]
              : kind === 'polyline'
                ? [
                    [0, 0],
                    [w, 0],
                    [w / 2, h],
                  ]
                : undefined;
          const item = shape(kind, {
            x,
            y,
            rotation,
            props: {
              w,
              h,
              ...(points === undefined ? {} : { points }),
              stroke: { color: { token: 'ink.default' }, width, dash: 'solid', opacity: 1 },
            },
          });
          const b = shapeDef.bounds(item, CTX);
          const local: Vec2[] =
            kind === 'line' || kind === 'arrow' || kind === 'doubleArrow'
              ? [
                  ...lineGeometry(item.props).points,
                  ...lineGeometry(item.props).heads.flatMap(headPolygon),
                ]
              : kind === 'polyline'
                ? lineGeometry(item.props).points
                : outlinePolygon(item.props, 0.01);
          const tolerance = 1e-6 * (Math.abs(x) + Math.abs(y) + w + h + 1);
          for (const v of local) {
            const p = localToWorld(item, v);
            expect(p.x - width / 2).toBeGreaterThanOrEqual(b.x - tolerance);
            expect(p.y - width / 2).toBeGreaterThanOrEqual(b.y - tolerance);
            expect(p.x + width / 2).toBeLessThanOrEqual(b.x + b.w + tolerance);
            expect(p.y + width / 2).toBeLessThanOrEqual(b.y + b.h + tolerance);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it('are tight for an unrotated rectangle: the box plus half the stroke width and the slack', () => {
    const b = shapeDef.bounds(shape('rect', { x: 10, y: 20 }), CTX);
    expect(b.x).toBeCloseTo(10 - 1 - 0.5, 9);
    expect(b.y).toBeCloseTo(20 - 1 - 0.5, 9);
    expect(b.w).toBeCloseTo(100 + 2 + 1, 9);
    expect(b.h).toBeCloseTo(60 + 2 + 1, 9);
  });

  it('turn with the item: a quarter turn swaps width and height', () => {
    const upright = shapeDef.bounds(shape('rect'), CTX);
    const turned = shapeDef.bounds(shape('rect', { rotation: Math.PI / 2 }), CTX);
    expect(turned.w).toBeCloseTo(upright.h, 6);
    expect(turned.h).toBeCloseTo(upright.w, 6);
  });

  it('are exact for a rotated ellipse (not the rotated box)', () => {
    const item = shape('ellipse', { rotation: Math.PI / 4, props: { w: 200, h: 100 } });
    const b = shapeDef.bounds(item, CTX);
    const half = Math.hypot(100 * Math.SQRT1_2, 50 * Math.SQRT1_2);
    expect(b.w).toBeCloseTo(2 * half + 2 + 1, 6);
    expect(b.h).toBeCloseTo(2 * half + 2 + 1, 6);
  });

  it('include the arrowheads, which stand wider than the line', () => {
    const item = shape('arrow', {
      props: {
        points: [
          [0, 0],
          [100, 0],
        ],
        w: 100,
        h: 0,
        stroke: { color: { token: 'ink.default' }, width: 1, dash: 'solid', opacity: 1 },
      },
    });
    const b = shapeDef.bounds(item, CTX);
    expect(b.h).toBeGreaterThan(HEAD_MIN * 0.7);
  });

  it('survive degenerate geometry', () => {
    const b = shapeDef.bounds(shape('rect', { props: { w: 0, h: 0 } }), CTX);
    expect(Number.isFinite(b.x + b.y + b.w + b.h)).toBe(true);
    expect(b.w).toBeGreaterThan(0);
    const noPoints = shape('line', { props: { points: undefined, w: 40, h: 30 } });
    const nb = shapeDef.bounds(noPoints, CTX);
    expect(nb.w).toBeGreaterThanOrEqual(40);
  });
});

describe('hit testing: hollow versus filled', () => {
  const CENTER: Record<string, Vec2> = {
    rect: { x: 50, y: 30 },
    roundRect: { x: 50, y: 30 },
    ellipse: { x: 50, y: 30 },
    triangle: { x: 50, y: 40 },
    rightTriangle: { x: 20, y: 40 },
    regularPolygon: { x: 50, y: 30 },
    polyline: { x: 50, y: 30 },
  };

  it('a hollow area shape is not hit in its middle, a filled one is, for every kind', () => {
    for (const kind of AREA_KINDS) {
      const middle = CENTER[kind]!;
      const hollow = shape(kind);
      const filled = shape(kind, { props: { fill: FILL } });
      expect(hit(hollow, middle, 4), `${kind} hollow`).toBe(false);
      expect(hit(filled, middle, 4), `${kind} filled`).toBe(true);
      expect(isFilled(hollow.props)).toBe(false);
      expect(isFilled(filled.props)).toBe(true);
    }
  });

  it('a hatched shape counts as filled: its whole area is clickable', () => {
    for (const hatch of ['diagonal', 'cross'] as const) {
      const item = shape('rect', { props: { fill: { ...FILL, hatch } } });
      expect(hit(item, { x: 50, y: 30 })).toBe(true);
    }
    // 'none' is a plain solid fill, still filled.
    expect(
      hit(shape('rect', { props: { fill: { ...FILL, hatch: 'none' } } }), { x: 50, y: 30 }),
    ).toBe(true);
  });

  it('a fill with zero opacity is invisible and so does not count as filled', () => {
    const item = shape('rect', { props: { fill: { color: { token: 'ink.red' }, opacity: 0 } } });
    expect(hit(item, { x: 50, y: 30 }, 4)).toBe(false);
  });

  it('lines never have an inside, even with a fill set on the record', () => {
    const line = shape('line', { props: { fill: FILL } });
    // Off the diagonal but inside the box the diagonal spans.
    expect(hit(line, { x: 90, y: 10 }, 4)).toBe(false);
    expect(hit(line, { x: 50, y: 30 }, 0)).toBe(true);
  });

  it('a filled polyline is filled by its implied closing edge, as SVG does', () => {
    const open = shape('polyline', {
      props: {
        points: [
          [0, 0],
          [100, 0],
          [100, 60],
          [0, 60],
        ],
        fill: FILL,
      },
    });
    expect(hit(open, { x: 50, y: 30 })).toBe(true);
    // The closing edge (100,60)->(0,60) is not drawn: a hollow polyline is not hit on it.
    const hollow = shape('polyline', {
      props: {
        points: [
          [0, 0],
          [100, 0],
          [100, 60],
          [0, 60],
        ],
      },
    });
    expect(hit(hollow, { x: 50, y: 0 }, 0)).toBe(true);
    expect(hit(hollow, { x: 0, y: 30 }, 0)).toBe(false);
  });

  it('the outline of a hollow shape is hit within half the stroke width plus the tolerance', () => {
    const rect = shape('rect', {
      props: { stroke: { color: { token: 'ink.default' }, width: 10, dash: 'solid', opacity: 1 } },
    });
    // The left edge is x = 0; the stroke reaches 5 either side.
    expect(hit(rect, { x: -5, y: 30 }, 0)).toBe(true);
    expect(hit(rect, { x: 5, y: 30 }, 0)).toBe(true);
    expect(hit(rect, { x: -5.5, y: 30 }, 0)).toBe(false);
    expect(hit(rect, { x: -8, y: 30 }, 3)).toBe(true);
    expect(hit(rect, { x: -8.5, y: 30 }, 3)).toBe(false);
    expect(hit(rect, { x: 8, y: 30 }, 3)).toBe(true);
    expect(hit(rect, { x: 8.5, y: 30 }, 3)).toBe(false);
  });

  it('a dashed outline is hit in its gaps too (the shape is one thing)', () => {
    const rect = shape('rect', {
      props: { stroke: { color: { token: 'ink.default' }, width: 2, dash: 'dashed', opacity: 1 } },
    });
    for (let x = 0; x <= 100; x += 3) expect(hit(rect, { x, y: 0 })).toBe(true);
  });

  it('a filled shape is hit outside it only within the tolerance of its outline', () => {
    const rect = shape('rect', { props: { fill: FILL } });
    expect(hit(rect, { x: 50, y: 60 + 1 + 3.9 }, 4)).toBe(true);
    expect(hit(rect, { x: 50, y: 60 + 1 + 4.1 }, 4)).toBe(false);
  });

  it('a stroke width of zero leaves only the tolerance', () => {
    const rect = shape('rect', {
      props: { stroke: { color: { token: 'ink.default' }, width: 0, dash: 'solid', opacity: 1 } },
    });
    expect(hit(rect, { x: 0, y: 30 }, 0)).toBe(true);
    expect(hit(rect, { x: -1, y: 30 }, 0)).toBe(false);
    expect(hit(rect, { x: -1, y: 30 }, 1.5)).toBe(true);
  });

  it('a rounded rectangle is not hit at the box corner it has rounded off', () => {
    const r = ROUND_RECT_RATIO * 60;
    const corner = shape('roundRect', { props: { fill: FILL } });
    const inset = r * (1 - Math.SQRT1_2) * 0.5;
    expect(hit(corner, { x: inset, y: inset }, 0)).toBe(false);
    expect(hit(corner, { x: r, y: r }, 0)).toBe(true);
  });

  it('an ellipse is hit exactly on its boundary and by the exact distance off it', () => {
    const ellipse = shape('ellipse', {
      props: {
        w: 200,
        h: 100,
        stroke: { color: { token: 'ink.default' }, width: 2, dash: 'solid', opacity: 1 },
      },
    });
    expect(hit(ellipse, { x: 0, y: 50 }, 0)).toBe(true);
    expect(hit(ellipse, { x: 100, y: 0 }, 0)).toBe(true);
    expect(hit(ellipse, { x: 100, y: 50 }, 0)).toBe(false);
    // 45 degrees on a circle of radius 100 sits at (100 + 100 cos, 100 + 100 sin).
    const circle = shape('ellipse', { props: { w: 200, h: 200 } });
    const c = { x: 100 + 100 * Math.SQRT1_2, y: 100 + 100 * Math.SQRT1_2 };
    expect(hit(circle, c, 0)).toBe(true);
    expect(hit(circle, { x: c.x + 0.5, y: c.y + 0.5 }, 0)).toBe(true); // 0.707 away
    expect(hit(circle, { x: c.x + 1, y: c.y + 1 }, 0)).toBe(false); // 1.414 away, reach is 1
  });

  it('the head of an arrow is hit, including where it is wider than the shaft', () => {
    const arrow = shape('arrow', {
      props: {
        points: [
          [0, 0],
          [200, 0],
        ],
        w: 200,
        h: 0,
        stroke: { color: { token: 'ink.default' }, width: 2, dash: 'solid', opacity: 1 },
      },
    });
    // Head: length 10, half width 4, back at x = 190.
    expect(hit(arrow, { x: 193, y: 2.5 }, 0)).toBe(true);
    expect(hit(arrow, { x: 193, y: 6 }, 0)).toBe(false);
    expect(hit(arrow, { x: 100, y: 3 }, 0)).toBe(false);
    expect(hit(arrow, { x: 100, y: 0.9 }, 0)).toBe(true);
  });
});

describe('hit testing: rotated shapes', () => {
  it('a long thin rectangle turned a quarter turn is hit where it now is, not where it was', () => {
    const bar = shape('rect', {
      rotation: Math.PI / 2,
      props: { w: 200, h: 4, fill: FILL },
    });
    // Local (0..200, 0..4) rotated 90 degrees about the origin: world x in -4..0, y in 0..200.
    expect(hit(bar, { x: -2, y: 150 }, 0)).toBe(true);
    expect(hit(bar, { x: 100, y: 2 }, 0)).toBe(false);
    expect(hit(bar, { x: -2, y: 250 }, 0)).toBe(false);
  });

  it('agrees with the unrotated shape at the corresponding local point, for every kind (property)', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...SHAPE_KINDS),
        finite(-4, 4),
        finite(-500, 500),
        finite(-500, 500),
        finite(-40, 140),
        finite(-40, 100),
        finite(0, 8),
        fc.boolean(),
        (kind, rotation, x, y, qx, qy, tol, filled) => {
          const props = { fill: filled ? FILL : { color: null, opacity: 1 } };
          const upright = shape(kind, { props });
          const turned = shape(kind, { x, y, rotation, props });
          const world = localToWorld(turned, { x: qx, y: qy });
          const expected = hit(upright, { x: qx, y: qy }, tol);
          const got = hit(turned, world, tol);
          // Rounding can flip a point that sits exactly on the reach; skip those.
          if (got !== expected) {
            const nearEdge = [
              hit(upright, { x: qx, y: qy }, tol + 1e-6),
              hit(upright, { x: qx, y: qy }, tol - 1e-6),
            ];
            expect(nearEdge[0] !== nearEdge[1]).toBe(true);
          }
        },
      ),
      { numRuns: 400 },
    );
  });

  it('a rotated ellipse is hit on its turned boundary', () => {
    const item = shape('ellipse', { rotation: Math.PI / 2, props: { w: 200, h: 100 } });
    // Local right end (200, 50) turns to world (-50, 200).
    expect(hit(item, { x: -50, y: 200 }, 0)).toBe(true);
    expect(hit(item, { x: 200, y: 50 }, 0)).toBe(false);
  });

  it('a rotated, offset triangle keeps its apex where the vertices say', () => {
    const tri = shape('triangle', { x: 300, y: 300, rotation: Math.PI, props: { fill: FILL } });
    // Apex local (50, 0) -> world (300 - 50, 300 - 0) = (250, 300). Base is above it now.
    expect(hit(tri, { x: 250, y: 300 }, 0)).toBe(true);
    expect(hit(tri, { x: 250, y: 270 }, 0)).toBe(true);
    expect(hit(tri, { x: 250, y: 335 }, 0)).toBe(false);
  });
});

describe('drawing', () => {
  function draw(item: ShapeItem): Recorder {
    const dc = new Recorder();
    dc.save();
    shapeDef.draw(item, dc, RC);
    dc.restore();
    return dc;
  }

  it('applies the item placement as one transform and balances the context', () => {
    const dc = draw(shape('rect', { x: 10, y: 20, rotation: 0.5 }));
    expect(dc.depth).toBe(0);
    const stroke = dc.strokes[0]!;
    expect(stroke.matrix[4]).toBeCloseTo(10, 9);
    expect(stroke.matrix[5]).toBeCloseTo(20, 9);
    expect(stroke.matrix[0]).toBeCloseTo(Math.cos(0.5), 9);
    expect(stroke.matrix[1]).toBeCloseTo(Math.sin(0.5), 9);
  });

  it('a hollow shape is only stroked, in its resolved color, width and dash', () => {
    const dc = draw(
      shape('rect', {
        props: {
          stroke: { color: { token: 'ink.red' }, width: 5, dash: 'dashed', opacity: 0.5 },
        },
        opacity: 0.5,
      }),
    );
    expect(dc.fills).toHaveLength(0);
    expect(dc.strokes).toHaveLength(1);
    const s = dc.strokes[0]!.style;
    expect(s.color).toBe(LIGHT.colors['ink.red']);
    expect(s.width).toBe(5);
    expect(s.dash).toBe('dashed');
    expect(s.opacity).toBeCloseTo(0.25, 9);
  });

  it('resolves tokens against the theme and uses an rgba color verbatim', () => {
    const dark = getTheme('dark');
    const dc = new Recorder();
    shapeDef.draw(
      shape('rect', {
        props: { fill: { color: { rgba: '#11223344' }, opacity: 1 } },
      }),
      dc,
      { theme: dark, smoothing: 'medium' },
    );
    expect(dc.fills[0]!.style.color).toBe('#11223344');
    expect(dc.strokes[0]!.style.color).toBe(dark.colors['ink.default']);
  });

  it('a solid fill is one filled path under the stroke, with the fill opacity', () => {
    const dc = draw(
      shape('ellipse', { props: { fill: { color: { token: 'ink.blue' }, opacity: 0.4 } } }),
    );
    expect(dc.fills).toHaveLength(1);
    expect(dc.fills[0]!.style.color).toBe(LIGHT.colors['ink.blue']);
    expect(dc.fills[0]!.style.opacity).toBeCloseTo(0.4, 9);
    expect(dc.strokes).toHaveLength(1);
  });

  it('draws the ellipse as four cubic curves, not a polygon', () => {
    const dc = draw(shape('ellipse'));
    const cmds = Array.from(dc.strokes[0]!.path.cmds);
    expect(cmds.filter((c) => c === PATH_CMD.cubicTo)).toHaveLength(4);
  });

  it('hatching replaces the solid fill by lines in the fill color, inside the outline', () => {
    const dc = draw(shape('rect', { props: { fill: { ...FILL, hatch: 'diagonal' } } }));
    expect(dc.fills).toHaveLength(0);
    expect(dc.strokes).toHaveLength(2); // hatch lines, then the outline
    const hatch = dc.strokes[0]!;
    expect(hatch.style.color).toBe(LIGHT.colors['ink.red']);
    expect(hatch.style.dash).toBe('solid');
    for (const p of anchorPoints(hatch.path)) {
      expect(p.x).toBeGreaterThanOrEqual(-1e-4);
      expect(p.x).toBeLessThanOrEqual(100 + 1e-4);
      expect(p.y).toBeGreaterThanOrEqual(-1e-4);
      expect(p.y).toBeLessThanOrEqual(60 + 1e-4);
    }
    const segments = hatch.path.cmds.length / 2;
    expect(segments).toBeGreaterThan(5);
  });

  it('cross hatching has the lines of both directions', () => {
    const one = draw(shape('rect', { props: { fill: { ...FILL, hatch: 'diagonal' } } }));
    const both = draw(shape('rect', { props: { fill: { ...FILL, hatch: 'cross' } } }));
    expect(both.strokes[0]!.path.cmds.length).toBeGreaterThan(
      one.strokes[0]!.path.cmds.length * 1.5,
    );
  });

  it('hatching a hollow shape or a line draws no hatch', () => {
    expect(
      draw(shape('rect', { props: { fill: { color: null, opacity: 1, hatch: 'cross' } } })).strokes,
    ).toHaveLength(1);
    expect(
      draw(shape('line', { props: { fill: { ...FILL, hatch: 'cross' } } })).strokes,
    ).toHaveLength(1);
  });

  it('draws an arrowhead as a filled triangle in the stroke color, solid even on a dashed line', () => {
    const dc = draw(
      shape('arrow', {
        props: {
          stroke: { color: { token: 'ink.blue' }, width: 2, dash: 'dashed', opacity: 1 },
        },
      }),
    );
    expect(dc.strokes).toHaveLength(1);
    expect(dc.strokes[0]!.style.dash).toBe('dashed');
    expect(dc.fills).toHaveLength(1);
    expect(dc.fills[0]!.style.color).toBe(LIGHT.colors['ink.blue']);
    expect(Array.from(dc.fills[0]!.path.cmds)).toEqual([
      PATH_CMD.moveTo,
      PATH_CMD.lineTo,
      PATH_CMD.lineTo,
      PATH_CMD.close,
    ]);
  });

  it('a double arrow has a head at each end and an arrow only at the end', () => {
    expect(draw(shape('doubleArrow')).fills).toHaveLength(2);
    expect(draw(shape('arrow')).fills).toHaveLength(1);
    expect(draw(shape('line')).fills).toHaveLength(0);
  });

  it('the arrowhead tip sits on the end point and the shaft stops short of it', () => {
    const item = shape('arrow', {
      props: {
        points: [
          [0, 0],
          [100, 0],
        ],
        w: 100,
        h: 0,
      },
    });
    const dc = draw(item);
    const tip = anchorPoints(dc.fills[0]!.path)[0]!;
    expect(tip.x).toBeCloseTo(100, 4);
    expect(tip.y).toBeCloseTo(0, 4);
    const shaftEnd = anchorPoints(dc.strokes[0]!.path).at(-1)!;
    expect(shaftEnd.x).toBeLessThan(100 - 5);
  });

  it('shrinks the head on a short arrow instead of overshooting', () => {
    const item = shape('arrow', {
      props: {
        points: [
          [0, 0],
          [5, 0],
        ],
        w: 5,
        h: 0,
      },
    });
    const g = lineGeometry(item.props);
    expect(g.heads[0]!.length).toBeLessThanOrEqual(5 * 0.6 + 1e-9);
    for (const v of headPolygon(g.heads[0]!)) expect(v.x).toBeGreaterThanOrEqual(-1e-9);
  });

  it('draws nothing for a stroke of width zero or opacity zero and no fill', () => {
    expect(
      draw(
        shape('rect', {
          props: {
            stroke: { color: { token: 'ink.default' }, width: 0, dash: 'solid', opacity: 1 },
          },
        }),
      ).strokes,
    ).toHaveLength(0);
    expect(
      draw(
        shape('rect', {
          props: {
            stroke: { color: { token: 'ink.default' }, width: 2, dash: 'solid', opacity: 0 },
          },
        }),
      ).strokes,
    ).toHaveLength(0);
  });

  it('builds each path once per record and reuses it', () => {
    const item = shape('roundRect', { props: { fill: { ...FILL, hatch: 'cross' } } });
    const a = draw(item);
    const b = draw(item);
    expect(b.strokes[0]!.path).toBe(a.strokes[0]!.path);
    expect(b.strokes[1]!.path).toBe(a.strokes[1]!.path);
    const other = draw({ ...item });
    expect(other.strokes[1]!.path).not.toBe(a.strokes[1]!.path);
  });

  it('draws every kind with finite coordinates, including degenerate sizes', () => {
    for (const kind of SHAPE_KINDS) {
      for (const [w, h] of [
        [0, 0],
        [0, 50],
        [50, 0],
        [1e-9, 1e-9],
        [1e6, 1e6],
      ] as const) {
        const item = shape(kind, {
          props: {
            w,
            h,
            fill: { ...FILL, hatch: 'cross' },
            ...(kind === 'line' || kind === 'arrow' || kind === 'doubleArrow'
              ? {
                  points: [
                    [0, 0],
                    [w, h],
                  ],
                }
              : {}),
          },
        });
        const dc = draw(item);
        for (const d of [...dc.fills, ...dc.strokes]) {
          for (const v of d.path.coords) expect(Number.isFinite(v)).toBe(true);
        }
      }
    }
  });

  it('a huge hatched shape stays cheap: the line count is capped', () => {
    const dc = draw(
      shape('rect', { props: { w: 1e7, h: 1e7, fill: { ...FILL, hatch: 'cross' } } }),
    );
    expect(dc.strokes[0]!.path.cmds.length).toBeLessThan(8000);
  });

  it('every regular polygon touches all four sides of its box', () => {
    for (let sides = 3; sides <= 20; sides += 1) {
      const dc = draw(shape('regularPolygon', { props: { w: 100, h: 80, sides } }));
      const pts = anchorPoints(dc.strokes[0]!.path);
      expect(pts).toHaveLength(sides);
      expect(Math.min(...pts.map((p) => p.x))).toBeCloseTo(0, 4);
      expect(Math.max(...pts.map((p) => p.x))).toBeCloseTo(100, 4);
      expect(Math.min(...pts.map((p) => p.y))).toBeCloseTo(0, 4);
      expect(Math.max(...pts.map((p) => p.y))).toBeCloseTo(80, 4);
    }
  });

  it('a regular polygon in a square box has equal sides', () => {
    const dc = draw(shape('regularPolygon', { props: { w: 100, h: 100, sides: 7 } }));
    const pts = anchorPoints(dc.strokes[0]!.path);
    // The polygon is fitted to the box, which for an odd count is slightly off a true circle
    // arrangement only by a uniform scale of each axis; sides stay within the fit's ratio.
    const lengths = pts.map((p, i) => {
      const q = pts[(i + 1) % pts.length]!;
      return Math.hypot(p.x - q.x, p.y - q.y);
    });
    const mean = lengths.reduce((a, b) => a + b, 0) / lengths.length;
    for (const l of lengths) expect(Math.abs(l - mean) / mean).toBeLessThan(0.06);
  });
});

describe('snap features', () => {
  const points = (features: ReturnType<NonNullable<typeof shapeDef.snapFeatures>>, kind: string) =>
    features
      .filter((f) => f.t === 'point' && f.kind === kind)
      .map((f) => (f.t === 'point' ? f.p : null));

  it('a rectangle offers its corners, side midpoints, center and outline in world space', () => {
    const features = shapeDef.snapFeatures!(shape('rect', { x: 10, y: 20 }));
    expect(points(features, 'vertex')).toEqual([
      { x: 10, y: 20 },
      { x: 110, y: 20 },
      { x: 110, y: 80 },
      { x: 10, y: 80 },
    ]);
    expect(points(features, 'midpoint')).toHaveLength(4);
    expect(points(features, 'center')[0]).toEqual({ x: 60, y: 50 });
    expect(features.some((f) => f.t === 'poly' && f.closed)).toBe(true);
  });

  it('rotates the features with the item', () => {
    const features = shapeDef.snapFeatures!(shape('rect', { rotation: Math.PI / 2 }));
    const corner = points(features, 'vertex')[1]!;
    expect(corner.x).toBeCloseTo(0, 9);
    expect(corner.y).toBeCloseTo(100, 9);
  });

  it('a line is a segment feature with its end points and midpoint', () => {
    const features = shapeDef.snapFeatures!(
      shape('line', {
        props: {
          points: [
            [0, 0],
            [30, 40],
          ],
          w: 30,
          h: 40,
        },
      }),
    );
    const seg = features.find((f) => f.t === 'line');
    expect(seg).toMatchObject({ t: 'line', extent: 'segment', len: 50 });
    expect(points(features, 'vertex')).toHaveLength(2);
    expect(points(features, 'midpoint')[0]).toEqual({ x: 15, y: 20 });
  });

  it('a circle is a circle feature with a center and four quadrants; an ellipse a polygon', () => {
    const circle = shapeDef.snapFeatures!(shape('ellipse', { props: { w: 80, h: 80 } }));
    expect(circle.find((f) => f.t === 'circle')).toMatchObject({ r: 40, c: { x: 40, y: 40 } });
    expect(points(circle, 'quadrant')).toHaveLength(4);
    expect(points(circle, 'center')[0]).toEqual({ x: 40, y: 40 });
    const ellipse = shapeDef.snapFeatures!(shape('ellipse', { props: { w: 80, h: 40 } }));
    expect(ellipse.find((f) => f.t === 'circle')).toBeUndefined();
    expect(ellipse.some((f) => f.t === 'poly')).toBe(true);
  });

  it('a triangle offers its centroid as center', () => {
    const features = shapeDef.snapFeatures!(shape('triangle', { props: { w: 90, h: 60 } }));
    const c = points(features, 'center')[0]!;
    expect(c.x).toBeCloseTo(45, 9);
    expect(c.y).toBeCloseTo(40, 9);
    expect(points(features, 'vertex')).toHaveLength(3);
  });

  it('every kind offers at least one feature, all finite', () => {
    for (const kind of SHAPE_KINDS) {
      const features = shapeDef.snapFeatures!(shape(kind, { x: 5, y: -7, rotation: 1 }));
      expect(features.length, kind).toBeGreaterThan(0);
      for (const f of features) {
        const nums: number[] =
          f.t === 'point'
            ? [f.p.x, f.p.y]
            : f.t === 'line'
              ? [f.p.x, f.p.y, f.d.x, f.d.y]
              : f.t === 'circle' || f.t === 'arc'
                ? [f.c.x, f.c.y, f.r]
                : f.pts.flatMap((p) => [p.x, p.y]);
        for (const n of nums) expect(Number.isFinite(n)).toBe(true);
      }
    }
  });
});
