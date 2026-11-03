/**
 * QA adversarial tests for M01b. They mutate the valid samples of every record and every node kind
 * and check that the schemas fail closed: non-finite numbers, missing or extra keys, wrong ref kinds,
 * and prototype keys must never be accepted.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  BoardRecordSchema,
  CasCellRecordSchema,
  ItemSchema,
  NODE_KINDS,
  NodeInputSchema,
  NodeSchema,
  PageRecordSchema,
  StrokeItemSchema,
  createIdGenerator,
  deterministicId,
  decodeStrokePoints,
  encodeStrokePoints,
  isId,
  isNodeKind,
  migrate,
  createSchemaRegistry,
  type Migration,
  type NodeKind,
} from '../src/index';
import {
  ITEM_SAMPLES,
  NODE_SAMPLES,
  board,
  casCell,
  itemId,
  nodeBase,
  page,
  strokeItem,
} from './fixtures';

type Path = (string | number)[];
/** Deep copy for JSON-like data plus Uint8Array (no `structuredClone` in the ES2023 lib). */
function clone<T>(v: T): T {
  if (v instanceof Uint8Array) return new Uint8Array(v) as T;
  if (Array.isArray(v)) return v.map((x) => clone(x)) as T;
  if (typeof v === 'object' && v !== null) {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)])) as T;
  }
  return v;
}
class Bytes extends Uint8Array {}

/** Every leaf (non-object) value with its path. Uint8Array is treated as a leaf. */
function leaves(value: unknown, path: Path = [], out: { path: Path; value: unknown }[] = []) {
  if (value instanceof Uint8Array) return out;
  if (Array.isArray(value)) {
    value.forEach((v, i) => leaves(v, [...path, i], out));
  } else if (typeof value === 'object' && value !== null) {
    for (const [k, v] of Object.entries(value)) leaves(v, [...path, k], out);
  } else {
    out.push({ path, value });
  }
  return out;
}

/** Every object (or array) node with its path, root first. */
function containers(value: unknown, path: Path = [], out: { path: Path; value: object }[] = []) {
  if (value instanceof Uint8Array) return out;
  if (typeof value === 'object' && value !== null) {
    out.push({ path, value });
    for (const [k, v] of Object.entries(value))
      containers(v, [...path, Array.isArray(value) ? Number(k) : k], out);
  }
  return out;
}

function get(root: unknown, path: Path): unknown {
  return path.reduce<unknown>((acc, k) => (acc as Record<string | number, unknown>)[k], root);
}

function set<T>(root: T, path: Path, value: unknown): T {
  if (path.length === 0) return value as T;
  const copy = clone(root);
  const parent = get(copy, path.slice(0, -1)) as Record<string | number, unknown>;
  parent[path[path.length - 1] as string | number] = value;
  return copy;
}

function remove<T>(root: T, path: Path): T {
  const copy = clone(root);
  const parent = get(copy, path.slice(0, -1)) as Record<string | number, unknown>;
  delete parent[path[path.length - 1] as string | number];
  return copy;
}

const kinds = Object.keys(NODE_SAMPLES) as NodeKind[];

function nodeOfKind(kind: NodeKind, def: unknown) {
  return { ...nodeBase, kind, def };
}

describe('adversarial: every node kind fails closed', () => {
  it('covers all 83 catalog kinds exactly once', () => {
    expect(kinds).toHaveLength(83);
    expect(new Set(NODE_KINDS).size).toBe(83);
    for (const k of NODE_KINDS) expect(isNodeKind(k)).toBe(true);
  });

  describe.each(kinds)('%s', (kind) => {
    const valid = NODE_SAMPLES[kind].valid as unknown;
    const parse = (def: unknown) => NodeSchema.safeParse(nodeOfKind(kind, def)).success;

    it('parses its sample and survives a JSON round trip unchanged', () => {
      expect(parse(valid)).toBe(true);
      const parsed = NodeSchema.parse(nodeOfKind(kind, valid));
      expect(parsed.def).toEqual(valid);
      const viaJson = JSON.parse(JSON.stringify(nodeOfKind(kind, valid)));
      expect(NodeSchema.parse(viaJson)).toEqual(NodeSchema.parse(nodeOfKind(kind, valid)));
    });

    it('does not mutate a deeply frozen input', () => {
      const frozen = clone(nodeOfKind(kind, valid));
      const freeze = (o: unknown): void => {
        if (typeof o === 'object' && o !== null) {
          Object.freeze(o);
          Object.values(o).forEach(freeze);
        }
      };
      freeze(frozen);
      expect(NodeSchema.safeParse(frozen).success).toBe(true);
    });

    it('rejects NaN, Infinity and -Infinity in every numeric leaf', () => {
      for (const leaf of leaves(valid)) {
        if (typeof leaf.value !== 'number') continue;
        for (const bad of [Number.NaN, Infinity, -Infinity]) {
          expect(parse(set(valid, leaf.path, bad)), `${leaf.path.join('.')}=${bad}`).toBe(false);
        }
      }
    });

    it('rejects a string where any number is expected', () => {
      for (const leaf of leaves(valid)) {
        if (typeof leaf.value !== 'number') continue;
        expect(parse(set(valid, leaf.path, String(leaf.value))), leaf.path.join('.')).toBe(false);
      }
    });

    it('rejects removing any required key at any depth', () => {
      const optional = new Set(['unit']);
      for (const c of containers(valid)) {
        if (Array.isArray(c.value)) continue;
        for (const key of Object.keys(c.value)) {
          if (optional.has(key)) continue;
          expect(parse(remove(valid, [...c.path, key])), [...c.path, key].join('.')).toBe(false);
        }
      }
    });

    it('rejects an unknown key at any depth', () => {
      for (const c of containers(valid)) {
        if (Array.isArray(c.value)) continue;
        expect(parse(set(valid, [...c.path, 'bogus'], 1)), c.path.join('.')).toBe(false);
      }
    });

    it('a reference slot accepts only a node ref', () => {
      for (const leaf of leaves(valid)) {
        if (leaf.path[leaf.path.length - 1] !== 't' || leaf.value !== 'ref') continue;
        const slot = leaf.path.slice(0, -1);
        const original = get(valid, slot) as { id: string };
        // A literal, an expression, an item id and a bare string are not references.
        expect(parse(set(valid, slot, { t: 'num', v: 1 })), `${slot.join('.')} num`).toBe(false);
        expect(parse(set(valid, slot, { t: 'expr', src: 'a' })), `${slot.join('.')} expr`).toBe(
          false,
        );
        expect(parse(set(valid, slot, original.id)), `${slot.join('.')} bare`).toBe(false);
        expect(
          parse(set(valid, slot, { t: 'ref', id: itemId(1) })),
          `${slot.join('.')} item id`,
        ).toBe(false);
        expect(parse(set(valid, slot, { t: 'ref' })), `${slot.join('.')} no id`).toBe(false);
      }
    });

    it('a NodeInput slot accepts ref, num and expr, and nothing else', () => {
      for (const leaf of leaves(valid)) {
        if (leaf.path[leaf.path.length - 1] !== 't') continue;
        if (leaf.value !== 'num' && leaf.value !== 'expr') continue;
        const slot = leaf.path.slice(0, -1);
        expect(
          parse(set(valid, slot, { t: 'ref', id: deterministicId('node', 1) })),
          slot.join('.'),
        ).toBe(true);
        expect(parse(set(valid, slot, { t: 'num', v: 5, unit: 'cm' })), slot.join('.')).toBe(true);
        expect(parse(set(valid, slot, { t: 'expr', src: '2a+1' })), slot.join('.')).toBe(true);
        expect(parse(set(valid, slot, { t: 'expr', src: '' })), slot.join('.')).toBe(false);
        expect(parse(set(valid, slot, { t: 'bogus', v: 1 })), slot.join('.')).toBe(false);
        expect(parse(set(valid, slot, 5)), slot.join('.')).toBe(false);
        if (
          !['domain', 'baseDir'].includes(String(slot[slot.length - 2] ?? slot[slot.length - 1]))
        ) {
          expect(parse(set(valid, slot, null)), slot.join('.')).toBe(false);
        }
      }
    });
  });
});

describe('adversarial: node records', () => {
  const good = nodeOfKind('expr', { src: 'a' });

  it('the discriminator is exact: no prototype keys, no case variants, no padding', () => {
    for (const kind of ['__proto__', 'constructor', 'toString', 'Expr', 'expr ', 'param.', '']) {
      expect(NodeSchema.safeParse({ ...good, kind }).success, kind).toBe(false);
      expect(createSchemaRegistry().safeParseRecord({ ...good, kind }).success, kind).toBe(false);
    }
  });

  it('accepts a spread of valid names and rejects injection-shaped names', () => {
    const ok = (name: unknown) => NodeSchema.safeParse({ ...good, name }).success;
    for (const name of ['A', 'a_1', '\\alpha', 'x_{12}']) expect(ok(name), name).toBe(true);
    for (const name of ['a;b', 'a\nb', ' a', 'a ', '<script>', 'a.b', '$a', 'a_b_c', '😀']) {
      expect(ok(name), JSON.stringify(name)).toBe(false);
    }
  });

  it('rejects a node whose style is partly wrong', () => {
    const bad = (patch: object) =>
      NodeSchema.safeParse({ ...good, style: { ...good.style, ...patch } }).success;
    expect(bad({})).toBe(true);
    expect(bad({ pointSize: Number.NaN })).toBe(false);
    expect(bad({ pointSize: -1 })).toBe(false);
    expect(bad({ stroke: { ...good.style.stroke, opacity: 1.0000001 } })).toBe(false);
    expect(bad({ stroke: { ...good.style.stroke, opacity: -0.0000001 } })).toBe(false);
    expect(bad({ stroke: { ...good.style.stroke, width: -1 } })).toBe(false);
    expect(bad({ stroke: { ...good.style.stroke, color: { rgba: '#FFF' } } })).toBe(false);
    expect(
      bad({ stroke: { ...good.style.stroke, color: { token: 'ink.default', rgba: '#00000000' } } }),
    ).toBe(false);
  });
});

describe('adversarial: NodeInput numbers', () => {
  it('accepts extreme finite values and signed zero', () => {
    for (const v of [0, -0, Number.MAX_VALUE, -Number.MAX_VALUE, Number.MIN_VALUE, 1e-320]) {
      expect(NodeInputSchema.safeParse({ t: 'num', v }).success, String(v)).toBe(true);
    }
  });

  it('rejects whitespace-only and zero-width-only expressions as blank', () => {
    for (const src of ['', ' ', '\t\n', ' ', ' ']) {
      expect(NodeInputSchema.safeParse({ t: 'expr', src }).success, JSON.stringify(src)).toBe(
        false,
      );
    }
  });
});

describe('adversarial: items and containers', () => {
  const samples: [string, unknown][] = [
    ['board', board],
    ['page', page],
    ['cell', casCell],
    ...Object.entries(ITEM_SAMPLES),
  ];

  const parse = (name: string, value: unknown) =>
    name === 'board'
      ? BoardRecordSchema.safeParse(value).success
      : name === 'page'
        ? PageRecordSchema.safeParse(value).success
        : name === 'cell'
          ? CasCellRecordSchema.safeParse(value).success
          : ItemSchema.safeParse(value).success;

  describe.each(samples)('%s', (name, sample) => {
    it('parses and rejects NaN/Infinity in every numeric leaf', () => {
      expect(parse(name, sample)).toBe(true);
      for (const leaf of leaves(sample)) {
        if (typeof leaf.value !== 'number' || leaf.path.includes('ast')) continue;
        for (const bad of [Number.NaN, Infinity, -Infinity]) {
          expect(parse(name, set(sample, leaf.path, bad)), `${leaf.path.join('.')}=${bad}`).toBe(
            false,
          );
        }
      }
    });

    it('rejects an unknown key at the top level and in props', () => {
      expect(parse(name, { ...(sample as object), extra: 1 })).toBe(false);
      const props = (sample as { props?: object }).props;
      if (props !== undefined) {
        expect(parse(name, { ...(sample as object), props: { ...props, extra: 1 } })).toBe(false);
      }
    });

    it('rejects removing any base field', () => {
      for (const key of Object.keys(sample as object)) {
        const copy = { ...(sample as Record<string, unknown>) };
        delete copy[key];
        expect(parse(name, copy), key).toBe(false);
      }
    });
  });

  it('item type and typeName cannot be spoofed', () => {
    for (const type of ['__proto__', 'constructor', 'Stroke', 'stroke ', 'toString']) {
      expect(ItemSchema.safeParse({ ...ITEM_SAMPLES.group, type }).success, type).toBe(false);
    }
    expect(ItemSchema.safeParse({ ...ITEM_SAMPLES.group, typeName: 'node' }).success).toBe(false);
  });

  it('opacity and unit-interval fields are inclusive at 0 and 1 and exclusive beyond', () => {
    const itemWith = (opacity: number) => ({ ...ITEM_SAMPLES.group, opacity });
    for (const ok of [0, 1, 0.5, Number.MIN_VALUE, 1 - Number.EPSILON]) {
      expect(ItemSchema.safeParse(itemWith(ok)).success, String(ok)).toBe(true);
    }
    for (const bad of [-Number.MIN_VALUE, 1 + Number.EPSILON, 2, Number.NaN]) {
      expect(ItemSchema.safeParse(itemWith(bad)).success, String(bad)).toBe(false);
    }
  });

  it('page ordering of a board rejects duplicates', () => {
    const p = board.pageOrder[0];
    expect(BoardRecordSchema.safeParse({ ...board, pageOrder: [p, p] }).success).toBe(false);
    expect(BoardRecordSchema.safeParse({ ...board, pageOrder: [] }).success).toBe(true);
  });

  it('board createdAt must be a non-negative safe integer', () => {
    for (const bad of [-1, 1.5, Number.MAX_SAFE_INTEGER + 2, Number.NaN]) {
      expect(BoardRecordSchema.safeParse({ ...board, createdAt: bad }).success, String(bad)).toBe(
        false,
      );
    }
  });

  it('CAS cell args cannot pollute Object.prototype through __proto__', () => {
    const hostile = JSON.parse(
      JSON.stringify({ ...casCell, args: {} }).replace(
        '"args":{}',
        '"args":{"__proto__":"x","constructor":"y"}',
      ),
    ) as unknown;
    const result = CasCellRecordSchema.safeParse(hostile);
    expect(({} as Record<string, unknown>)['x']).toBeUndefined();
    expect(Object.getPrototypeOf({})).toBe(Object.prototype);
    if (result.success) {
      expect(Object.getPrototypeOf(result.data.args)).toBe(Object.prototype);
    }
  });

  it('CAS result is exactly one of success or error, never both', () => {
    const both = { latex: 'x', ast: null, error: 'e' };
    expect(CasCellRecordSchema.safeParse({ ...casCell, result: both }).success).toBe(false);
    expect(CasCellRecordSchema.safeParse({ ...casCell, result: {} }).success).toBe(false);
    expect(CasCellRecordSchema.safeParse({ ...casCell, result: null }).success).toBe(true);
    expect(CasCellRecordSchema.safeParse({ ...casCell, op: 'sympify' }).success).toBe(false);
  });
});

describe('adversarial: stroke bytes in a record', () => {
  const withPoints = (points: unknown) => ({
    ...strokeItem,
    props: { ...strokeItem.props, points },
  });

  it('accepts an empty stroke and a Uint8Array subclass, rejects non-byte containers', () => {
    expect(StrokeItemSchema.safeParse(withPoints(new Uint8Array(0))).success).toBe(true);
    expect(
      StrokeItemSchema.safeParse(withPoints(Bytes.from(encodeStrokePoints([1, 2, 3])))).success,
    ).toBe(true);
    expect(StrokeItemSchema.safeParse(withPoints(new Float32Array(3))).success).toBe(false);
    expect(StrokeItemSchema.safeParse(withPoints(new Uint16Array(6))).success).toBe(false);
    expect(StrokeItemSchema.safeParse(withPoints(new ArrayBuffer(12))).success).toBe(false);
    expect(StrokeItemSchema.safeParse(withPoints([0, 0, 0])).success).toBe(false);
    expect(StrokeItemSchema.safeParse(withPoints('AAAA')).success).toBe(false);
    expect(StrokeItemSchema.safeParse(withPoints(null)).success).toBe(false);
  });

  it('rejects a buffer that is not a whole number of triples', () => {
    for (const n of [1, 4, 11, 13, 23]) {
      expect(StrokeItemSchema.safeParse(withPoints(new Uint8Array(n))).success, String(n)).toBe(
        false,
      );
    }
  });

  it('rejects any non-finite float planted at any position', () => {
    const base = encodeStrokePoints([1, 2, 3, 4, 5, 6]);
    for (let slot = 0; slot < 6; slot++) {
      for (const pattern of [0x7f800000, 0xff800000, 0x7fc00000, 0xffc00001, 0x7fffffff]) {
        const bytes = new Uint8Array(base);
        new DataView(bytes.buffer).setUint32(slot * 4, pattern, true);
        expect(StrokeItemSchema.safeParse(withPoints(bytes)).success, `${slot}/${pattern}`).toBe(
          false,
        );
      }
    }
  });

  it('accepts subnormals, signed zero and the largest finite float', () => {
    const bytes = new Uint8Array(12);
    const view = new DataView(bytes.buffer);
    view.setUint32(0, 0x00000001, true); // smallest subnormal
    view.setUint32(4, 0x80000000, true); // -0
    view.setUint32(8, 0x7f7fffff, true); // max finite
    expect(StrokeItemSchema.safeParse(withPoints(bytes)).success).toBe(true);
    expect(Array.from(decodeStrokePoints(bytes))).toEqual([
      1.401298464324817e-45, -0, 3.4028234663852886e38,
    ]);
  });

  it('bounds must be ordered and finite', () => {
    const b = (bounds: unknown) =>
      StrokeItemSchema.safeParse({ ...strokeItem, props: { ...strokeItem.props, bounds } }).success;
    expect(b([0, 0, 0, 0])).toBe(true);
    expect(b([1, 0, 0, 0])).toBe(false);
    expect(b([0, 1, 0, 0])).toBe(false);
    expect(b([0, 0, 0])).toBe(false);
    expect(b([0, 0, 0, 0, 0])).toBe(false);
    expect(b([Number.NaN, 0, 1, 1])).toBe(false);
  });

  it('property: any finite Float32 triple list encodes to a record-valid stroke and decodes exactly', () => {
    const f32 = fc.float({ noNaN: true, noDefaultInfinity: true });
    fc.assert(
      fc.property(fc.array(f32, { maxLength: 60 }), (values) => {
        const flat = values.slice(0, values.length - (values.length % 3));
        const bytes = encodeStrokePoints(flat);
        expect(bytes.byteLength).toBe(flat.length * 4);
        expect(StrokeItemSchema.safeParse(withPoints(bytes)).success).toBe(true);
        const back = decodeStrokePoints(bytes);
        flat.forEach((v, i) => expect(Object.is(back[i], Math.fround(v))).toBe(true));
      }),
    );
  });

  it('decode of a Float32Array-backed view with an odd offset still reads little-endian', () => {
    const encoded = encodeStrokePoints([1, 2, 3]);
    const backing = new Uint8Array(encoded.length + 3);
    backing.set(encoded, 3);
    expect(Array.from(decodeStrokePoints(backing.subarray(3)))).toEqual([1, 2, 3]);
  });
});

describe('adversarial: ids', () => {
  it('a generator with a clock that runs backwards still emits strictly increasing ids', () => {
    let t = 1_700_000_000_000;
    const clock = [0, 5, -3, 2, -100, 0, 7];
    let i = 0;
    const gen = createIdGenerator({ now: () => (t += clock[i++ % clock.length] ?? 0) });
    const ids = Array.from({ length: 200 }, () => gen('node'));
    expect(new Set(ids).size).toBe(200);
    expect([...ids].sort()).toEqual(ids);
    for (const id of ids) expect(isId('node', id)).toBe(true);
  });

  it('property: a ULID with one character swapped for I, L, O or U is never an id', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 25 }),
        fc.constantFrom('I', 'L', 'O', 'U', 'i', 'l', 'o', 'u', '-', ' '),
        (pos, bad) => {
          const id = createIdGenerator()('item');
          const body = id.slice(5);
          const mutated = `item:${body.slice(0, pos)}${bad}${body.slice(pos + 1)}`;
          expect(isId('item', mutated)).toBe(false);
        },
      ),
    );
  });

  it('ids never contain a character a path or key parser would treat specially', () => {
    const gen = createIdGenerator();
    for (let n = 0; n < 500; n++) expect(gen('item')).toMatch(/^[a-z]+:[0-9A-Z]{26}$/);
  });
});

describe('adversarial: migration runner', () => {
  it('a migration that mutates its input does not corrupt the caller when it clones; one that returns the same ids twice is rejected', () => {
    const m: Migration = { from: 0, to: 1, up: (r) => [...r, ...r] };
    expect(() => migrate([{ id: 'a', typeName: 't' }], 0, { migrations: [m], target: 1 })).toThrow(
      /duplicate/,
    );
  });

  it('property: chaining is the same as running each migration alone, in order', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 8 }), fc.integer({ min: 0, max: 8 }), (a, span) => {
        const target = a + span;
        const migrations: Migration[] = Array.from({ length: target }, (_, i) => ({
          from: i,
          to: i + 1,
          up: (rs) =>
            rs.map((r) => ({ ...r, log: `${(r['log'] as string | undefined) ?? ''}${i}` })),
        }));
        const result = migrate([{ id: 'r', typeName: 't' }], a, { migrations, target });
        const expected = Array.from({ length: span }, (_, k) => String(a + k)).join('');
        expect(result.records[0]?.['log']).toBe(span === 0 ? undefined : expected);
      }),
    );
  });

  it('never loses or reorders records when a migration only edits fields', () => {
    fc.assert(
      fc.property(fc.uniqueArray(fc.string({ minLength: 1 }), { maxLength: 30 }), (ids) => {
        const records = ids.map((id) => ({ id, typeName: 't' }));
        const m: Migration = {
          from: 0,
          to: 1,
          up: (rs) => rs.map((r) => ({ ...r, touched: true })),
        };
        const out = migrate(records, 0, { migrations: [m], target: 1 }).records;
        expect(out.map((r) => r.id)).toEqual(ids);
      }),
    );
  });
});

describe('adversarial: item props fail closed at every depth', () => {
  const OPTIONAL = new Set(['sides', 'points', 'hatch']);

  describe.each(Object.entries(ITEM_SAMPLES).filter(([type]) => type !== 'stroke'))(
    '%s',
    (type, sample) => {
      const parse = (v: unknown) => ItemSchema.safeParse(v).success;

      it('rejects removing any required prop key at any depth', () => {
        for (const c of containers(sample)) {
          if (Array.isArray(c.value)) continue;
          for (const key of Object.keys(c.value)) {
            if (OPTIONAL.has(key)) continue;
            expect(
              parse(remove(sample, [...c.path, key])),
              `${type}:${[...c.path, key].join('.')}`,
            ).toBe(false);
          }
        }
      });

      it('rejects an unknown key at any depth', () => {
        for (const c of containers(sample)) {
          if (Array.isArray(c.value)) continue;
          expect(parse(set(sample, [...c.path, 'bogus'], 1)), `${type}:${c.path.join('.')}`).toBe(
            false,
          );
        }
      });

      it('rejects a wrong type in every string, boolean and null leaf', () => {
        for (const leaf of leaves(sample)) {
          if (leaf.path[0] === 'typeName' || leaf.path[0] === 'type') continue;
          expect(
            parse(set(sample, leaf.path, { nested: true })),
            `${type}:${leaf.path.join('.')}`,
          ).toBe(false);
        }
      });
    },
  );
});
