import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  BoardRecordSchema,
  MIGRATIONS,
  MigrationError,
  PageRecordSchema,
  SCHEMA_VERSION,
  SchemaTooNewError,
  ShapeItemSchema,
  isWritableVersion,
  migrate,
  type Migration,
  type RawRecord,
} from '../src/index';
import { board, boardId, itemId, page, pageId, shapeItem } from './fixtures';

/**
 * A version 0 board, as the first prototype wrote it: a `name` instead of a `title`, settings
 * flattened onto the board, a `bg` string instead of a background object, shape colors as plain
 * `#RRGGBB` strings and an `opacity` percentage.
 */
const v0Board = {
  id: boardId,
  typeName: 'board',
  name: 'Algebra II',
  createdAt: 1_730_000_000_000,
  pageOrder: [pageId],
  angleMode: 'deg',
  defaultUnit: 'cm',
  decimals: 3,
};
const v0Page = { id: pageId, typeName: 'page', boardId, title: 'Page 1', bg: 'graph' };
const v0Shape = {
  id: itemId(2),
  typeName: 'item',
  type: 'shape',
  pageId,
  parentId: pageId,
  index: 'a0',
  x: 10,
  y: -20,
  rotation: 0.5,
  opacity: 100,
  locked: false,
  props: {
    kind: 'rect',
    w: 120,
    h: 80,
    strokeColor: '#112233',
    fillColor: null,
  },
};

/** The test migration under test: version 0 to version 1. */
const v0ToV1: Migration = {
  from: 0,
  to: 1,
  up(records) {
    return records.map((r): RawRecord => {
      if (r.typeName === 'board') {
        const { name, angleMode, defaultUnit, decimals, ...rest } = r;
        return {
          ...rest,
          title: name,
          settings: { angleMode, defaultUnit, decimals, exprParserVersion: 1 },
        } as RawRecord;
      }
      if (r.typeName === 'page') {
        const { bg, ...rest } = r;
        return {
          ...rest,
          background: {
            pattern: bg,
            spacing: 40,
            subdivisions: 5,
            theme: 'light',
            colorOverride: null,
            patternColorOverride: null,
          },
          defaultPlaneId: null,
        } as RawRecord;
      }
      if (r.typeName === 'item' && r['type'] === 'shape') {
        const props = r['props'] as { strokeColor: string; fillColor: string | null } & object;
        const { strokeColor, fillColor, ...restProps } = props;
        return {
          ...r,
          opacity: (r['opacity'] as number) / 100,
          props: {
            ...restProps,
            stroke: { color: { rgba: `${strokeColor}FF` }, width: 2, dash: 'solid', opacity: 1 },
            fill: { color: fillColor === null ? null : { rgba: `${fillColor}FF` }, opacity: 1 },
          },
        } as RawRecord;
      }
      return r;
    });
  },
};

const v1Only = { migrations: [v0ToV1], target: 1 };

describe('migration runner', () => {
  it('upgrades a v0 fixture to records that satisfy the v1 schemas', () => {
    const input = [v0Board, v0Page, v0Shape] as RawRecord[];
    const before = JSON.parse(JSON.stringify(input));

    const result = migrate(input, 0, v1Only);

    expect(result).toMatchObject({ fromVersion: 0, toVersion: 1, applied: [1] });
    expect(input).toEqual(before); // the input is not mutated
    const [b, p, s] = result.records;
    expect(BoardRecordSchema.safeParse(b).success).toBe(true);
    expect(PageRecordSchema.safeParse(p).success).toBe(true);
    expect(ShapeItemSchema.safeParse(s).success).toBe(true);
    expect(b).toEqual({ ...board, pageOrder: [pageId] });
    expect(p).toEqual({ ...page, background: { ...page.background, patternColorOverride: null } });
    expect(s).toMatchObject({ opacity: 1, props: { stroke: { color: { rgba: '#112233FF' } } } });
  });

  it('the v0 fixture itself is invalid under the current schemas', () => {
    expect(BoardRecordSchema.safeParse(v0Board).success).toBe(false);
    expect(PageRecordSchema.safeParse(v0Page).success).toBe(false);
    expect(ShapeItemSchema.safeParse(v0Shape).success).toBe(false);
    expect(ShapeItemSchema.safeParse(shapeItem).success).toBe(true);
  });

  it('returns the same array unchanged when already at the target version', () => {
    const records = [v0Board] as RawRecord[];
    const result = migrate(records, 1, v1Only);
    expect(result.records).toBe(records);
    expect(result.applied).toEqual([]);
  });

  it('runs migrations in sequence, whatever order the table lists them in', () => {
    const trace: string[] = [];
    const step = (from: number): Migration => ({
      from,
      to: from + 1,
      up: (records) => {
        trace.push(`${from}->${from + 1}`);
        return records.map((r) => ({ ...r, v: from + 1 }));
      },
    });
    const migrations = [step(2), step(0), step(3), step(1)];
    const result = migrate([{ id: 'x', typeName: 't', v: 0 }], 1, { migrations, target: 4 });
    expect(trace).toEqual(['1->2', '2->3', '3->4']);
    expect(result.applied).toEqual([2, 3, 4]);
    expect(result.records).toEqual([{ id: 'x', typeName: 't', v: 4 }]);
  });

  it('supports a migration that jumps several versions', () => {
    const jump: Migration = { from: 0, to: 3, up: (r) => r.map((x) => ({ ...x, jumped: true })) };
    const result = migrate([{ id: 'a', typeName: 't' }], 0, { migrations: [jump], target: 3 });
    expect(result.applied).toEqual([3]);
    expect(result.records[0]).toMatchObject({ jumped: true });
  });

  it('throws SchemaTooNewError for data from a newer schema, and writes nothing', () => {
    const records = [v0Board] as RawRecord[];
    let error: unknown;
    try {
      migrate(records, SCHEMA_VERSION + 1);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(SchemaTooNewError);
    expect(error).toMatchObject({ found: SCHEMA_VERSION + 1, supported: SCHEMA_VERSION });
    expect(isWritableVersion(SCHEMA_VERSION)).toBe(true);
    expect(isWritableVersion(SCHEMA_VERSION + 1)).toBe(false);
    expect(isWritableVersion(-1)).toBe(false);
    expect(isWritableVersion(0.5)).toBe(false);
  });

  it('throws MigrationError when the chain has a gap', () => {
    expect(() => migrate([], 0, { migrations: [], target: 1 })).toThrow(MigrationError);
    const gap: Migration = { from: 1, to: 2, up: (r) => r };
    expect(() => migrate([], 0, { migrations: [gap], target: 2 })).toThrow(
      /No migration from version 0/,
    );
  });

  it('throws MigrationError when a migration overshoots the target', () => {
    const jump: Migration = { from: 0, to: 2, up: (r) => r };
    expect(() => migrate([], 0, { migrations: [jump], target: 1 })).toThrow(MigrationError);
  });

  it('rejects malformed migration tables', () => {
    const noop = (r: RawRecord[]) => r;
    expect(() => migrate([], 0, { migrations: [{ from: 1, to: 1, up: noop }], target: 1 })).toThrow(
      MigrationError,
    );
    expect(() => migrate([], 0, { migrations: [{ from: 2, to: 1, up: noop }], target: 1 })).toThrow(
      MigrationError,
    );
    expect(() =>
      migrate([], 0, {
        migrations: [
          { from: 0, to: 1, up: noop },
          { from: 0, to: 2, up: noop },
        ],
        target: 1,
      }),
    ).toThrow(/Two migrations start at version 0/);
  });

  it('rejects a migration that returns something other than records', () => {
    const run = (up: (r: RawRecord[]) => unknown) =>
      migrate([{ id: 'a', typeName: 't' }], 0, {
        migrations: [{ from: 0, to: 1, up: up as Migration['up'] }],
        target: 1,
      });
    expect(() => run(() => undefined)).toThrow(MigrationError);
    expect(() => run(() => [1])).toThrow(MigrationError);
    expect(() => run(() => [{ id: 'a' }])).toThrow(MigrationError);
    expect(() =>
      run(() => [
        { id: 'a', typeName: 't' },
        { id: 'a', typeName: 't' },
      ]),
    ).toThrow(/duplicate id a/);
  });

  it('propagates a failing migration without partial output', () => {
    const boom: Migration = {
      from: 0,
      to: 1,
      up: () => {
        throw new Error('boom');
      },
    };
    expect(() => migrate([], 0, { migrations: [boom], target: 1 })).toThrow('boom');
  });

  it('rejects invalid version numbers', () => {
    for (const bad of [-1, 1.5, Number.NaN, Infinity]) {
      expect(() => migrate([], bad)).toThrow(RangeError);
      expect(() => migrate([], 0, { target: bad })).toThrow(RangeError);
    }
  });

  it('the built-in table is consistent: version 1 is the first release', () => {
    expect(SCHEMA_VERSION).toBe(1);
    expect(MIGRATIONS).toEqual([]);
    expect(migrate([], SCHEMA_VERSION).records).toEqual([]);
    // Anything older than the first release has no migration path.
    expect(() => migrate([], 0)).toThrow(MigrationError);
  });

  it('property: a chain of n identity-plus-counter steps always applies each exactly once', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 12 }), fc.integer({ min: 0, max: 5 }), (n, extra) => {
        const migrations: Migration[] = Array.from({ length: n + extra }, (_, i) => ({
          from: i,
          to: i + 1,
          up: (records) => records.map((r) => ({ ...r, count: ((r['count'] as number) ?? 0) + 1 })),
        }));
        const result = migrate([{ id: 'a', typeName: 't' }], 0, { migrations, target: n });
        expect(result.records[0]?.['count']).toBe(n);
        expect(result.applied).toEqual(Array.from({ length: n }, (_, i) => i + 1));
      }),
    );
  });
});
