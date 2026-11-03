import { describe, expect, it } from 'vitest';
import {
  NODE_DEFS,
  NODE_KINDS,
  NODE_KIND_SCHEMAS,
  NodeInputSchema,
  NodeNameSchema,
  NodeSchema,
  NodeStyleSchema,
  defaultNodeStyle,
  defineNode,
  isNodeKind,
  nodeDefs,
  type NodeKind,
} from '../src/index';
import {
  NODE_SAMPLES,
  itemId,
  nodeBase,
  nodeId,
  nodeOf,
  nodeSample,
  pageId,
  ref,
} from './fixtures';

const kinds = Object.keys(NODE_SAMPLES) as NodeKind[];

describe('node kind catalog (section 6.5)', () => {
  it('has samples for exactly the kinds of NODE_DEFS', () => {
    expect([...kinds].sort()).toEqual([...NODE_KINDS].sort());
  });

  it('has the 83 kinds of the catalog, grouped as the table says', () => {
    const groups: Record<string, number> = {};
    for (const kind of NODE_KINDS) {
      const prefix = kind.includes('.') ? kind.slice(0, kind.indexOf('.')) : 'scalar';
      groups[prefix] = (groups[prefix] ?? 0) + 1;
    }
    expect(NODE_KINDS).toHaveLength(83);
    expect(new Set(NODE_KINDS).size).toBe(83);
    expect(groups).toEqual({
      scalar: 2,
      fn: 8,
      pt: 13, // points 9 + triangle centers 4
      ln: 6,
      cir: 3,
      arc: 2,
      conic: 2,
      poly: 2,
      xf: 4,
      m: 7,
      ann: 5,
      p3: 5,
      l3: 1,
      pl: 4,
      s: 12,
      sec: 2,
      m3: 5,
    });
  });

  it('exposes every def schema under nodeDefs', () => {
    expect(Object.keys(nodeDefs).length).toBeGreaterThanOrEqual(83);
    expect(nodeDefs.ParamDef).toBe(NODE_DEFS.param);
    expect(nodeDefs.SFrustumDef).toBe(NODE_DEFS['s.frustum']);
  });

  it('isNodeKind is exact and ignores prototype keys', () => {
    expect(isNodeKind('param')).toBe(true);
    expect(isNodeKind('s.frustum')).toBe(true);
    expect(isNodeKind('s.torus')).toBe(false);
    expect(isNodeKind('toString')).toBe(false);
    expect(isNodeKind('__proto__')).toBe(false);
    expect(isNodeKind(undefined)).toBe(false);
  });

  describe.each(kinds)('%s', (kind) => {
    const { valid, invalid } = NODE_SAMPLES[kind];
    const def = NODE_DEFS[kind];
    const schema = NODE_KIND_SCHEMAS[kind].schema;

    it('parses a valid def and a complete node record', () => {
      const result = def.safeParse(valid);
      expect(result.success, JSON.stringify(result.error?.issues)).toBe(true);
      const node = nodeSample(kind);
      expect(schema.safeParse(node).success).toBe(true);
      expect(NodeSchema.safeParse(node).success).toBe(true);
    });

    it('rejects an invalid def, at the def schema and inside a node', () => {
      expect(def.safeParse(invalid).success).toBe(false);
      expect(schema.safeParse({ ...nodeBase, kind, def: invalid }).success).toBe(false);
      expect(NodeSchema.safeParse({ ...nodeBase, kind, def: invalid }).success).toBe(false);
    });

    it('rejects an unknown field, a missing def and non-object defs', () => {
      expect(def.safeParse({ ...valid, bogus: 1 }).success).toBe(false);
      for (const bad of [undefined, null, 0, 'x', [], {}]) {
        expect(def.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
      }
    });

    it('does not accept the def of another kind', () => {
      const other = NODE_SAMPLES[kind === 'expr' ? 'param' : 'expr'].valid;
      expect(def.safeParse(other).success).toBe(false);
    });

    it('rejects the record when the kind or the base fields are wrong', () => {
      const good = nodeSample(kind);
      expect(NodeSchema.safeParse({ ...good, kind: 'nope' }).success).toBe(false);
      expect(schema.safeParse({ ...good, kind: kind === 'expr' ? 'param' : 'expr' }).success).toBe(
        false,
      );
      expect(schema.safeParse({ ...good, typeName: 'item' }).success).toBe(false);
      expect(schema.safeParse({ ...good, id: itemId(1) }).success).toBe(false);
      expect(schema.safeParse({ ...good, extra: 1 }).success).toBe(false);
    });
  });

  it('every ref used in a valid sample is a well-formed node id (samples are not vacuous)', () => {
    for (const kind of kinds) {
      const json = JSON.stringify(NODE_SAMPLES[kind].valid);
      for (const match of json.matchAll(/"id":"([^"]+)"/g)) {
        expect(match[1]).toMatch(/^node:/);
      }
    }
  });
});

describe('MathNodeBase fields', () => {
  const good = nodeOf('expr', { src: 'a+1' });
  const parse = (value: unknown) => NodeSchema.safeParse(value).success;

  it('accepts hostId null, name null and style variants', () => {
    expect(parse(good)).toBe(true);
    expect(parse({ ...good, hostId: null, name: null })).toBe(true);
    expect(parse({ ...good, visible: false })).toBe(true);
  });

  it('rejects invalid base fields', () => {
    expect(parse({ ...good, hostId: nodeId(1) })).toBe(false);
    expect(parse({ ...good, hostId: undefined })).toBe(false);
    expect(parse({ ...good, pageId: itemId(1) })).toBe(false);
    expect(parse({ ...good, order: '' })).toBe(false);
    expect(parse({ ...good, visible: 'yes' })).toBe(false);
    expect(parse({ ...good, name: 7 })).toBe(false);
    expect(parse({ ...good, name: '' })).toBe(false);
    expect(parse({ ...good, style: undefined })).toBe(false);
    expect(parse({ ...good, def: { src: 'x' }, kind: undefined })).toBe(false);
  });

  it('validates node names', () => {
    for (const name of ['A', 'f', 'a_1', 'a_{max}', 'x2', '\\alpha', '\\alpha_1', 'Δ', 'ñ']) {
      expect(NodeNameSchema.safeParse(name).success, name).toBe(true);
    }
    for (const name of [
      '',
      '1a',
      'a b',
      'a_',
      'a__1',
      '_a',
      'a-b',
      'a_{}',
      '\\',
      'x_{a b}',
      'a'.repeat(65),
    ]) {
      expect(NodeNameSchema.safeParse(name).success, name).toBe(false);
    }
  });
});

describe('NodeInput', () => {
  it('accepts ref, expr and num (with and without unit)', () => {
    expect(NodeInputSchema.safeParse(ref(1)).success).toBe(true);
    expect(NodeInputSchema.safeParse({ t: 'expr', src: '2a+1' }).success).toBe(true);
    expect(NodeInputSchema.safeParse({ t: 'num', v: 3 }).success).toBe(true);
    expect(NodeInputSchema.safeParse({ t: 'num', v: 3, unit: 'cm' }).success).toBe(true);
    expect(NodeInputSchema.safeParse({ t: 'num', v: 90, unit: 'deg' }).success).toBe(true);
    expect(NodeInputSchema.safeParse({ t: 'num', v: 9, unit: 'm²' }).success).toBe(true);
  });

  it('rejects malformed inputs', () => {
    const bad: unknown[] = [
      { t: 'ref' },
      { t: 'ref', id: 'item:01JC8Z3K4M5N6P7Q8R9S0T1V2W' },
      { t: 'expr', src: '' },
      { t: 'expr', src: '  ' },
      { t: 'expr' },
      { t: 'num', v: Number.NaN },
      { t: 'num', v: Infinity },
      { t: 'num', v: '3' },
      { t: 'num', v: 3, unit: 'parsec' },
      { t: 'num', v: 3, extra: 1 },
      { t: 'lit', v: 3 },
      { v: 3 },
      3,
      'a',
      null,
    ];
    for (const value of bad) {
      expect(NodeInputSchema.safeParse(value).success, JSON.stringify(value)).toBe(false);
    }
  });
});

describe('NodeStyle', () => {
  it('accepts the default style and a custom label', () => {
    expect(NodeStyleSchema.safeParse(defaultNodeStyle()).success).toBe(true);
    const custom = {
      ...defaultNodeStyle(),
      pointShape: 'ring',
      label: { show: true, mode: 'custom', custom: 'M', offset: [0, 0] },
    };
    expect(NodeStyleSchema.safeParse(custom).success).toBe(true);
  });

  it('rejects invalid styles', () => {
    const base = defaultNodeStyle();
    for (const bad of [
      { ...base, pointShape: 'star' },
      { ...base, pointSize: 0 },
      { ...base, label: { ...base.label, mode: 'custom' } },
      { ...base, label: { ...base.label, mode: 'fancy' } },
      { ...base, label: { ...base.label, offset: [1] } },
      { ...base, stroke: undefined },
      { ...base, fill: { color: null } },
    ]) {
      expect(NodeStyleSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('defaultNodeStyle returns a fresh object each call', () => {
    expect(defaultNodeStyle()).not.toBe(defaultNodeStyle());
    expect(defaultNodeStyle().stroke).not.toBe(defaultNodeStyle().stroke);
  });
});

describe('definition parts', () => {
  it('rejects a range whose literal bounds are reversed but allows unordered unknowns', () => {
    const range = NODE_DEFS['fn.integralArea'];
    const num = (v: number, unit?: 'cm') => (unit ? { t: 'num', v, unit } : { t: 'num', v });
    expect(range.safeParse({ of: ref(1), range: { lo: num(2), hi: num(1) } }).success).toBe(false);
    expect(range.safeParse({ of: ref(1), range: { lo: num(1), hi: num(1) } }).success).toBe(true);
    // An expression bound cannot be ordered statically.
    expect(
      range.safeParse({ of: ref(1), range: { lo: { t: 'expr', src: 'b' }, hi: num(1) } }).success,
    ).toBe(true);
    // Different units are not comparable here.
    expect(range.safeParse({ of: ref(1), range: { lo: num(2, 'cm'), hi: num(1) } }).success).toBe(
      true,
    );
  });

  it('keeps pageId in the base shape', () => {
    expect(nodeBase.pageId).toBe(pageId);
  });
});

describe('defineNode', () => {
  it('builds a record schema from a def schema and checks the kind name', () => {
    expect(() => defineNode('Bad Kind', NODE_DEFS.expr)).toThrow(RangeError);
    expect(() => defineNode('', NODE_DEFS.expr)).toThrow(RangeError);
    expect(defineNode('ext.thing', NODE_DEFS.expr).kind).toBe('ext.thing');
  });
});
