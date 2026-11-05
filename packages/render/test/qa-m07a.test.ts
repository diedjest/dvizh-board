/**
 * QA (M07a): adversarial tests with independent oracles. Nothing here reuses the geometry helpers
 * of `src/`; distances and containment are computed again in world space from first principles.
 */
import fc from 'fast-check';
import type { Vec2 } from '@dvizh/geom2d';
import {
  deterministicId,
  type AnyItem,
  type ItemId,
  type PageId,
  type ShapeItem,
} from '@dvizh/schema';
import { DocStore } from '@dvizh/store';
import { describe, expect, it } from 'vitest';
import { HIT_TOLERANCE_PX, SceneIndex, createItemDefs, type ShapeKind } from '../src/index';
import { shape } from './shape-factory';

const P1 = deterministicId('page', 1) as PageId;
const id = (n: number): ItemId => deterministicId('item', n) as ItemId;
const FILL = { color: { token: 'ink.red' }, opacity: 1 } as const;
const HOLLOW = { color: null, opacity: 1 } as const;

function setup() {
  const store = new DocStore();
  const registry = createItemDefs();
  const errors: unknown[] = [];
  const scene = new SceneIndex({ store, registry, onError: (e) => errors.push(e) });
  return { store, registry, scene, errors };
}

// --- Independent geometry ----------------------------------------------------------------------

function toWorld(item: ShapeItem, v: Vec2): Vec2 {
  const c = Math.cos(item.rotation);
  const s = Math.sin(item.rotation);
  return { x: item.x + c * v.x - s * v.y, y: item.y + s * v.x + c * v.y };
}

function segDist(p: Vec2, a: Vec2, b: Vec2): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const l2 = abx * abx + aby * aby;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * abx + (p.y - a.y) * aby) / l2));
  return Math.hypot(p.x - a.x - t * abx, p.y - a.y - t * aby);
}

/** Winding number test, a different algorithm from the even-odd ray cast in `src/`. */
function windingInside(p: Vec2, poly: readonly Vec2[]): boolean {
  let wn = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const cross = (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y);
    if (a.y <= p.y) {
      if (b.y > p.y && cross > 0) wn += 1;
    } else if (b.y <= p.y && cross < 0) wn -= 1;
  }
  return wn !== 0;
}

/** The corners of a polygon kind, written out again from the section 6.4 description. */
function localPolygon(kind: ShapeKind, w: number, h: number, sides: number): Vec2[] {
  switch (kind) {
    case 'rect':
      return [
        { x: 0, y: 0 },
        { x: w, y: 0 },
        { x: w, y: h },
        { x: 0, y: h },
      ];
    case 'triangle':
      return [
        { x: w / 2, y: 0 },
        { x: w, y: h },
        { x: 0, y: h },
      ];
    case 'rightTriangle':
      return [
        { x: 0, y: 0 },
        { x: w, y: h },
        { x: 0, y: h },
      ];
    case 'regularPolygon': {
      const raw = Array.from({ length: sides }, (_, k) => ({
        x: Math.cos(-Math.PI / 2 + (2 * Math.PI * k) / sides),
        y: Math.sin(-Math.PI / 2 + (2 * Math.PI * k) / sides),
      }));
      const xs = raw.map((r) => r.x);
      const ys = raw.map((r) => r.y);
      const x0 = Math.min(...xs);
      const y0 = Math.min(...ys);
      return raw.map((r) => ({
        x: ((r.x - x0) / (Math.max(...xs) - x0)) * w,
        y: ((r.y - y0) / (Math.max(...ys) - y0)) * h,
      }));
    }
    default:
      throw new Error(kind);
  }
}

const POLY_KINDS = ['rect', 'triangle', 'rightTriangle', 'regularPolygon'] as const;

describe('rotated polygon shapes against a world-space oracle (property)', () => {
  const seen = { hit: 0, miss: 0 };
  it('hit exactly when within (half stroke + tolerance) of the world outline, or inside when filled', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...POLY_KINDS),
        fc.integer({ min: 3, max: 12 }),
        fc.double({ min: -500, max: 500, noNaN: true }),
        fc.double({ min: -500, max: 500, noNaN: true }),
        fc.double({ min: 1, max: 300, noNaN: true }),
        fc.double({ min: 1, max: 300, noNaN: true }),
        fc.double({ min: -7, max: 7, noNaN: true }),
        fc.double({ min: 0.5, max: 20, noNaN: true }),
        fc.boolean(),
        fc.constantFrom(0.02, 0.25, 1, 4, 64),
        fc.array(
          fc.tuple(
            fc.double({ min: -1, max: 1, noNaN: true }),
            fc.double({ min: -1, max: 1, noNaN: true }),
          ),
          {
            minLength: 6,
            maxLength: 12,
          },
        ),
        (kind, sides, x, y, w, h, rot, width, filled, zoom, probes) => {
          const item = shape(kind, {
            id: id(1),
            x,
            y,
            rotation: rot,
            props: {
              w,
              h,
              ...(kind === 'regularPolygon' ? { sides } : {}),
              stroke: { color: { token: 'ink.default' }, width, dash: 'solid', opacity: 1 },
              fill: filled ? FILL : HOLLOW,
            },
          });
          const store = new DocStore();
          const s = new SceneIndex({ store, registry: createItemDefs() });
          store.transact((tx) => tx.put(item));
          const poly = localPolygon(kind, w, h, sides).map((v) => toWorld(item, v));
          const tol = HIT_TOLERANCE_PX / zoom;
          const reach = width / 2 + tol;
          const span = Math.max(w, h) + 2 * reach;
          for (const [fx, fy] of probes) {
            // Probes spread over the item's neighbourhood, centred on its middle.
            const mid = toWorld(item, { x: w / 2, y: h / 2 });
            const p = { x: mid.x + (fx * span) / 1.3, y: mid.y + (fy * span) / 1.3 };
            let d = Infinity;
            for (let i = 0; i < poly.length; i += 1) {
              d = Math.min(d, segDist(p, poly[i]!, poly[(i + 1) % poly.length]!));
            }
            // Leave out probes that sit on a decision boundary: rounding decides those.
            if (Math.abs(d - reach) < 1e-6 * Math.max(1, reach) || d < 1e-6) continue;
            const inside = windingInside(p, poly);
            const expected = d <= reach || (filled && inside);
            const got = s.hitTest(P1, p, { zoom }) !== null;
            seen[expected ? 'hit' : 'miss'] += 1;
            expect(got, `${kind} d=${d} reach=${reach} inside=${inside}`).toBe(expected);
          }
        },
      ),
      { numRuns: 300 },
    );
    // The oracle was exercised both ways, so agreement is not vacuous.
    expect(seen.hit).toBeGreaterThan(200);
    expect(seen.miss).toBeGreaterThan(200);
  });
});

describe('rotated ellipse and rounded rectangle against sampling oracles (property)', () => {
  it('ellipse: hit iff within reach of the boundary (dense sampling), or inside when filled', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -300, max: 300, noNaN: true }),
        fc.double({ min: -300, max: 300, noNaN: true }),
        fc.double({ min: 2, max: 300, noNaN: true }),
        fc.double({ min: 2, max: 300, noNaN: true }),
        fc.double({ min: -7, max: 7, noNaN: true }),
        fc.double({ min: 0.5, max: 12, noNaN: true }),
        fc.boolean(),
        fc.constantFrom(0.05, 1, 16),
        fc.array(
          fc.tuple(
            fc.double({ min: -1, max: 1, noNaN: true }),
            fc.double({ min: -1, max: 1, noNaN: true }),
          ),
          {
            minLength: 6,
            maxLength: 10,
          },
        ),
        (x, y, w, h, rot, width, filled, zoom, probes) => {
          const store = new DocStore();
          const scene = new SceneIndex({ store, registry: createItemDefs() });
          const item = shape('ellipse', {
            id: id(1),
            x,
            y,
            rotation: rot,
            props: {
              w,
              h,
              stroke: { color: { token: 'ink.default' }, width, dash: 'solid', opacity: 1 },
              fill: filled ? FILL : HOLLOW,
            },
          });
          store.transact((tx) => tx.put(item));
          const rx = w / 2;
          const ry = h / 2;
          const N = 6000;
          const ring = Array.from({ length: N }, (_, k) => {
            const a = (2 * Math.PI * k) / N;
            return toWorld(item, { x: rx + rx * Math.cos(a), y: ry + ry * Math.sin(a) });
          });
          const reach = width / 2 + HIT_TOLERANCE_PX / zoom;
          const mid = toWorld(item, { x: rx, y: ry });
          const span = Math.max(w, h) + 2 * reach;
          // The sampled distance overshoots the true one by at most the chord error.
          const slack = (Math.max(rx, ry) * (2 * Math.PI) ** 2) / (2 * N * N) + 1e-6;
          for (const [fx, fy] of probes) {
            const p = { x: mid.x + (fx * span) / 1.3, y: mid.y + (fy * span) / 1.3 };
            let d = Infinity;
            for (let i = 0; i < N; i += 1) {
              d = Math.min(d, segDist(p, ring[i]!, ring[(i + 1) % N]!));
            }
            if (Math.abs(d - reach) <= slack + 1e-6 * reach || d < 1e-4) continue;
            // Containment by the implicit equation in local coordinates, with an explicit turn back.
            const dx = p.x - x;
            const dy = p.y - y;
            const c = Math.cos(rot);
            const s = Math.sin(rot);
            const lx = c * dx + s * dy;
            const ly = -s * dx + c * dy;
            const inside = ((lx - rx) / rx) ** 2 + ((ly - ry) / ry) ** 2 < 1;
            const expected = d <= reach || (filled && inside);
            expect(scene.hitTest(P1, p, { zoom }) !== null).toBe(expected);
          }
        },
      ),
      { numRuns: 120 },
    );
  });

  it('roundRect: hit iff within reach of the outline (corner arcs sampled), or inside when filled', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -300, max: 300, noNaN: true }),
        fc.double({ min: -300, max: 300, noNaN: true }),
        fc.double({ min: 5, max: 300, noNaN: true }),
        fc.double({ min: 5, max: 300, noNaN: true }),
        fc.double({ min: -7, max: 7, noNaN: true }),
        fc.double({ min: 0.5, max: 12, noNaN: true }),
        fc.boolean(),
        fc.constantFrom(0.05, 1, 16),
        fc.array(
          fc.tuple(
            fc.double({ min: -1, max: 1, noNaN: true }),
            fc.double({ min: -1, max: 1, noNaN: true }),
          ),
          {
            minLength: 6,
            maxLength: 10,
          },
        ),
        (x, y, w, h, rot, width, filled, zoom, probes) => {
          const store = new DocStore();
          const scene = new SceneIndex({ store, registry: createItemDefs() });
          const item = shape('roundRect', {
            id: id(1),
            x,
            y,
            rotation: rot,
            props: {
              w,
              h,
              stroke: { color: { token: 'ink.default' }, width, dash: 'solid', opacity: 1 },
              fill: filled ? FILL : HOLLOW,
            },
          });
          store.transact((tx) => tx.put(item));
          // The corner radius is a fifth of the shorter side (the documented ratio).
          const r = 0.2 * Math.min(w, h);
          const per = 800;
          const ring: Vec2[] = [];
          const corner = (cx: number, cy: number, a0: number): void => {
            for (let i = 0; i <= per; i += 1) {
              const a = a0 + ((Math.PI / 2) * i) / per;
              ring.push(toWorld(item, { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) }));
            }
          };
          corner(w - r, r, -Math.PI / 2);
          corner(w - r, h - r, 0);
          corner(r, h - r, Math.PI / 2);
          corner(r, r, Math.PI);
          const reach = width / 2 + HIT_TOLERANCE_PX / zoom;
          const mid = toWorld(item, { x: w / 2, y: h / 2 });
          const span = Math.max(w, h) + 2 * reach;
          for (const [fx, fy] of probes) {
            const p = { x: mid.x + (fx * span) / 1.3, y: mid.y + (fy * span) / 1.3 };
            let d = Infinity;
            for (let i = 0; i < ring.length; i += 1) {
              d = Math.min(d, segDist(p, ring[i]!, ring[(i + 1) % ring.length]!));
            }
            if (Math.abs(d - reach) < 1e-4 || d < 1e-4) continue;
            const inside = windingInside(p, ring);
            const expected = d <= reach || (filled && inside);
            expect(scene.hitTest(P1, p, { zoom }) !== null).toBe(expected);
          }
        },
      ),
      { numRuns: 120 },
    );
  });
});

describe('line shapes against a world-space oracle (property)', () => {
  it('line, polyline: hit within half the width plus tolerance of the world path; a fill closes a polyline', () => {
    fc.assert(
      fc.property(
        fc.constantFrom('line', 'polyline') as fc.Arbitrary<ShapeKind>,
        fc.array(
          fc.tuple(
            fc.double({ min: -200, max: 200, noNaN: true }),
            fc.double({ min: -200, max: 200, noNaN: true }),
          ),
          { minLength: 3, maxLength: 7 },
        ),
        fc.double({ min: -300, max: 300, noNaN: true }),
        fc.double({ min: -300, max: 300, noNaN: true }),
        fc.double({ min: -7, max: 7, noNaN: true }),
        fc.double({ min: 0.5, max: 12, noNaN: true }),
        fc.boolean(),
        fc.constantFrom(0.05, 1, 16),
        fc.array(
          fc.tuple(
            fc.double({ min: -1, max: 1, noNaN: true }),
            fc.double({ min: -1, max: 1, noNaN: true }),
          ),
          {
            minLength: 6,
            maxLength: 10,
          },
        ),
        (kind, rawPts, x, y, rot, width, filled, zoom, probes) => {
          const pts: [number, number][] = kind === 'line' ? [rawPts[0]!, rawPts[1]!] : rawPts;
          const xs = pts.map((p) => p[0]);
          const ys = pts.map((p) => p[1]);
          const store = new DocStore();
          const scene = new SceneIndex({ store, registry: createItemDefs() });
          const item = shape(kind, {
            id: id(1),
            x,
            y,
            rotation: rot,
            props: {
              w: Math.max(...xs) - Math.min(...xs),
              h: Math.max(...ys) - Math.min(...ys),
              points: pts,
              stroke: { color: { token: 'ink.default' }, width, dash: 'solid', opacity: 1 },
              fill: filled ? FILL : HOLLOW,
            },
          });
          store.transact((tx) => tx.put(item));
          const world = pts.map(([px, py]) => toWorld(item, { x: px, y: py }));
          const reach = width / 2 + HIT_TOLERANCE_PX / zoom;
          const cx = world.reduce((s, v) => s + v.x, 0) / world.length;
          const cy = world.reduce((s, v) => s + v.y, 0) / world.length;
          const span = 400 + 2 * reach;
          for (const [fx, fy] of probes) {
            const p = { x: cx + (fx * span) / 1.5, y: cy + (fy * span) / 1.5 };
            let d = Infinity;
            for (let i = 0; i + 1 < world.length; i += 1) {
              d = Math.min(d, segDist(p, world[i]!, world[i + 1]!));
            }
            if (Math.abs(d - reach) < 1e-6 * Math.max(1, reach)) continue;
            const expectedOutline = d <= reach;
            const got = scene.hitTest(P1, p, { zoom }) !== null;
            if (kind === 'line') {
              // A line never has an inside, whatever its fill says.
              expect(got).toBe(expectedOutline);
            } else if (!filled) {
              expect(got).toBe(expectedOutline);
            } else {
              // A filled polyline is also hit inside the closed polygon (and by its closing edge's
              // reach, which is part of the stroke only when it is part of the path: it is not).
              const inside = windingInside(p, world);
              // Even-odd and winding differ for self-intersecting paths; compare the safe cases.
              if (expectedOutline) expect(got).toBe(true);
              else if (!inside) {
                // Outside both, within tolerance of nothing: only the closing edge could explain a hit
                // and a hit there would be a defect of the open stroke.
                const closing = segDist(p, world[world.length - 1]!, world[0]!);
                if (closing > reach) expect(got).toBe(false);
              }
            }
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});

// --- The spatial prefilter must never hide a hit ------------------------------------------------

const ALL_KINDS: ShapeKind[] = [
  'line',
  'arrow',
  'doubleArrow',
  'rect',
  'roundRect',
  'ellipse',
  'triangle',
  'rightTriangle',
  'regularPolygon',
  'polyline',
];

function anyShape(
  kind: ShapeKind,
  n: number,
  g: {
    x: number;
    y: number;
    w: number;
    h: number;
    rot: number;
    width: number;
    dash: 'solid' | 'dashed' | 'dotted';
    filled: boolean;
    index: string;
    pts: [number, number][];
  },
): ShapeItem {
  const isPoint = kind === 'line' || kind === 'arrow' || kind === 'doubleArrow';
  const pts: [number, number][] = isPoint ? [g.pts[0]!, g.pts[1]!] : g.pts;
  return shape(kind, {
    id: id(n),
    index: g.index,
    x: g.x,
    y: g.y,
    rotation: g.rot,
    props: {
      w: g.w,
      h: g.h,
      ...(kind === 'regularPolygon' ? { sides: 3 + (n % 7) } : {}),
      ...(isPoint || kind === 'polyline' ? { points: pts } : {}),
      stroke: { color: { token: 'ink.default' }, width: g.width, dash: g.dash, opacity: 1 },
      fill: g.filled ? FILL : HOLLOW,
    },
  });
}

describe('the rbush prefilter never hides a hit (property over all ten kinds)', () => {
  it('hitAll equals a scan of every definition, with thick strokes, arrowheads and every zoom', () => {
    const spec = fc.record({
      kind: fc.constantFrom(...ALL_KINDS),
      x: fc.double({ min: -200, max: 200, noNaN: true }),
      y: fc.double({ min: -200, max: 200, noNaN: true }),
      w: fc.double({ min: 0, max: 150, noNaN: true }),
      h: fc.double({ min: 0, max: 150, noNaN: true }),
      rot: fc.double({ min: -7, max: 7, noNaN: true }),
      width: fc.double({ min: 0, max: 60, noNaN: true }),
      dash: fc.constantFrom('solid', 'dashed', 'dotted') as fc.Arbitrary<
        'solid' | 'dashed' | 'dotted'
      >,
      filled: fc.boolean(),
      index: fc.constantFrom('a0', 'a1', 'a2'),
      pts: fc.array(
        fc.tuple(
          fc.double({ min: -150, max: 150, noNaN: true }),
          fc.double({ min: -150, max: 150, noNaN: true }),
        ),
        {
          minLength: 3,
          maxLength: 5,
        },
      ),
    });
    fc.assert(
      fc.property(
        fc.array(spec, { minLength: 1, maxLength: 12 }),
        fc.array(
          fc.record({
            x: fc.double({ min: -420, max: 420, noNaN: true }),
            y: fc.double({ min: -420, max: 420, noNaN: true }),
          }),
          { minLength: 8, maxLength: 20 },
        ),
        fc.constantFrom(0.02, 0.1, 1, 8, 64),
        (specs, probes, zoom) => {
          const store = new DocStore();
          const registry = createItemDefs();
          const scene = new SceneIndex({ store, registry });
          store.transact((tx) => {
            specs.forEach((s, i) => tx.put(anyShape(s.kind, i + 1, s)));
          });
          const tol = HIT_TOLERANCE_PX / zoom;
          // Probes: the random ones, plus points just around each item's own anchor points.
          const extra: Vec2[] = [];
          for (const item of store.query.itemsByPage(P1)) {
            const b = registry.bounds(item, scene.ctx)!;
            extra.push(
              { x: b.x - tol * 0.99, y: b.y + b.h / 2 },
              { x: b.x + b.w + tol * 0.99, y: b.y + b.h / 2 },
              { x: b.x + b.w / 2, y: b.y - tol * 0.99 },
              { x: b.x + b.w / 2, y: b.y + b.h + tol * 0.99 },
              { x: b.x + b.w / 2, y: b.y + b.h / 2 },
            );
          }
          for (const p of [...probes, ...extra]) {
            const expected = [...store.query.itemsByPage(P1)]
              .sort((a, b) =>
                a.index !== b.index ? (a.index < b.index ? -1 : 1) : a.id < b.id ? -1 : 1,
              )
              .reverse()
              .filter((item) => registry.hitTest(item, p, tol, scene.ctx))
              .map((item) => item.id);
            expect(scene.hitAll(P1, p, { zoom }).map((i) => i.id)).toEqual(expected);
          }
        },
      ),
      { numRuns: 250 },
    );
  });

  it('a hit is always inside the bounds the definition reports, widened by the tolerance', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...ALL_KINDS),
        fc.double({ min: -200, max: 200, noNaN: true }),
        fc.double({ min: -200, max: 200, noNaN: true }),
        fc.double({ min: 0, max: 150, noNaN: true }),
        fc.double({ min: 0, max: 150, noNaN: true }),
        fc.double({ min: -7, max: 7, noNaN: true }),
        fc.double({ min: 0, max: 60, noNaN: true }),
        fc.boolean(),
        fc.array(
          fc.tuple(
            fc.double({ min: -150, max: 150, noNaN: true }),
            fc.double({ min: -150, max: 150, noNaN: true }),
          ),
          {
            minLength: 3,
            maxLength: 5,
          },
        ),
        fc.double({ min: 0.01, max: 100, noNaN: true }),
        fc.array(
          fc.tuple(
            fc.double({ min: -1, max: 1, noNaN: true }),
            fc.double({ min: -1, max: 1, noNaN: true }),
          ),
          {
            minLength: 10,
            maxLength: 20,
          },
        ),
        (kind, x, y, w, h, rot, width, filled, pts, zoom, probes) => {
          const registry = createItemDefs();
          const store = new DocStore();
          const scene = new SceneIndex({ store, registry });
          const item = anyShape(kind, 1, {
            x,
            y,
            w,
            h,
            rot,
            width,
            dash: 'solid',
            filled,
            index: 'a0',
            pts,
          });
          const b = registry.bounds(item, scene.ctx)!;
          const tol = HIT_TOLERANCE_PX / zoom;
          for (const [fx, fy] of probes) {
            const p = {
              x: b.x + b.w / 2 + (fx * (b.w + 4 * tol + 10)) / 1,
              y: b.y + b.h / 2 + (fy * (b.h + 4 * tol + 10)) / 1,
            };
            if (registry.hitTest(item, p, tol, scene.ctx)) {
              expect(p.x).toBeGreaterThanOrEqual(b.x - tol - 1e-9);
              expect(p.x).toBeLessThanOrEqual(b.x + b.w + tol + 1e-9);
              expect(p.y).toBeGreaterThanOrEqual(b.y - tol - 1e-9);
              expect(p.y).toBeLessThanOrEqual(b.y + b.h + tol + 1e-9);
            }
          }
        },
      ),
      { numRuns: 400 },
    );
  });

  it('filled never hits less than hollow, and a hollow hit is always a filled hit (monotone)', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...ALL_KINDS),
        fc.double({ min: 1, max: 150, noNaN: true }),
        fc.double({ min: 1, max: 150, noNaN: true }),
        fc.double({ min: -7, max: 7, noNaN: true }),
        fc.double({ min: 0, max: 20, noNaN: true }),
        fc.array(
          fc.tuple(
            fc.double({ min: -150, max: 150, noNaN: true }),
            fc.double({ min: -150, max: 150, noNaN: true }),
          ),
          {
            minLength: 3,
            maxLength: 5,
          },
        ),
        fc.array(
          fc.tuple(
            fc.double({ min: -1, max: 1, noNaN: true }),
            fc.double({ min: -1, max: 1, noNaN: true }),
          ),
          {
            minLength: 10,
            maxLength: 20,
          },
        ),
        fc.constantFrom(0.1, 1, 10),
        (kind, w, h, rot, width, pts, probes, zoom) => {
          const registry = createItemDefs();
          const store = new DocStore();
          const scene = new SceneIndex({ store, registry });
          const base = { x: 3, y: -4, w, h, rot, width, dash: 'solid' as const, index: 'a0', pts };
          const hollow = anyShape(kind, 1, { ...base, filled: false });
          const filled = anyShape(kind, 1, { ...base, filled: true });
          const tol = HIT_TOLERANCE_PX / zoom;
          for (const [fx, fy] of probes) {
            const p = { x: fx * (w + 100), y: fy * (h + 100) };
            if (registry.hitTest(hollow, p, tol, scene.ctx)) {
              expect(registry.hitTest(filled, p, tol, scene.ctx)).toBe(true);
            }
          }
        },
      ),
      { numRuns: 300 },
    );
  });
});

describe('degenerate input', () => {
  it('NaN or infinite probe points and absurd options never throw and never hit', () => {
    const { store, scene } = setup();
    store.transact((tx) => {
      tx.put(shape('rect', { id: id(1), props: { fill: FILL } }));
      tx.put(shape('ellipse', { id: id(2), props: { fill: FILL } }));
    });
    for (const p of [
      { x: NaN, y: 0 },
      { x: 0, y: NaN },
      { x: Infinity, y: 0 },
      { x: 0, y: -Infinity },
    ]) {
      expect(scene.hitAll(P1, p, { zoom: 1 })).toEqual([]);
    }
    expect(() => scene.hitAll(P1, { x: 1, y: 1 }, { zoom: NaN })).toThrow(RangeError);
    expect(() => scene.hitAll(P1, { x: 1, y: 1 }, { zoom: 0 })).toThrow(RangeError);
    expect(() => scene.hitAll(P1, { x: 1, y: 1 }, { zoom: -2 })).toThrow(RangeError);
    expect(() => scene.hitAll(P1, { x: 1, y: 1 }, { zoom: Infinity })).toThrow(RangeError);
  });

  it('a zero tolerance hits exactly the drawn ink and nothing beyond it', () => {
    const { store, scene } = setup();
    store.transact((tx) =>
      tx.put(
        shape('rect', {
          id: id(1),
          props: {
            w: 100,
            h: 50,
            stroke: { color: { token: 'ink.default' }, width: 10, dash: 'solid', opacity: 1 },
          },
        }),
      ),
    );
    const at = (x: number, y: number): boolean =>
      scene.hitTest(P1, { x, y }, { zoom: 1, tolerancePx: 0 }) !== null;
    // Half the stroke (5) either side of the left edge x = 0.
    expect(at(-4.9, 25)).toBe(true);
    expect(at(4.9, 25)).toBe(true);
    expect(at(-5.1, 25)).toBe(false);
    expect(at(5.1, 25)).toBe(false);
    expect(at(50, 25)).toBe(false);
  });

  it('hollow, zero-width, invisible-stroke shapes keep a tolerance-wide pick area, never more', () => {
    const { store, scene } = setup();
    store.transact((tx) =>
      tx.put(
        shape('rect', {
          id: id(1),
          props: {
            w: 100,
            h: 50,
            stroke: { color: { token: 'ink.default' }, width: 0, dash: 'solid', opacity: 1 },
          },
        }),
      ),
    );
    const zoom = 2;
    const at = (x: number): boolean => scene.hitTest(P1, { x, y: 25 }, { zoom }) !== null;
    expect(at(-2.4)).toBe(true);
    expect(at(-2.6)).toBe(false);
    expect(at(50)).toBe(false);
  });

  it('a pile of 300 shapes dropped in one transaction is indexed, then all removed in another', () => {
    const { store, scene } = setup();
    const items: AnyItem[] = [];
    for (let i = 0; i < 300; i += 1) {
      items.push(
        shape(ALL_KINDS[i % ALL_KINDS.length]!, {
          id: id(i + 1),
          index: `a${String(i).padStart(4, '0')}`,
          x: (i % 20) * 30,
          y: Math.floor(i / 20) * 30,
        }),
      );
    }
    store.transact((tx) => items.forEach((item) => tx.put(item)));
    const all = { x: -100, y: -100, w: 2000, h: 2000 };
    expect(scene.query(P1, all)).toHaveLength(300);
    store.transact((tx) => items.forEach((item) => tx.remove(item.id as ItemId)));
    expect(scene.query(P1, all)).toHaveLength(0);
    expect(scene.contentBounds(P1)).toBeNull();
    store.undo();
    expect(scene.query(P1, all)).toHaveLength(300);
  });
});
