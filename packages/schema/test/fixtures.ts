/**
 * Valid sample records. Every sample is typed with the inferred record type, so a schema change
 * that makes a sample ill-typed fails `pnpm typecheck` as well as the tests.
 */
import {
  deterministicId,
  defaultNodeStyle,
  defaultStrokeStyle,
  encodeStrokePoints,
  nodeExpr,
  nodeNum,
  nodeRef,
  type BoardRecord,
  type CasCellRecord,
  type FormulaItem,
  type FrameItem,
  type GroupItem,
  type ImageItem,
  type Item,
  type ItemBase,
  type MathNode,
  type MathNodeOf,
  type NodeDef,
  type NodeKind,
  type PageRecord,
  type PlaneItem,
  type Scene3DItem,
  type ShapeItem,
  type StrokeItem,
  type TextItem,
} from '../src/index';

export const boardId = deterministicId('board', 1);
export const pageId = deterministicId('page', 1);
export const itemId = (n: number) => deterministicId('item', n);
export const nodeId = (n: number) => deterministicId('node', n);

export const ref = (n: number) => nodeRef(nodeId(n));
export const num = nodeNum;
export const expr = nodeExpr;

// --- Containers --------------------------------------------------------------------------------

export const board: BoardRecord = {
  id: boardId,
  typeName: 'board',
  title: 'Algebra II',
  createdAt: 1_730_000_000_000,
  pageOrder: [pageId, deterministicId('page', 2)],
  settings: { angleMode: 'deg', defaultUnit: 'cm', decimals: 3, exprParserVersion: 1 },
};

export const page: PageRecord = {
  id: pageId,
  typeName: 'page',
  boardId,
  title: 'Page 1',
  background: {
    pattern: 'graph',
    spacing: 40,
    subdivisions: 5,
    theme: 'light',
    colorOverride: null,
    patternColorOverride: { rgba: '#C9CED6FF' },
  },
  defaultPlaneId: null,
};

export const casCell: CasCellRecord = {
  id: deterministicId('cell', 1),
  typeName: 'cell',
  pageId,
  index: 'a0',
  op: 'integrate',
  inputLatex: '\\int x^2\\,dx',
  args: { variable: 'x' },
  result: {
    latex: '\\frac{x^3}{3}',
    ast: { t: 'div', a: { t: 'pow' }, b: { t: 'num', v: 3 } },
    steps: [{ rule: 'power-rule', latex: '\\frac{x^{n+1}}{n+1}', args: { n: '2' } }],
  },
};

// --- Items -------------------------------------------------------------------------------------

function itemBase<T extends string>(n: number, type: T): Omit<ItemBase<T, never>, 'props'> {
  return {
    id: itemId(n),
    typeName: 'item',
    type,
    pageId,
    parentId: pageId,
    index: 'a0',
    x: 10,
    y: -20,
    rotation: 0.5,
    opacity: 1,
    locked: false,
  };
}

export const strokePoints = encodeStrokePoints([0, 0, 0.5, 10, 5, 0.6, 20, 12, 0.7]);

export const strokeItem: StrokeItem = {
  ...itemBase(1, 'stroke'),
  props: {
    tool: 'pen',
    style: defaultStrokeStyle(),
    pressureEnabled: true,
    points: strokePoints,
    bounds: [0, 0, 20, 12],
  },
};

export const shapeItem: ShapeItem = {
  ...itemBase(2, 'shape'),
  props: {
    kind: 'rect',
    w: 120,
    h: 80,
    stroke: defaultStrokeStyle(),
    fill: { color: { token: 'highlight.yellow' }, opacity: 0.4, hatch: 'diagonal' },
  },
};

export const textItem: TextItem = {
  ...itemBase(3, 'text'),
  props: {
    content: 'Let $f(x)=x^2$; f(2) = {{f(2)}}',
    fontSize: 24,
    fontFamily: 'hand',
    color: { token: 'ink.default' },
    align: 'left',
    width: null,
  },
};

export const formulaItem: FormulaItem = {
  ...itemBase(4, 'formula'),
  props: {
    latex: 'y=x^2',
    fontSize: 28,
    color: { rgba: '#112233FF' },
    linkedNodeId: nodeId(1),
  },
};

export const imageItem: ImageItem = {
  ...itemBase(5, 'image'),
  props: {
    blob: `sha256:${'ab'.repeat(32)}`,
    w: 300,
    h: 200,
    naturalW: 1500,
    naturalH: 1000,
    crop: [10, 10, 1000, 600],
  },
};

const axis = {
  visible: true,
  label: 'x',
  scale: 'linear',
  step: 'auto',
  tickFormat: 'decimal',
  showNumbers: true,
  showArrow: true,
} as const;

export const planeItem: PlaneItem = {
  ...itemBase(6, 'plane'),
  props: {
    bounded: true,
    w: 600,
    h: 400,
    view: { cx: 0, cy: 0, unitsPerPxX: 0.02, unitsPerPxY: 0.02 },
    axes: { x: axis, y: { ...axis, label: 'y', step: 2 }, showOrigin: true, equalAspect: true },
    grid: { mode: 'lines', major: 'auto', minor: 5, style: defaultStrokeStyle() },
    measurement: { unit: 'unit', unitsPerMathUnit: 1 },
    frame: { visible: true, background: null },
  },
};

export const scene3dItem: Scene3DItem = {
  ...itemBase(7, 'scene3d'),
  props: {
    w: 500,
    h: 400,
    camera: {
      projection: 'cabinet',
      yaw: 0.6,
      pitch: 0.4,
      distance: 12,
      target: [0, 0, 0],
    },
    renderMode: 'diagram',
    showAxes: true,
    showGridFloor: false,
    hiddenEdges: 'dashed',
  },
};

export const frameItem: FrameItem = {
  ...itemBase(8, 'frame'),
  props: { w: 1280, h: 720, title: 'Slide 1', slideOrder: 0 },
};

export const groupItem: GroupItem = { ...itemBase(9, 'group'), props: {} };

export const ITEM_SAMPLES = {
  stroke: strokeItem,
  shape: shapeItem,
  text: textItem,
  formula: formulaItem,
  image: imageItem,
  plane: planeItem,
  scene3d: scene3dItem,
  frame: frameItem,
  group: groupItem,
} satisfies { [T in Item['type']]: Extract<Item, { type: T }> };

// --- Math nodes --------------------------------------------------------------------------------

export const nodeBase = {
  id: nodeId(100),
  typeName: 'node',
  pageId,
  hostId: itemId(6),
  name: 'A',
  order: 'a0',
  style: defaultNodeStyle(),
  visible: true,
} as const;

/** Builds a complete node record around a `def`. */
export function nodeOf<K extends NodeKind>(kind: K, def: NodeDef<K>): MathNodeOf<K> {
  return { ...nodeBase, kind, def } as MathNodeOf<K>;
}

type Transform3 = NodeDef<'s.cube'>['transform'];
const tf = (): Transform3 => ({
  position: { x: num(0), y: num(0), z: num(0) },
  rotation: { x: num(0, 'deg'), y: num(0, 'deg'), z: num(45, 'deg') },
});
const vec3 = (x: number, y: number, z: number) => ({ x: num(x), y: num(y), z: num(z) });
const range = () => ({ lo: num(0), hi: num(10) });

/**
 * One valid and one invalid `def` for every kind of the section 6.5 catalog. The mapped type makes
 * the table total: a new kind without an entry does not compile. `valid` is typed with the inferred
 * def, so the sample cannot drift from its schema either.
 */
export const NODE_SAMPLES: { [K in NodeKind]: { valid: NodeDef<K>; invalid: unknown } } = {
  // Scalar
  param: {
    valid: { value: 1, min: 0, max: 10, step: 0.5, unit: 'cm', anim: { mode: 'loop', speed: 1 } },
    invalid: { value: 1, min: 5, max: 1, step: 0.5, anim: { mode: 'off', speed: 1 } },
  },
  expr: { valid: { src: '2a+1' }, invalid: { src: '   ' } },
  // Functions
  'fn.explicit': {
    valid: { dependent: 'y', src: 'x^2', domain: { lo: num(-1), hi: null } },
    invalid: { dependent: 'y', src: 'x^2', domain: { lo: num(3), hi: num(1) } },
  },
  'fn.parametric': {
    valid: { xSrc: '\\cos t', ySrc: '\\sin t', range: { lo: num(0), hi: expr('2\\pi') } },
    invalid: { xSrc: '\\cos t', ySrc: '\\sin t' },
  },
  'fn.polar': {
    valid: { src: '1+\\cos\\theta', range: { lo: num(0, 'rad'), hi: num(6.28, 'rad') } },
    invalid: { src: '', range: range() },
  },
  'fn.implicit': {
    valid: { lhs: 'x^2+y^2', rhs: '1' },
    invalid: { lhs: 'x^2+y^2' },
  },
  'fn.inequality': {
    valid: { lhs: 'y', op: '<=', rhs: 'x' },
    invalid: { lhs: 'y', op: '==', rhs: 'x' },
  },
  'fn.sequence': {
    valid: { src: '2n+1', range: { lo: num(1), hi: num(10) } },
    invalid: { src: '2n+1', range: { lo: num(10), hi: num(1) } },
  },
  'fn.derivative': { valid: { of: ref(1), order: 2 }, invalid: { of: ref(1), order: 0 } },
  'fn.integralArea': {
    valid: { of: ref(1), range: range() },
    invalid: { of: expr('f'), range: range() },
  },
  // Points
  'pt.free': { valid: { x: 1, y: 2 }, invalid: { x: Infinity, y: 2 } },
  'pt.expr': { valid: { x: expr('a'), y: num(2) }, invalid: { x: expr('a') } },
  'pt.onObject': { valid: { on: ref(1), t: 0.5 }, invalid: { on: num(1), t: 0.5 } },
  'pt.midpoint': { valid: { a: ref(1), b: ref(2) }, invalid: { a: ref(1) } },
  'pt.intersection': {
    valid: { a: ref(1), b: ref(2), rootIndex: 1 },
    invalid: { a: ref(1), b: ref(2), rootIndex: -1 },
  },
  'pt.foot': {
    valid: { point: ref(1), onto: ref(2) },
    invalid: { point: ref(1), onto: nodeId(2) },
  },
  'pt.tangency': {
    valid: { from: ref(1), curve: ref(2), rootIndex: 0 },
    invalid: { from: ref(1), curve: ref(2), rootIndex: 0.5 },
  },
  'pt.polarFrom': {
    valid: { origin: ref(1), distance: num(2, 'cm'), angle: num(30, 'deg'), baseDir: null },
    invalid: { origin: ref(1), distance: num(2), angle: num(30) },
  },
  'pt.center': { valid: { of: ref(1) }, invalid: {} },
  // Triangle centers
  'pt.centroid': {
    valid: { source: { by: 'points', a: ref(1), b: ref(2), c: ref(3) } },
    invalid: { source: { by: 'points', a: ref(1), b: ref(2) } },
  },
  'pt.incenter': {
    valid: { source: { by: 'polygon', polygon: ref(1) } },
    invalid: { source: { by: 'polygon', polygon: num(1) } },
  },
  'pt.circumcenter': {
    valid: { source: { by: 'points', a: ref(1), b: ref(2), c: ref(3) } },
    invalid: { source: { by: 'hexagon', polygon: ref(1) } },
  },
  'pt.orthocenter': {
    valid: { source: { by: 'polygon', polygon: ref(1) } },
    invalid: { polygon: ref(1) },
  },
  // Lines
  'ln.through': {
    valid: { a: ref(1), b: ref(2), extent: 'line' },
    invalid: { a: ref(1), b: ref(2), extent: 'beam' },
  },
  'ln.parallel': {
    valid: { through: ref(1), to: ref(2), extent: 'ray' },
    invalid: { through: ref(1), extent: 'ray' },
  },
  'ln.perpendicular': {
    valid: { through: ref(1), to: ref(2), extent: 'segment' },
    invalid: { through: ref(1), to: ref(2), extent: 1 },
  },
  'ln.perpBisector': {
    valid: { a: ref(1), b: ref(2), extent: 'line' },
    invalid: { a: expr('A'), b: ref(2), extent: 'line' },
  },
  'ln.angleBisector': {
    valid: { a: ref(1), vertex: ref(2), b: ref(3), extent: 'ray' },
    invalid: { a: ref(1), b: ref(3), extent: 'ray' },
  },
  'ln.tangent': {
    valid: { curve: ref(1), point: ref(2), branch: 1, extent: 'line' },
    invalid: { curve: ref(1), point: ref(2), branch: -1, extent: 'line' },
  },
  // Curves
  'cir.centerPoint': {
    valid: { center: ref(1), through: ref(2) },
    invalid: { center: ref(1) },
  },
  'cir.centerRadius': {
    valid: { center: ref(1), radius: num(3, 'cm') },
    invalid: { center: ref(1), radius: 3 },
  },
  'cir.threePoints': {
    valid: { a: ref(1), b: ref(2), c: ref(3) },
    invalid: { a: ref(1), b: ref(2) },
  },
  'arc.center': {
    valid: { center: ref(1), start: ref(2), end: ref(3) },
    invalid: { center: ref(1), start: ref(2) },
  },
  'arc.threePoints': {
    valid: { a: ref(1), b: ref(2), c: ref(3) },
    invalid: { a: ref(1), b: ref(2), c: 'node:3' },
  },
  'conic.fivePoints': {
    valid: { points: [ref(1), ref(2), ref(3), ref(4), ref(5)] },
    invalid: { points: [ref(1), ref(2), ref(3), ref(4)] },
  },
  'conic.foci': {
    valid: { f1: ref(1), f2: ref(2), through: ref(3), family: 'hyperbola' },
    invalid: { f1: ref(1), f2: ref(2), through: ref(3), family: 'parabola' },
  },
  // Polygons
  'poly.points': {
    valid: { points: [ref(1), ref(2), ref(3)] },
    invalid: { points: [ref(1), ref(2)] },
  },
  'poly.regular': {
    valid: { center: ref(1), vertex: ref(2), sides: num(6) },
    invalid: { center: ref(1), vertex: ref(2) },
  },
  // Transforms
  'xf.translate': {
    valid: { source: ref(1), vector: { by: 'components', dx: num(1), dy: expr('a') } },
    invalid: { source: ref(1), vector: { by: 'points', from: ref(2) } },
  },
  'xf.rotate': {
    valid: { source: ref(1), center: ref(2), angle: num(90, 'deg') },
    invalid: { source: ref(1), center: ref(2) },
  },
  'xf.reflect': { valid: { source: ref(1), mirror: ref(2) }, invalid: { source: ref(1) } },
  'xf.dilate': {
    valid: { source: ref(1), center: ref(2), factor: expr('k') },
    invalid: { source: ref(1), center: ref(2), factor: 'k' },
  },
  // Measures
  'm.distance': {
    valid: { a: ref(1), b: ref(2), unit: 'cm' },
    invalid: { a: ref(1), b: ref(2), unit: 'deg' },
  },
  'm.angle': {
    valid: { a: ref(1), vertex: ref(2), b: ref(3), signed: false, unit: 'deg' },
    invalid: { a: ref(1), vertex: ref(2), b: ref(3), signed: false, unit: 'cm' },
  },
  'm.length': { valid: { of: ref(1) }, invalid: { of: ref(1), unit: 'cm²' } },
  'm.perimeter': { valid: { of: ref(1), unit: 'm' }, invalid: { of: ref(1), unit: 'furlong' } },
  'm.area': { valid: { of: ref(1), unit: 'cm²' }, invalid: { of: ref(1), unit: 'cm' } },
  'm.slope': { valid: { of: ref(1) }, invalid: { of: ref(1), extra: true } },
  'm.radius': { valid: { of: ref(1), unit: 'mm' }, invalid: { unit: 'mm' } },
  // Annotations
  'ann.angleMark': {
    valid: { a: ref(1), vertex: ref(2), b: ref(3), size: 20, arcs: 2 },
    invalid: { a: ref(1), vertex: ref(2), b: ref(3), size: 20, arcs: 4 },
  },
  'ann.rightAngle': {
    valid: { a: ref(1), vertex: ref(2), b: ref(3), size: 12 },
    invalid: { a: ref(1), vertex: ref(2), b: ref(3), size: 0 },
  },
  'ann.dimension': {
    valid: { a: ref(1), b: ref(2), offset: -14, unit: 'mm' },
    invalid: { a: ref(1), b: ref(2), offset: 'far' },
  },
  'ann.equalTick': {
    valid: { target: ref(1), ticks: 2 },
    invalid: { target: ref(1), ticks: 0 },
  },
  'ann.parallelMark': {
    valid: { target: ref(1), arrows: 1 },
    invalid: { target: ref(1), arrows: 4 },
  },
  // 3D points
  'p3.free': { valid: { x: 1, y: 2, z: 3 }, invalid: { x: 1, y: 2 } },
  'p3.vertex': { valid: { solid: ref(1), index: 0 }, invalid: { solid: ref(1), index: -1 } },
  'p3.onEdge': {
    valid: { solid: ref(1), edge: 3, ratio: num(0.5) },
    invalid: { solid: ref(1), edge: 1.5, ratio: num(0.5) },
  },
  'p3.onFace': {
    valid: { solid: ref(1), face: 1, u: num(0.25), v: expr('t') },
    invalid: { solid: ref(1), face: 1, u: num(0.25) },
  },
  'p3.midpoint': { valid: { a: ref(1), b: ref(2) }, invalid: { a: ref(1), b: null } },
  // 3D lines and planes
  'l3.through': {
    valid: { a: ref(1), b: ref(2), extent: 'segment' },
    invalid: { a: ref(1), b: ref(2), extent: 'plane' },
  },
  'pl.threePoints': {
    valid: { a: ref(1), b: ref(2), c: ref(3) },
    invalid: { a: ref(1), b: ref(2), c: [] },
  },
  'pl.pointNormal': {
    valid: { point: ref(1), normal: vec3(0, 0, 1) },
    invalid: { point: ref(1), normal: { x: num(0), y: num(0) } },
  },
  'pl.equation': {
    valid: { a: num(1), b: num(2), c: num(3), d: expr('k') },
    invalid: { a: num(1), b: num(2), c: num(3) },
  },
  'pl.parallelTo': {
    valid: { to: { by: 'plane', plane: ref(1) }, through: ref(2) },
    invalid: { to: { by: 'face', solid: ref(1) }, through: ref(2) },
  },
  // Solids
  's.cube': {
    valid: { edge: num(2, 'cm'), transform: tf() },
    invalid: { edge: num(2, 'cm') },
  },
  's.box': {
    valid: { width: num(1), depth: num(2), height: expr('h'), transform: tf() },
    invalid: { width: num(1), depth: num(2), transform: tf() },
  },
  's.prism': {
    valid: { sides: num(5), baseEdge: num(2), height: num(4), transform: tf() },
    invalid: { sides: 5, baseEdge: num(2), height: num(4), transform: tf() },
  },
  's.pyramid': {
    valid: { sides: num(4), baseEdge: num(2), height: num(3), transform: tf() },
    invalid: {
      sides: num(4),
      baseEdge: num(2),
      height: num(3),
      transform: { position: vec3(0, 0, 0) },
    },
  },
  's.tetrahedron': {
    valid: { edge: num(1), transform: tf() },
    invalid: { edge: { t: 'num' }, transform: tf() },
  },
  's.octahedron': { valid: { edge: num(1), transform: tf() }, invalid: { transform: tf() } },
  's.dodecahedron': { valid: { edge: num(1), transform: tf() }, invalid: { edge: num(1) } },
  's.icosahedron': {
    valid: { edge: num(1), transform: tf() },
    invalid: { edge: null, transform: tf() },
  },
  's.sphere': {
    valid: { radius: num(1), transform: tf() },
    invalid: { radius: num(1), transform: 1 },
  },
  's.cylinder': {
    valid: { radius: num(1), height: num(2), transform: tf() },
    invalid: { radius: num(1), transform: tf() },
  },
  's.cone': {
    valid: { radius: num(1), height: num(2), transform: tf() },
    invalid: { height: num(2), transform: tf() },
  },
  's.frustum': {
    valid: { bottomRadius: num(2), topRadius: num(1), height: num(3), transform: tf() },
    invalid: { bottomRadius: num(2), height: num(3), transform: tf() },
  },
  // Sections
  'sec.solidPlane': { valid: { solid: ref(1), plane: ref(2) }, invalid: { solid: ref(1) } },
  'sec.flatten': {
    valid: { section: ref(1), placement: { x: 1, y: 2, rotation: 0.5 } },
    invalid: { section: ref(1), placement: { x: 1, y: 2 } },
  },
  // 3D measures
  'm3.volume': { valid: { solid: ref(1), unit: 'cm³' }, invalid: { solid: ref(1), unit: 'cm²' } },
  'm3.surfaceArea': {
    valid: { solid: ref(1), unit: 'm²' },
    invalid: { solid: ref(1), unit: 'm³' },
  },
  'm3.dihedral': {
    valid: {
      a: { by: 'plane', plane: ref(1) },
      b: { by: 'face', solid: ref(2), face: 2 },
      unit: 'deg',
    },
    invalid: { a: { by: 'plane', plane: ref(1) }, b: { by: 'face', solid: ref(2), face: -2 } },
  },
  'm3.sectionArea': {
    valid: { section: ref(1), unit: 'mm²' },
    invalid: { section: ref(1), unit: 'mm' },
  },
  'm3.distance': { valid: { a: ref(1), b: ref(2) }, invalid: { a: ref(1) } },
};

export function nodeSample<K extends NodeKind>(kind: K): MathNodeOf<K> {
  return nodeOf(kind, NODE_SAMPLES[kind].valid);
}

export const allNodeSamples = (kinds: readonly NodeKind[]): MathNode[] =>
  kinds.map((kind) => nodeSample(kind) as MathNode);
