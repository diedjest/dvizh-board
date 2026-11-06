/**
 * The item definition registry (ARCHITECTURE.md section 10.6).
 *
 * An `ItemDef` is everything the renderer, the hit tester and the snap engine need to know about
 * one item type: its world bounds, whether a point hits it, how to draw it through `DrawContext`,
 * and the features it offers to snapping. Adding an item type means registering a definition; no
 * other code names the type.
 *
 * Points and tolerances given to a definition are in WORLD units. Items have no scale field, so an
 * item's local-to-world map is rigid and a distance is the same in both spaces.
 */
import type { DrawContext, ImageRef } from '@dvizh/draw';
import type { Rect, SnapFeature, Vec2 } from '@dvizh/geom2d';
import type { SmoothingLevel } from '@dvizh/ink';
import type { AnyItem, Theme } from '@dvizh/schema';
import type { ZodType } from 'zod';

/** What a definition may look up about the rest of the document (a group reads its children). */
export interface ItemCtx {
  /** The item with this id, or undefined. */
  item(id: string): AnyItem | undefined;
  /** The direct children of a group or frame, bottom first. */
  children(parentId: string): readonly AnyItem[];
}

/**
 * Where image pixels come from. `get` returns the same `ImageRef` for the same blob every time;
 * its `_native` is set once the pixels are decoded, and until then a drawer shows a placeholder.
 */
export interface ImageProvider {
  get(blob: string, width: number, height: number): ImageRef;
}

/** What drawing depends on besides the item: the theme its color tokens resolve against. */
export interface RenderContext {
  readonly theme: Theme;
  /** Outline smoothing for ink. A display preference; stored points are never smoothed. */
  readonly smoothing: SmoothingLevel;
  /** Image pixels by blob hash. Absent: images are drawn as placeholders (export, tests). */
  readonly images?: ImageProvider;
}

/**
 * How an item is resized. `from` is the item's `localBox` and `to` is where the content that
 * spans it must span afterwards, both in the item's local space as it is BEFORE the change (its
 * origin and rotation do not move; the returned patch moves the origin itself if it has to). The
 * content is scaled along each local axis on its own; there is no flip, so `to.w` and `to.h` are
 * never negative. An axis on which `from` has no extent cannot grow: it is only translated.
 */
export interface ResizeInfo {
  readonly from: Rect;
  readonly to: Rect;
}

export interface ItemDef<I extends AnyItem = AnyItem> {
  readonly type: I['type'];
  readonly schema: ZodType<I['props']>;
  /** The world-space box that contains everything the item draws. */
  bounds(item: I, ctx: ItemCtx): Rect;
  /** True when the world point `p` hits the item, allowing `tol` world units of slack. */
  hitTest(item: I, p: Vec2, tol: number, ctx: ItemCtx): boolean;
  /** Draws the item in world coordinates (`dc` carries the camera transform). */
  draw(item: I, dc: DrawContext, rc: RenderContext): void;
  /** Geometry offered to the snap engine, in world coordinates. */
  snapFeatures?(item: I): SnapFeature[];
  /**
   * The box of the item's geometry in its local space: what a selection box surrounds. It leaves
   * out the stroke width. An item without it can be moved and rotated but not resized.
   */
  localBox?(item: I, ctx: ItemCtx): Rect;
  /**
   * The patch that resizes the item (section 10.6): the fields that change, `props` whole. Items
   * have no scale field, so a stroke rewrites its `points` and `bounds` and a shape its `w`, `h`,
   * `points` and origin; widths stay as styled. Absent: the item cannot be resized.
   */
  onResize?(item: I, change: ResizeInfo): Partial<I>;
  /**
   * A world-space polyline that follows the item's geometry (a closed outline repeats its first
   * point). At most a few hundred points. Lasso and crossing-marquee selection test it; without it
   * they fall back to the corners of the local box.
   */
  outline?(item: I, ctx: ItemCtx): Vec2[];
}

export class DuplicateItemDefError extends Error {
  constructor(readonly itemType: string) {
    super(`An item definition for "${itemType}" is already registered`);
    this.name = 'DuplicateItemDefError';
  }
}

export class ItemDefRegistry {
  readonly #defs = new Map<string, ItemDef>();

  /** Registers a definition. Throws `DuplicateItemDefError` when the type already has one. */
  register<I extends AnyItem>(def: ItemDef<I>): this {
    if (this.#defs.has(def.type)) throw new DuplicateItemDefError(def.type);
    // The registry holds definitions of every item type; a definition only ever sees items of its
    // own type, because lookups go by `item.type`.
    this.#defs.set(def.type, def as unknown as ItemDef);
    return this;
  }

  has(type: string): boolean {
    return this.#defs.has(type);
  }

  get(type: string): ItemDef | undefined {
    return this.#defs.get(type);
  }

  get types(): readonly string[] {
    return [...this.#defs.keys()];
  }

  /** Bounds of `item`, or undefined when its type has no definition. */
  bounds(item: AnyItem, ctx: ItemCtx): Rect | undefined {
    return this.#defs.get(item.type)?.bounds(item, ctx);
  }

  /** False for an item whose type has no definition. */
  hitTest(item: AnyItem, p: Vec2, tol: number, ctx: ItemCtx): boolean {
    return this.#defs.get(item.type)?.hitTest(item, p, tol, ctx) ?? false;
  }

  /** Draws `item`; does nothing for a type without a definition. */
  draw(item: AnyItem, dc: DrawContext, rc: RenderContext): void {
    this.#defs.get(item.type)?.draw(item, dc, rc);
  }

  snapFeatures(item: AnyItem): SnapFeature[] {
    return this.#defs.get(item.type)?.snapFeatures?.(item) ?? [];
  }

  /** The local geometry box of `item`, or undefined when its definition has none. */
  localBox(item: AnyItem, ctx: ItemCtx): Rect | undefined {
    return this.#defs.get(item.type)?.localBox?.(item, ctx);
  }

  /** True when the item's definition can resize it (it has a local box and `onResize`). */
  canResize(item: AnyItem): boolean {
    const def = this.#defs.get(item.type);
    return def?.localBox !== undefined && def.onResize !== undefined;
  }

  /** The resize patch for `item`, or undefined when it cannot be resized. */
  resize(item: AnyItem, change: ResizeInfo): Partial<AnyItem> | undefined {
    return this.#defs.get(item.type)?.onResize?.(item, change);
  }

  /** The item's world outline, or undefined when its definition has none. */
  outline(item: AnyItem, ctx: ItemCtx): Vec2[] | undefined {
    return this.#defs.get(item.type)?.outline?.(item, ctx);
  }
}
