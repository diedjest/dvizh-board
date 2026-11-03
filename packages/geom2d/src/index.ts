/**
 * @dvizh/geom2d: Primitives, intersections, tangents, projections, the SnapFeature data type.
 *
 * So far: `Vec2`, `Rect` and `SnapFeature` (data only). The primitives arrive in their own milestone.
 */
export type { Rect, Vec2 } from './vec2';
export { SNAP_POINT_KINDS } from './snap-feature';
export type {
  SnapArcFeature,
  SnapCircleFeature,
  SnapFeature,
  SnapLineFeature,
  SnapPointFeature,
  SnapPointKind,
  SnapPolyFeature,
} from './snap-feature';
