/**
 * The `ItemDef` of a shape (ARCHITECTURE.md sections 6.4 and 10.6): line, arrow, doubleArrow,
 * rect, roundRect, ellipse, triangle, rightTriangle, regularPolygon and polyline, each with a
 * stroke (color, width, dash, opacity) and, for the area shapes, a fill (solid or hatched).
 *
 * Fill semantics: `fill.color === null` is hollow. Otherwise the area is filled solid, or, when
 * `fill.hatch` is `diagonal` or `cross`, covered with hatch lines in the fill color instead of a
 * solid fill. A polyline's fill covers the polygon obtained by closing it, as SVG does; its stroke
 * stays open.
 *
 * Hit testing: a hollow shape is hit only near its stroke; a filled one (or a hatched one) also
 * anywhere inside. Both allow the stroke's half width plus the caller's tolerance.
 */
import type { DrawContext, PathData } from '@dvizh/draw';
import { PathBuilder } from '@dvizh/draw';
import type { Rect, SnapFeature, Vec2 } from '@dvizh/geom2d';
import { ShapePropsSchema, type ShapeItem } from '@dvizh/schema';
import {
  EPS,
  axisMap,
  boxToRect,
  distToEllipse,
  distToPolyline,
  emptyBox,
  growBox,
  localToWorld,
  padBox,
  placementMatrix,
  pointInPolygon,
  signedDistRoundRect,
  worldToLocal,
  type Box,
} from './geometry';
import { hatchSegments } from './hatch';
import type { ItemDef, RenderContext, ResizeInfo } from './item-def';
import {
  FLATTEN_ERROR,
  HATCH_SPACING,
  MAX_HATCH_LINES,
  headPolygon,
  isFillable,
  isLineKind,
  isPointKind,
  lineGeometry,
  outlinePolygon,
  pointsOf,
  polygonVertices,
  roundRectRadius,
  type ShapeProps,
} from './shape-geometry';
import { resolveColor } from './theme';

/** Extra room around bounds for antialiasing, in world units. */
export const BOUNDS_SLACK = 0.5;
/** Circle approximation by four cubic Beziers. */
const KAPPA = 0.5522847498307936;

/** True when the shape's fill covers its area (a hatch counts: the whole area is clickable). */
export function isFilled(props: ShapeProps): boolean {
  return isFillable(props.kind) && props.fill.color !== null && props.fill.opacity > 0;
}

function strokeVisible(props: ShapeProps): boolean {
  return props.stroke.width > 0 && props.stroke.opacity > 0;
}

// --- Paths ----------------------------------------------------------------------------------

function polygonPath(pts: readonly Vec2[], closed: boolean): PathData {
  const b = new PathBuilder();
  pts.forEach((p, i) => (i === 0 ? b.moveTo(p.x, p.y) : b.lineTo(p.x, p.y)));
  if (closed) b.close();
  return b.build();
}

function ellipsePath(w: number, h: number): PathData {
  const rx = w / 2;
  const ry = h / 2;
  const cx = rx;
  const cy = ry;
  const kx = KAPPA * rx;
  const ky = KAPPA * ry;
  return new PathBuilder()
    .moveTo(cx + rx, cy)
    .cubicTo(cx + rx, cy + ky, cx + kx, cy + ry, cx, cy + ry)
    .cubicTo(cx - kx, cy + ry, cx - rx, cy + ky, cx - rx, cy)
    .cubicTo(cx - rx, cy - ky, cx - kx, cy - ry, cx, cy - ry)
    .cubicTo(cx + kx, cy - ry, cx + rx, cy - ky, cx + rx, cy)
    .close()
    .build();
}

function roundRectPath(w: number, h: number): PathData {
  const r = roundRectRadius(w, h);
  if (r < EPS) return new PathBuilder().rect(0, 0, w, h).build();
  const half = Math.PI / 2;
  return new PathBuilder()
    .moveTo(r, 0)
    .lineTo(w - r, 0)
    .arc(w - r, r, r, -half, 0)
    .lineTo(w, h - r)
    .arc(w - r, h - r, r, 0, half)
    .lineTo(r, h)
    .arc(r, h - r, r, half, Math.PI)
    .lineTo(0, r)
    .arc(r, r, r, Math.PI, Math.PI + half)
    .close()
    .build();
}

interface ShapePaths {
  /** The closed outline an area shape fills (also its stroke). Absent for line kinds. */
  readonly area: PathData | null;
  /** What to stroke: the area outline, or the open path of a point shape. */
  readonly outline: PathData;
  /** Hatch segments, or null for a solid or hollow fill. */
  readonly hatch: PathData | null;
  /** Arrowhead triangles. */
  readonly heads: PathData[];
}

const pathCache = new WeakMap<ShapeItem, ShapePaths>();

function hatchPath(props: ShapeProps): PathData | null {
  const mode = props.fill.hatch;
  if (mode === undefined || mode === 'none') return null;
  const outline = outlinePolygon(props, FLATTEN_ERROR);
  const flat = hatchSegments(outline, 'rising', HATCH_SPACING, MAX_HATCH_LINES);
  if (mode === 'cross') {
    flat.push(...hatchSegments(outline, 'falling', HATCH_SPACING, MAX_HATCH_LINES));
  }
  const b = new PathBuilder();
  for (let i = 0; i + 3 < flat.length; i += 4) {
    b.moveTo(flat[i]!, flat[i + 1]!).lineTo(flat[i + 2]!, flat[i + 3]!);
  }
  return b.build();
}

function pathsOf(item: ShapeItem): ShapePaths {
  const cached = pathCache.get(item);
  if (cached !== undefined) return cached;
  const props = item.props;
  let paths: ShapePaths;
  if (isLineKind(props.kind)) {
    const g = lineGeometry(props);
    paths = {
      area: null,
      outline: polygonPath(g.shaft, false),
      hatch: null,
      heads: g.heads.map((head) => polygonPath(headPolygon(head), true)),
    };
  } else if (props.kind === 'polyline') {
    const pts = pointsOf(props);
    paths = {
      area: polygonPath(pts, true),
      outline: polygonPath(pts, false),
      hatch: hatchPath(props),
      heads: [],
    };
  } else {
    const area =
      props.kind === 'ellipse'
        ? ellipsePath(props.w, props.h)
        : props.kind === 'roundRect'
          ? roundRectPath(props.w, props.h)
          : polygonPath(polygonVertices(props), true);
    paths = { area, outline: area, hatch: hatchPath(props), heads: [] };
  }
  pathCache.set(item, paths);
  return paths;
}

// --- Bounds ---------------------------------------------------------------------------------

function worldBox(item: ShapeItem): Box {
  const props = item.props;
  const box = emptyBox();
  const add = (v: Vec2): void => {
    const w = localToWorld(item, v);
    growBox(box, w.x, w.y);
  };
  if (props.kind === 'ellipse') {
    const rx = props.w / 2;
    const ry = props.h / 2;
    const c = localToWorld(item, { x: rx, y: ry });
    const cos = Math.cos(item.rotation);
    const sin = Math.sin(item.rotation);
    const hx = Math.hypot(rx * cos, ry * sin);
    const hy = Math.hypot(rx * sin, ry * cos);
    growBox(box, c.x - hx, c.y - hy);
    growBox(box, c.x + hx, c.y + hy);
  } else if (isPointKind(props.kind)) {
    for (const p of pointsOf(props)) add(p);
    if (isLineKind(props.kind)) {
      for (const head of lineGeometry(props).heads) for (const v of headPolygon(head)) add(v);
    }
  } else {
    for (const v of polygonVertices(props)) add(v);
  }
  return padBox(box, (props.stroke.width > 0 ? props.stroke.width / 2 : 0) + BOUNDS_SLACK);
}

// --- Hit testing ----------------------------------------------------------------------------

function distToBoundary(q: Vec2, props: ShapeProps): number {
  const { w, h } = props;
  switch (props.kind) {
    case 'ellipse':
      return distToEllipse(q.x - w / 2, q.y - h / 2, w / 2, h / 2);
    case 'roundRect':
      return Math.abs(
        signedDistRoundRect(q.x - w / 2, q.y - h / 2, w / 2, h / 2, roundRectRadius(w, h)),
      );
    default:
      return distToPolyline(q, polygonVertices(props), true);
  }
}

function insideArea(q: Vec2, props: ShapeProps): boolean {
  const { w, h } = props;
  switch (props.kind) {
    case 'ellipse': {
      const rx = w / 2;
      const ry = h / 2;
      if (rx < EPS || ry < EPS) return false;
      const dx = (q.x - rx) / rx;
      const dy = (q.y - ry) / ry;
      return dx * dx + dy * dy <= 1;
    }
    case 'roundRect':
      return (
        signedDistRoundRect(q.x - w / 2, q.y - h / 2, w / 2, h / 2, roundRectRadius(w, h)) <= 0
      );
    default:
      return pointInPolygon(q, polygonVertices(props));
  }
}

function hitTestShape(item: ShapeItem, p: Vec2, tol: number): boolean {
  const props = item.props;
  const q = worldToLocal(item, p);
  const half = strokeVisible(props) ? props.stroke.width / 2 : 0;
  const reach = half + tol;
  if (isPointKind(props.kind)) {
    const pts = pointsOf(props);
    if (distToPolyline(q, pts, false) <= reach) return true;
    if (isLineKind(props.kind)) {
      for (const head of lineGeometry(props).heads) {
        const poly = headPolygon(head);
        if (pointInPolygon(q, poly) || distToPolyline(q, poly, true) <= tol) return true;
      }
      return false;
    }
    return isFilled(props) && pointInPolygon(q, pts);
  }
  if (distToBoundary(q, props) <= reach) return true;
  return isFilled(props) && insideArea(q, props);
}

// --- Snap features --------------------------------------------------------------------------

function snapFeaturesOf(item: ShapeItem): SnapFeature[] {
  const props = item.props;
  const toWorld = (v: Vec2): Vec2 => localToWorld(item, v);
  const out: SnapFeature[] = [];
  const midpoints = (pts: readonly Vec2[], closed: boolean): void => {
    const n = pts.length;
    const last = closed ? n : n - 1;
    for (let i = 0; i < last; i += 1) {
      const a = pts[i]!;
      const b = pts[(i + 1) % n]!;
      out.push({
        t: 'point',
        kind: 'midpoint',
        p: toWorld({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }),
      });
    }
  };

  if (isPointKind(props.kind)) {
    const pts = pointsOf(props);
    const world = pts.map(toWorld);
    for (const p of world) out.push({ t: 'point', kind: 'vertex', p });
    midpoints(pts, false);
    if (world.length === 2) {
      const a = world[0]!;
      const b = world[1]!;
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      if (len >= EPS) {
        out.push({
          t: 'line',
          p: a,
          d: { x: (b.x - a.x) / len, y: (b.y - a.y) / len },
          extent: 'segment',
          len,
        });
      }
    } else {
      out.push({ t: 'poly', pts: world, closed: false });
    }
    return out;
  }

  const { w, h } = props;
  if (props.kind === 'ellipse') {
    const rx = w / 2;
    const ry = h / 2;
    out.push({ t: 'point', kind: 'center', p: toWorld({ x: rx, y: ry }) });
    for (const v of [
      { x: w, y: ry },
      { x: rx, y: h },
      { x: 0, y: ry },
      { x: rx, y: 0 },
    ]) {
      out.push({ t: 'point', kind: 'quadrant', p: toWorld(v) });
    }
    if (Math.abs(rx - ry) <= 1e-9 * Math.max(rx, ry, 1) && rx >= EPS) {
      out.push({ t: 'circle', c: toWorld({ x: rx, y: ry }), r: rx });
    } else {
      out.push({ t: 'poly', pts: outlinePolygon(props).map(toWorld), closed: true });
    }
    return out;
  }

  if (props.kind === 'roundRect') {
    out.push({ t: 'point', kind: 'center', p: toWorld({ x: w / 2, y: h / 2 }) });
    midpoints(polygonVertices(props), true);
    out.push({ t: 'poly', pts: outlinePolygon(props).map(toWorld), closed: true });
    return out;
  }

  const verts = polygonVertices(props);
  for (const v of verts) out.push({ t: 'point', kind: 'vertex', p: toWorld(v) });
  midpoints(verts, true);
  const n = verts.length;
  out.push({
    t: 'point',
    kind: 'center',
    p: toWorld({
      x: verts.reduce((s, v) => s + v.x, 0) / n,
      y: verts.reduce((s, v) => s + v.y, 0) / n,
    }),
  });
  out.push({ t: 'poly', pts: verts.map(toWorld), closed: true });
  return out;
}

// --- Selection box, resize, outline ----------------------------------------------------------

/** The box of the shape's geometry in its local space (the stroke width is not part of it). */
function localBoxOf(props: ShapeProps): Rect {
  if (!isPointKind(props.kind)) return { x: 0, y: 0, w: props.w, h: props.h };
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pointsOf(props)) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/**
 * Resizes a shape. A box shape takes the new `w` and `h` and moves its origin (its top-left
 * corner) to where the box now starts; a point shape rewrites its `points` and takes the extent
 * of the new points as `w` and `h`. The stroke and fill are untouched.
 */
function resizeShape(item: ShapeItem, { from, to }: ResizeInfo): Partial<ShapeItem> {
  const props = item.props;
  const mx = axisMap(from.x, from.w, to.x, to.w);
  const my = axisMap(from.y, from.h, to.y, to.h);
  if (isPointKind(props.kind)) {
    const points = pointsOf(props).map((p): [number, number] => [mx.map(p.x), my.map(p.y)]);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [x, y] of points) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    return { props: { ...props, points, w: maxX - minX, h: maxY - minY } };
  }
  const origin = localToWorld(item, { x: mx.map(0), y: my.map(0) });
  return {
    x: origin.x,
    y: origin.y,
    props: { ...props, w: props.w * mx.scale, h: props.h * my.scale },
  };
}

/** Greatest chord error when a curve is flattened for an outline, in world units. */
const OUTLINE_ERROR = 1;

function outlineOf(item: ShapeItem): Vec2[] {
  const props = item.props;
  if (isPointKind(props.kind)) return pointsOf(props).map((p) => localToWorld(item, p));
  const ring = outlinePolygon(props, OUTLINE_ERROR);
  const first = ring[0];
  const closed = first === undefined ? ring : [...ring, first];
  return closed.map((p) => localToWorld(item, p));
}

// --- Drawing --------------------------------------------------------------------------------

/** Width of the hatch lines, in world units. */
export function hatchLineWidth(strokeWidth: number): number {
  return Math.max(1, strokeWidth / 2);
}

function drawShape(item: ShapeItem, dc: DrawContext, rc: RenderContext): void {
  const props = item.props;
  const paths = pathsOf(item);
  dc.transform(placementMatrix(item));

  const fill = props.fill;
  if (paths.area !== null && fill.color !== null && fill.opacity > 0) {
    const color = resolveColor(fill.color, rc.theme);
    const opacity = fill.opacity * item.opacity;
    if (paths.hatch === null) {
      dc.fillPath(paths.area, { color, opacity });
    } else {
      dc.strokePath(paths.hatch, {
        color,
        width: hatchLineWidth(props.stroke.width),
        dash: 'solid',
        opacity,
        cap: 'butt',
        join: 'round',
      });
    }
  }

  if (!strokeVisible(props)) return;
  const color = resolveColor(props.stroke.color, rc.theme);
  const opacity = props.stroke.opacity * item.opacity;
  dc.strokePath(paths.outline, {
    color,
    width: props.stroke.width,
    dash: props.stroke.dash,
    opacity,
    cap: props.stroke.dash === 'solid' ? 'round' : 'butt',
    join: 'round',
  });
  for (const head of paths.heads) dc.fillPath(head, { color, opacity });
}

export const shapeDef: ItemDef<ShapeItem> = {
  type: 'shape',
  schema: ShapePropsSchema,
  bounds: (item): Rect => boxToRect(worldBox(item)),
  hitTest: (item, p, tol) => hitTestShape(item, p, tol),
  draw: drawShape,
  snapFeatures: snapFeaturesOf,
  localBox: (item) => localBoxOf(item.props),
  onResize: resizeShape,
  outline: outlineOf,
};
