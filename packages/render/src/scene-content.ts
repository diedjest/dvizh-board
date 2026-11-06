/**
 * What L1 shows: the items of the shown page that intersect the view, drawn through the
 * `ItemDef` registry in z-order (ARCHITECTURE.md sections 10.1, 10.3 and 10.6).
 *
 * It implements `StaticContentSource`, the seam behind which M10 puts the tile cache, so the
 * layer does not know where drawables come from. A drawable is made once per record (records are
 * immutable, so the record object is the cache key).
 */
import type { DrawContext } from '@dvizh/draw';
import type { Rect } from '@dvizh/geom2d';
import type { SmoothingLevel } from '@dvizh/ink';
import type { AnyItem, PageId, Theme } from '@dvizh/schema';
import type { ImageProvider, ItemDefRegistry } from './item-def';
import type { SceneIndex } from './scene-index';
import type { StaticContentSource, StaticDrawable } from './static-layer';

export interface SceneContentOptions {
  readonly scene: SceneIndex;
  readonly registry: ItemDefRegistry;
  /** The page being shown, or null when there is none. */
  readonly pageId: () => PageId | null;
  /** The theme color tokens resolve against. */
  readonly theme: () => Theme;
  /** Outline smoothing for ink. The stored points are never smoothed. */
  readonly smoothing: () => SmoothingLevel;
  /** Image pixels, when the host can supply them. */
  readonly images?: ImageProvider;
}

export class SceneContent implements StaticContentSource {
  readonly #options: SceneContentOptions;
  readonly #drawables = new WeakMap<AnyItem, StaticDrawable>();

  constructor(options: SceneContentOptions) {
    this.#options = options;
  }

  query(worldRect: Rect): Iterable<StaticDrawable> {
    const pageId = this.#options.pageId();
    if (pageId === null) return [];
    const out: StaticDrawable[] = [];
    for (const item of this.#options.scene.query(pageId, worldRect)) {
      out.push(this.#drawable(item));
    }
    return out;
  }

  #drawable(item: AnyItem): StaticDrawable {
    const cached = this.#drawables.get(item);
    if (cached !== undefined) return cached;
    const { scene, registry, theme, smoothing, images } = this.#options;
    const bounds = registry.bounds(item, scene.ctx) ?? { x: 0, y: 0, w: 0, h: 0 };
    const drawable: StaticDrawable = {
      bounds,
      draw: (dc: DrawContext) => {
        registry.draw(item, dc, {
          theme: theme(),
          smoothing: smoothing(),
          ...(images === undefined ? {} : { images }),
        });
      },
    };
    this.#drawables.set(item, drawable);
    return drawable;
  }
}
