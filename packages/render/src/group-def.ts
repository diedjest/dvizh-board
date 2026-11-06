/**
 * The `ItemDef` of a group (ARCHITECTURE.md sections 6.4 and 10.6).
 *
 * A group is a container record: its children point at it with `parentId`, and it keeps their
 * z-order together. It carries no transform of its own. Its `x`, `y` and `rotation` are always
 * zero and its children keep WORLD coordinates, so ungrouping changes no child's geometry and a
 * group moves, turns and resizes by changing its descendants.
 *
 * It draws nothing and is never hit itself: the children are indexed, drawn and hit one by one,
 * and a hit on a child is resolved to the outermost group by `SceneIndex.groupRoot`. What the
 * group does own is its bounds, the union of its descendants' bounds. An empty group (or one whose
 * descendants have no bounds) has none, reported as non-finite, so the scene index leaves it out
 * instead of polluting the page's content bounds.
 */
import type { Rect } from '@dvizh/geom2d';
import { GroupPropsSchema, type AnyItem, type GroupItem } from '@dvizh/schema';
import type { ItemCtx, ItemDef, ItemDefRegistry } from './item-def';

/** Groups nest at most this deep when bounds are computed; deeper (or cyclic) data is cut off. */
const MAX_DEPTH = 64;

const NO_BOUNDS: Rect = Object.freeze({ x: NaN, y: NaN, w: NaN, h: NaN });

/** The union of the bounds of every non-group descendant of group `id`, or `NO_BOUNDS`. */
function descendantBounds(
  id: string,
  registry: ItemDefRegistry,
  ctx: ItemCtx,
  seen: Set<string>,
  depth: number,
): Rect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  if (depth > MAX_DEPTH || seen.has(id)) return NO_BOUNDS;
  seen.add(id);
  for (const child of ctx.children(id)) {
    const r: Rect | undefined =
      child.type === 'group'
        ? descendantBounds(child.id, registry, ctx, seen, depth + 1)
        : registry.bounds(child, ctx);
    if (r === undefined || !Number.isFinite(r.x + r.y + r.w + r.h)) continue;
    if (r.x < minX) minX = r.x;
    if (r.y < minY) minY = r.y;
    if (r.x + r.w > maxX) maxX = r.x + r.w;
    if (r.y + r.h > maxY) maxY = r.y + r.h;
  }
  return minX <= maxX && minY <= maxY
    ? { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
    : NO_BOUNDS;
}

/** The group definition. It reads its children's bounds through `registry`. */
export function createGroupDef(registry: ItemDefRegistry): ItemDef<GroupItem> {
  return {
    type: 'group',
    schema: GroupPropsSchema,
    bounds: (item: AnyItem, ctx) => descendantBounds(item.id, registry, ctx, new Set(), 0),
    hitTest: () => false,
    draw: () => undefined,
  };
}
