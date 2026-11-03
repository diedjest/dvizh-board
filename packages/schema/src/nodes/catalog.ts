/**
 * The node kind catalog of ARCHITECTURE.md section 6.5, one exact `def` schema per kind.
 *
 * `NODE_DEFS` is the single source of truth: `NodeKind`, the per-kind node types and the union
 * `MathNode` are all derived from it, so adding a kind here is the only edit a built-in kind needs.
 */
import { z } from 'zod';
import { defineNode, type MathNodeBase, type NodeKindSchema } from '../node';
import * as fn from './functions';
import * as g2 from './geometry2d';
import * as g3 from './geometry3d';

export const NODE_DEFS = {
  // Scalar
  param: fn.ParamDef,
  expr: fn.ExprDef,
  // Functions
  'fn.explicit': fn.FnExplicitDef,
  'fn.parametric': fn.FnParametricDef,
  'fn.polar': fn.FnPolarDef,
  'fn.implicit': fn.FnImplicitDef,
  'fn.inequality': fn.FnInequalityDef,
  'fn.sequence': fn.FnSequenceDef,
  'fn.derivative': fn.FnDerivativeDef,
  'fn.integralArea': fn.FnIntegralAreaDef,
  // Points
  'pt.free': g2.PtFreeDef,
  'pt.expr': g2.PtExprDef,
  'pt.onObject': g2.PtOnObjectDef,
  'pt.midpoint': g2.PtMidpointDef,
  'pt.intersection': g2.PtIntersectionDef,
  'pt.foot': g2.PtFootDef,
  'pt.tangency': g2.PtTangencyDef,
  'pt.polarFrom': g2.PtPolarFromDef,
  'pt.center': g2.PtCenterDef,
  // Triangle centers
  'pt.centroid': g2.PtCentroidDef,
  'pt.incenter': g2.PtIncenterDef,
  'pt.circumcenter': g2.PtCircumcenterDef,
  'pt.orthocenter': g2.PtOrthocenterDef,
  // Lines
  'ln.through': g2.LnThroughDef,
  'ln.parallel': g2.LnParallelDef,
  'ln.perpendicular': g2.LnPerpendicularDef,
  'ln.perpBisector': g2.LnPerpBisectorDef,
  'ln.angleBisector': g2.LnAngleBisectorDef,
  'ln.tangent': g2.LnTangentDef,
  // Curves
  'cir.centerPoint': g2.CirCenterPointDef,
  'cir.centerRadius': g2.CirCenterRadiusDef,
  'cir.threePoints': g2.CirThreePointsDef,
  'arc.center': g2.ArcCenterDef,
  'arc.threePoints': g2.ArcThreePointsDef,
  'conic.fivePoints': g2.ConicFivePointsDef,
  'conic.foci': g2.ConicFociDef,
  // Polygons
  'poly.points': g2.PolyPointsDef,
  'poly.regular': g2.PolyRegularDef,
  // Transforms
  'xf.translate': g2.XfTranslateDef,
  'xf.rotate': g2.XfRotateDef,
  'xf.reflect': g2.XfReflectDef,
  'xf.dilate': g2.XfDilateDef,
  // Measures
  'm.distance': g2.MDistanceDef,
  'm.angle': g2.MAngleDef,
  'm.length': g2.MLengthDef,
  'm.perimeter': g2.MPerimeterDef,
  'm.area': g2.MAreaDef,
  'm.slope': g2.MSlopeDef,
  'm.radius': g2.MRadiusDef,
  // Annotations
  'ann.angleMark': g2.AnnAngleMarkDef,
  'ann.rightAngle': g2.AnnRightAngleDef,
  'ann.dimension': g2.AnnDimensionDef,
  'ann.equalTick': g2.AnnEqualTickDef,
  'ann.parallelMark': g2.AnnParallelMarkDef,
  // 3D points
  'p3.free': g3.P3FreeDef,
  'p3.vertex': g3.P3VertexDef,
  'p3.onEdge': g3.P3OnEdgeDef,
  'p3.onFace': g3.P3OnFaceDef,
  'p3.midpoint': g3.P3MidpointDef,
  // 3D lines and planes
  'l3.through': g3.L3ThroughDef,
  'pl.threePoints': g3.PlThreePointsDef,
  'pl.pointNormal': g3.PlPointNormalDef,
  'pl.equation': g3.PlEquationDef,
  'pl.parallelTo': g3.PlParallelToDef,
  // Solids
  's.cube': g3.SCubeDef,
  's.box': g3.SBoxDef,
  's.prism': g3.SPrismDef,
  's.pyramid': g3.SPyramidDef,
  's.tetrahedron': g3.STetrahedronDef,
  's.octahedron': g3.SOctahedronDef,
  's.dodecahedron': g3.SDodecahedronDef,
  's.icosahedron': g3.SIcosahedronDef,
  's.sphere': g3.SSphereDef,
  's.cylinder': g3.SCylinderDef,
  's.cone': g3.SConeDef,
  's.frustum': g3.SFrustumDef,
  // Sections
  'sec.solidPlane': g3.SecSolidPlaneDef,
  'sec.flatten': g3.SecFlattenDef,
  // 3D measures
  'm3.volume': g3.M3VolumeDef,
  'm3.surfaceArea': g3.M3SurfaceAreaDef,
  'm3.dihedral': g3.M3DihedralDef,
  'm3.sectionArea': g3.M3SectionAreaDef,
  'm3.distance': g3.M3DistanceDef,
} as const;

export type NodeDefs = typeof NODE_DEFS;
export type NodeKind = keyof NodeDefs;
/** The inferred `def` type of a built-in kind. */
export type NodeDef<K extends NodeKind> = z.output<NodeDefs[K]>;
/** A built-in node of kind `K`. */
export type MathNodeOf<K extends NodeKind> = MathNodeBase<K, NodeDef<K>>;
/** Any built-in node. Narrow with `node.kind`. */
export type MathNode = { [K in NodeKind]: MathNodeOf<K> }[NodeKind];

export const NODE_KINDS = Object.keys(NODE_DEFS) as NodeKind[];

type NodeKindSchemas = { [K in NodeKind]: NodeKindSchema<K, NodeDefs[K]> };

/**
 * Per-kind record schemas. The cast is the only unchecked step: `defineNode(kind, NODE_DEFS[kind])`
 * is applied to every key, so each entry has exactly the type `NodeKindSchemas` gives it.
 */
export const NODE_KIND_SCHEMAS = Object.fromEntries(
  NODE_KINDS.map((kind) => [kind, defineNode(kind, NODE_DEFS[kind])]),
) as NodeKindSchemas;

type NodeSchemaMember = NodeKindSchemas[NodeKind]['schema'];

/** All built-in node kinds as one discriminated union on `kind`. */
export const NodeSchema = z.discriminatedUnion(
  'kind',
  NODE_KINDS.map((kind) => NODE_KIND_SCHEMAS[kind].schema) as [
    NodeSchemaMember,
    ...NodeSchemaMember[],
  ],
);

export function isNodeKind(value: unknown): value is NodeKind {
  return typeof value === 'string' && Object.hasOwn(NODE_DEFS, value);
}
