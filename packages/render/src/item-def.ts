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
import type { DrawContext } from '@dvizh/draw';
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

/** What drawing depends on besides the item: the theme its color tokens resolve against. */
export interface RenderContext {
  readonly theme: Theme;
  /** Outline smoothing for ink. A display preference; stored points are never smoothed. */
  readonly smoothing: SmoothingLevel;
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
}
