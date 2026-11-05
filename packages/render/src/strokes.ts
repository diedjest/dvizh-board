/**
 * Strokes on L1 without an `ItemDef` registry (ARCHITECTURE.md sections 10.6 and 13.1).
 *
 * This is the minimal drawing M06a needs: the strokes of the shown page, in z-order, each one
 * filled as one path through `DrawContext`. The registry, the scene index and tiles arrive later
 * (M07a, M10b) behind the same `StaticContentSource` seam, and this source goes away then.
 *
 * Each stroke's outline is computed once per record (records are immutable, so the record object
 * is the cache key) and again only if the smoothing preference changes.
 */
import type { DrawContext, PathData } from '@dvizh/draw';
import type { Rect } from '@dvizh/geom2d';
import { strokePath, type SmoothingLevel } from '@dvizh/ink';
import { decodeStrokePoints, type AnyItem, type StrokeItem, type Theme } from '@dvizh/schema';
import type { DocStore } from '@dvizh/store';
import type { StaticContentSource, StaticDrawable } from './static-layer';
import { resolveColor } from './theme';

export interface StrokeContentOptions {
  /** Where the strokes are read from. */
  readonly store: Pick<DocStore, 'query'>;
  /** The page being shown, or null when there is none. */
  readonly pageId: () => string | null;
  /** The theme strokes resolve their color tokens against. */
  readonly theme: () => Theme;
  /** Outline smoothing. The stored points are never smoothed. */
  readonly smoothing: () => SmoothingLevel;
}

interface Entry {
  readonly drawable: StaticDrawable;
}

/** Sort order of items among siblings: the fractional index, then the id for a stable tie. */
function byZOrder(a: AnyItem, b: AnyItem): number {
  if (a.index !== b.index) return a.index < b.index ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** The local-to-world matrix of an item: rotate about its origin, then translate. */
function itemMatrix(item: StrokeItem): readonly [number, number, number, number, number, number] {
  const cos = Math.cos(item.rotation);
  const sin = Math.sin(item.rotation);
  return [cos, sin, -sin, cos, item.x, item.y];
}

/** World bounds of a stroke item: its local box, grown by the line width, rotated into place. */
export function strokeWorldBounds(item: StrokeItem): Rect {
  const [x0, y0, x1, y1] = item.props.bounds;
  const pad = item.props.style.width + 1;
  const corners: [number, number][] = [
    [x0 - pad, y0 - pad],
    [x1 + pad, y0 - pad],
    [x1 + pad, y1 + pad],
    [x0 - pad, y1 + pad],
  ];
  const [a, b, c, d, e, f] = itemMatrix(item);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of corners) {
    const wx = a * x + c * y + e;
    const wy = b * x + d * y + f;
    if (wx < minX) minX = wx;
    if (wx > maxX) maxX = wx;
    if (wy < minY) minY = wy;
    if (wy > maxY) maxY = wy;
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

export class StrokeContent implements StaticContentSource {
  readonly #options: StrokeContentOptions;
  readonly #entries = new WeakMap<StrokeItem, Entry>();
  #source: readonly AnyItem[] | null = null;
  #sorted: StrokeItem[] = [];

  constructor(options: StrokeContentOptions) {
    this.#options = options;
  }

  /** The strokes of the shown page, bottom first. Cached until the store's page list changes. */
  strokes(): readonly StrokeItem[] {
    const pageId = this.#options.pageId();
    if (pageId === null) return [];
    const items = this.#options.store.query.itemsByPage(pageId);
    if (items !== this.#source) {
      this.#source = items;
      this.#sorted = items
        .filter((item): item is StrokeItem => item.type === 'stroke')
        .sort(byZOrder);
    }
    return this.#sorted;
  }

  query(worldRect: Rect): Iterable<StaticDrawable> {
    const out: StaticDrawable[] = [];
    for (const stroke of this.strokes()) {
      const drawable = this.#drawable(stroke);
      const b = drawable.bounds;
      if (
        b.x <= worldRect.x + worldRect.w &&
        worldRect.x <= b.x + b.w &&
        b.y <= worldRect.y + worldRect.h &&
        worldRect.y <= b.y + b.h
      ) {
        out.push(drawable);
      }
    }
    return out;
  }

  #drawable(stroke: StrokeItem): StaticDrawable {
    const cached = this.#entries.get(stroke);
    if (cached !== undefined) return cached.drawable;
    let path: PathData | null = null;
    let pathSmoothing: SmoothingLevel | null = null;
    const options = this.#options;
    const drawable: StaticDrawable = {
      bounds: strokeWorldBounds(stroke),
      draw: (dc: DrawContext) => {
        const smoothing = options.smoothing();
        if (path === null || pathSmoothing !== smoothing) {
          path = strokePath(decodeStrokePoints(stroke.props.points), {
            size: stroke.props.style.width,
            pressureEnabled: stroke.props.pressureEnabled,
            smoothing,
            dash: stroke.props.style.dash,
          });
          pathSmoothing = smoothing;
        }
        dc.transform(itemMatrix(stroke));
        // A highlighter multiplies with what is under it (the ink on this layer). It is one filled
        // outline, so crossing itself does not darken it; only other items do.
        if (stroke.props.tool === 'highlighter') dc.setBlend('multiply');
        dc.fillPath(path, {
          color: resolveColor(stroke.props.style.color, options.theme()),
          opacity: stroke.props.style.opacity * stroke.opacity,
        });
      },
    };
    this.#entries.set(stroke, { drawable });
    return drawable;
  }
}
