import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  KindRegistry,
  NODE_KINDS,
  PositiveNumber,
  createSchemaRegistry,
  defineItem,
  defineNode,
  nodeRef,
  type AnyNode,
} from '../src/index';
import {
  ITEM_SAMPLES,
  board,
  casCell,
  itemId,
  nodeBase,
  nodeId,
  nodeSample,
  page,
} from './fixtures';

const StarProps = z.strictObject({ points: z.int().min(3), radius: PositiveNumber });
const StarItem = defineItem('star', StarProps);
const star = { ...ITEM_SAMPLES.group, type: 'star', props: { points: 5, radius: 20 } };

const AngleDef = z.strictObject({ a: z.strictObject({ t: z.literal('ref'), id: z.string() }) });
const ExtNode = defineNode('ext.thing', AngleDef);

describe('extension points', () => {
  it('defineItem builds a record schema that validates base fields and props', () => {
    expect(StarItem.type).toBe('star');
    expect(StarItem.schema.safeParse(star).success).toBe(true);
    expect(StarItem.schema.safeParse({ ...star, props: { points: 2, radius: 20 } }).success).toBe(
      false,
    );
    expect(StarItem.schema.safeParse({ ...star, id: nodeId(1) }).success).toBe(false);
    expect(StarItem.schema.safeParse({ ...star, type: 'group' }).success).toBe(false);
  });

  it('defineItem and defineNode reject malformed names', () => {
    for (const name of ['', 'Star', '1star', 'my-star', 'a b', 'a.b']) {
      expect(() => defineItem(name, StarProps)).toThrow(RangeError);
    }
    for (const name of ['', 'Star', 'a..b', '.a', 'a.', 'a b', 'a-b']) {
      expect(() => defineNode(name, AngleDef)).toThrow(RangeError);
    }
  });

  it('a fresh registry knows every built-in item type and node kind', () => {
    const registry = createSchemaRegistry();
    expect(registry.items.names().sort()).toEqual(Object.keys(ITEM_SAMPLES).sort());
    expect([...registry.nodes.names()].sort()).toEqual([...NODE_KINDS].sort());
  });

  it('validates every built-in record through safeParseRecord', () => {
    const registry = createSchemaRegistry();
    const records = [
      board,
      page,
      casCell,
      ...Object.values(ITEM_SAMPLES),
      ...NODE_KINDS.map((kind) => nodeSample(kind)),
    ];
    for (const record of records) {
      const result = registry.safeParseRecord(record);
      expect(result.success, JSON.stringify(result.error?.issues)).toBe(true);
    }
  });

  it('registers an extension item and an extension node without touching the built-ins', () => {
    const registry = createSchemaRegistry();
    expect(registry.safeParseRecord(star).success).toBe(false); // unknown until registered
    registry.registerItem(StarItem).registerNode(ExtNode);

    expect(registry.items.has('star')).toBe(true);
    expect(registry.safeParseRecord(star).success).toBe(true);
    expect(registry.safeParseRecord({ ...star, props: { points: 1, radius: 1 } }).success).toBe(
      false,
    );

    const ext: AnyNode = {
      ...nodeBase,
      kind: 'ext.thing',
      def: { a: nodeRef(nodeId(1)) },
    };
    expect(registry.safeParseRecord(ext).success).toBe(true);
    expect(registry.safeParseRecord({ ...ext, def: {} }).success).toBe(false);

    // A second registry is unaffected: there is no global state.
    expect(createSchemaRegistry().safeParseRecord(star).success).toBe(false);
  });

  it('refuses to register a duplicate or a malformed name', () => {
    const registry = createSchemaRegistry();
    expect(() => registry.registerItem(defineItem('stroke', StarProps))).toThrow(
      /already registered/,
    );
    expect(() => registry.registerNode(defineNode('param', AngleDef))).toThrow(
      /already registered/,
    );
    expect(() => registry.registerItem({ type: 'Bad Name', schema: StarProps })).toThrow(
      RangeError,
    );
    expect(() => registry.registerNode({ kind: 'bad name', schema: AngleDef })).toThrow(RangeError);
  });

  it('fails cleanly on unknown, missing and non-object records', () => {
    const registry = createSchemaRegistry();
    for (const raw of [
      null,
      undefined,
      42,
      'item',
      [],
      {},
      { typeName: 'widget' },
      { typeName: 'item' },
      { typeName: 'item', type: 'hologram' },
      { typeName: 'item', type: 7 },
      { typeName: 'node', kind: 's.torus' },
      { typeName: 'node' },
      { typeName: 'board' },
    ]) {
      const result = registry.safeParseRecord(raw);
      expect(result.success, JSON.stringify(raw)).toBe(false);
    }
  });

  it('does not resolve prototype keys as kinds', () => {
    const registry = createSchemaRegistry();
    expect(registry.items.has('toString')).toBe(false);
    expect(registry.items.get('constructor')).toBeUndefined();
    expect(registry.safeParseRecord({ typeName: 'item', type: '__proto__' }).success).toBe(false);
    expect(registry.safeParseRecord({ typeName: 'node', kind: 'constructor' }).success).toBe(false);
  });

  it('KindRegistry can be used standalone', () => {
    const reg = new KindRegistry<{ k: string }>('kind', /^[a-z]+$/);
    reg.register('abc', z.strictObject({ k: z.string() }));
    expect(reg.safeParse({ kind: 'abc', k: 'v' }).success).toBe(false); // strict: `kind` is extra
    expect(reg.get('abc')).toBeDefined();
    expect(reg.names()).toEqual(['abc']);
    expect(() => reg.register('ABC', z.never())).toThrow(RangeError);
  });

  it('item ids used by samples are unique', () => {
    const ids = Object.values(ITEM_SAMPLES).map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain(itemId(0));
  });
});
