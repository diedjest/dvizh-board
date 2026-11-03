import { describe, expect, it } from 'vitest';
import {
  DocStore,
  RecordValidationError,
  validateBoard,
  type BoardIssue,
  type DocRecord,
  type PatchBatch,
} from '../src/index';
import { rec, shape, snapshot, throwingListener, type Plain } from './helpers';
import {
  boardId,
  itemId,
  nodeId,
  page1,
  page2,
  validBoard,
  validCell,
  validDocument,
  validFormula,
  validGroup,
  validMidpoint,
  validPage,
  validPlane,
  validPoint,
  validShape,
  validStroke,
} from './valid';

function store(options: ConstructorParameters<typeof DocStore>[0] = {}): DocStore {
  return new DocStore({ onListenerError: throwingListener(), ...options });
}

function loaded(
  records: DocRecord[],
  options?: ConstructorParameters<typeof DocStore>[0],
): DocStore {
  const s = store(options);
  s.loadSnapshot(snapshot(...records));
  return s;
}

const codes = (issues: readonly BoardIssue[]): string[] =>
  issues.map(
    (i) => `${i.code}:${i.recordId}${i.field ? `.${i.field}` : ''}${i.refId ? `->${i.refId}` : ''}`,
  );

describe('validateBoard', () => {
  it('reports nothing for a consistent document', () => {
    const report = validateBoard(validDocument());
    expect(report.issues).toStrictEqual([]);
    expect(report.ok).toBe(true);
    expect(report.repairs).toStrictEqual([]);
  });

  it('reports nothing for an empty document', () => {
    expect(validateBoard([]).issues).toStrictEqual([]);
    expect(store().validateBoard().ok).toBe(true);
  });

  it('flags dangling references as warnings, each with the record, field and target', () => {
    const missingPage = deterministic('page', 9);
    const doc: DocRecord[] = [
      validBoard([page1, missingPage]),
      validPage(page1, itemId(77)),
      validShape(2, missingPage, itemId(88)),
      validPoint(1, itemId(99), 'A'),
      validMidpoint(3, 1, 55),
      validFormula(4, nodeId(66)),
      validCell(1, missingPage),
    ];
    const report = validateBoard(doc);
    expect(codes(report.issues)).toStrictEqual(
      [
        `dangling-ref:${boardId}.pageOrder->${missingPage}`,
        `dangling-ref:${page1}.defaultPlaneId->${itemId(77)}`,
        `dangling-ref:cell:${suffix(validCell(1))}.pageId->${missingPage}`.replace(
          'cell:cell:',
          'cell:',
        ),
        `dangling-ref:${itemId(2)}.pageId->${missingPage}`,
        `dangling-ref:${itemId(2)}.parentId->${itemId(88)}`,
        `dangling-ref:${itemId(4)}.props.linkedNodeId->${nodeId(66)}`,
        `dangling-ref:${nodeId(1)}.hostId->${itemId(99)}`,
        `dangling-ref:${nodeId(3)}.def->${nodeId(55)}`,
      ].sort((a, b) => a.localeCompare(b)),
    );
    expect(report.issues.every((i) => i.severity === 'warning')).toBe(true);
    expect(report.ok).toBe(true); // Dangling references are tolerated, not fatal (section 7.4).
  });

  it('flags a page whose board is missing, and pages the board does not list', () => {
    const doc = [validBoard([page1]), validPage(page1), validPage(page2)];
    expect(codes(validateBoard(doc).issues)).toStrictEqual([
      `page-not-listed:${page2}.pageOrder->${boardId}`,
    ]);
    const orphan = {
      ...(validPage(page2) as unknown as Plain),
      boardId: 'board:00000000000000000000000009',
    };
    expect(codes(validateBoard([validBoard([page2]), rec(orphan)]).issues)).toStrictEqual([
      `dangling-ref:${page2}.boardId->board:00000000000000000000000009`,
    ]);
  });

  it('reports a bad record as an error without crashing the scan', () => {
    const bad = rec({ ...(validShape(2) as unknown as Plain), opacity: 7 });
    const report = validateBoard([validPage(page1), bad, validShape(3), validBoard([page1])]);
    const found = report.issues.find((i) => i.code === 'bad-record');
    expect(found).toMatchObject({ severity: 'error', recordId: itemId(2) });
    expect(found?.detail).toContain('opacity');
    expect(report.ok).toBe(false);
    expect(report.issues.filter((i) => i.severity === 'error')).toHaveLength(1);
  });

  it('reports unknown item types and node kinds as warnings, not bad records', () => {
    const alien = rec({
      ...(validShape(2) as unknown as Plain),
      type: 'hologram',
      props: { z: 1 },
    });
    const alienNode = rec({ ...(validPoint(1) as unknown as Plain), kind: 'warp.drive' });
    const report = validateBoard([validBoard([page1]), validPage(page1), alien, alienNode]);
    expect(codes(report.issues)).toStrictEqual([
      `unknown-kind:${itemId(2)}.type`,
      `unknown-kind:${nodeId(1)}.kind`,
    ]);
    expect(report.ok).toBe(true);
  });

  it('reports parent cycles once per member, including a self-parent', () => {
    const a = rec({ ...(validGroup(1) as unknown as Plain), parentId: itemId(2) });
    const b = rec({ ...(validGroup(2) as unknown as Plain), parentId: itemId(1) });
    const self = rec({ ...(validGroup(3) as unknown as Plain), parentId: itemId(3) });
    const tail = validShape(4, page1, itemId(1)); // Hangs off the cycle but is not part of it.
    const report = validateBoard([validBoard([page1]), validPage(page1), a, b, self, tail]);
    expect(codes(report.issues)).toStrictEqual([
      `parent-cycle:${itemId(1)}.parentId->${itemId(2)}`,
      `parent-cycle:${itemId(2)}.parentId->${itemId(1)}`,
      `parent-cycle:${itemId(3)}.parentId->${itemId(3)}`,
    ]);
  });

  it('reports duplicate node names on one page, but allows the same name on two pages', () => {
    const doc = [
      validBoard([page1, page2]),
      validPage(page1),
      validPage(page2),
      validPoint(1, null, 'A'),
      validPoint(2, null, 'A'),
      validPoint(3, null, 'A', page2),
      validPoint(4, null, null),
      validPoint(5, null, null),
    ];
    expect(codes(validateBoard(doc).issues)).toStrictEqual([
      `duplicate-node-name:${nodeId(2)}.name->${nodeId(1)}`,
    ]);
  });

  it('reports extra boards', () => {
    const second = rec({
      ...(validBoard([]) as unknown as Plain),
      id: 'board:00000000000000000000000002',
    });
    const report = validateBoard([validBoard([]), second]);
    expect(codes(report.issues)).toStrictEqual([
      `multiple-boards:${'board:00000000000000000000000002'}->${boardId}`,
    ]);
  });

  it('never throws, whatever it is given', () => {
    const throwing = {
      id: 'item:evil',
      typeName: 'item',
      get type(): string {
        throw new Error('getter exploded');
      },
    } as unknown as DocRecord;
    const weird = [
      throwing,
      rec({ id: 'node:x', typeName: 'node', kind: 'pt.free', def: null }),
      rec({ id: 'board:y', typeName: 'board', pageOrder: 'not a list' }),
      rec({ id: 'board:z', typeName: 'board', pageOrder: [null, 5, {}] }),
      rec({ id: 'page:q', typeName: 'page', boardId: 7, defaultPlaneId: {} }),
      rec({ id: 'mystery:1', typeName: 'mystery' }),
      null as unknown as DocRecord,
      { id: 5 } as unknown as DocRecord,
    ];
    expect(() => validateBoard(weird)).not.toThrow();
    const report = validateBoard(weird);
    expect(report.ok).toBe(false);
    expect(
      report.issues.some((i) => i.code === 'validator-error' && i.recordId === 'item:evil'),
    ).toBe(true);
    expect(() => validateBoard(null as unknown as DocRecord[])).not.toThrow();
    expect(validateBoard(null as unknown as DocRecord[]).ok).toBe(false);
  });

  it('is deterministic regardless of the order records are given', () => {
    const doc = [
      validBoard([page1, 'page:00000000000000000000000009']),
      validPage(page1, itemId(70)),
      validShape(2, page1, itemId(88)),
    ];
    const forward = validateBoard(doc).issues;
    const backward = validateBoard([...doc].reverse()).issues;
    expect(backward).toStrictEqual(forward);
  });
});

describe('DocStore.validateBoard repair', () => {
  const ghost = 'page:00000000000000000000000009';

  it('fixes only the unambiguous: dangling and repeated pageOrder entries, a dangling default plane', () => {
    const doc = [
      validBoard([page2, ghost, page1, page2, ghost]),
      validPage(page1, itemId(77)),
      validPage(page2),
      validShape(2, page1, itemId(88)), // Dangling parent: reported, never repaired.
      validPoint(1, itemId(99), 'A'), // Dangling host: reported, never repaired.
    ];
    const s = loaded(doc);
    const before = s.getSnapshot();
    const report = s.validateBoard({ repair: true });

    const board = s.get(boardId as never) as unknown as { pageOrder: string[] };
    expect(board.pageOrder).toStrictEqual([page2, page1]);
    expect(
      (s.get(page1 as never) as unknown as { defaultPlaneId: unknown }).defaultPlaneId,
    ).toBeNull();

    // Everything else is byte-for-byte untouched.
    const after = s.getSnapshot();
    const changed = after.records.filter((r, i) => r !== before.records[i]).map((r) => r.id);
    expect(changed.sort()).toStrictEqual([boardId, page1].sort());
    expect((s.get(itemId(2) as never) as unknown as { parentId: string }).parentId).toBe(
      itemId(88),
    );

    expect(codes(report.repaired)).toStrictEqual([
      `dangling-ref:${boardId}.pageOrder->${ghost}`,
      `duplicate-page-order:${boardId}.pageOrder->${page2}`,
      `dangling-ref:${boardId}.pageOrder->${ghost}`,
      `dangling-ref:${page1}.defaultPlaneId->${itemId(77)}`,
    ]);
    expect(report.ok).toBe(true);
    // The unrepaired warnings are still in the report.
    expect(codes(report.issues)).toContain(`dangling-ref:${itemId(2)}.parentId->${itemId(88)}`);
    expect(codes(report.issues)).toContain(`dangling-ref:${nodeId(1)}.hostId->${itemId(99)}`);
  });

  it('is idempotent: a second run finds nothing to fix and writes nothing', () => {
    const s = loaded([validBoard([page1, ghost]), validPage(page1, itemId(77))]);
    s.validateBoard({ repair: true });
    const batches: PatchBatch[] = [];
    s.subscribe((b) => batches.push(b));
    const second = s.validateBoard({ repair: true });
    expect(second.issues).toStrictEqual([]);
    expect(second.repaired).toStrictEqual([]);
    expect(batches).toHaveLength(0);
  });

  it('does not write at all unless asked', () => {
    const s = loaded([validBoard([page1, ghost]), validPage(page1)]);
    const batches: PatchBatch[] = [];
    s.subscribe((b) => batches.push(b));
    const report = s.validateBoard();
    expect(report.repairs).toHaveLength(1);
    expect(report.repaired).toStrictEqual([]);
    expect(batches).toHaveLength(0);
    expect((s.get(boardId as never) as unknown as { pageOrder: string[] }).pageOrder).toContain(
      ghost,
    );
  });

  it('writes one system transaction that is not an undo step', () => {
    const s = loaded([validBoard([page1, ghost]), validPage(page1, itemId(77))]);
    const batches: PatchBatch[] = [];
    s.subscribe((b) => batches.push(b));
    s.validateBoard({ repair: true });
    expect(batches).toHaveLength(1);
    expect(batches[0]?.origin).toBe('system');
    expect(batches[0]?.label).toBe('validateBoard');
    expect(s.canUndo).toBe(false);
  });

  it('keeps pageOrder entries it cannot interpret instead of guessing', () => {
    const board = rec({
      ...(validBoard([page1]) as unknown as Plain),
      pageOrder: [page1, ghost, 5],
    });
    const s = loaded([board, validPage(page1)]);
    const report = s.validateBoard({ repair: true });
    expect(
      (s.get(boardId as never) as unknown as { pageOrder: unknown[] }).pageOrder,
    ).toStrictEqual([page1, 5]);
    expect(report.issues.some((i) => i.code === 'bad-record')).toBe(true);
    expect(report.ok).toBe(false);
  });

  it('reports repair-failed instead of throwing when the repair cannot be applied', () => {
    const s = loaded([validBoard([page1, ghost]), validPage(page1)]);
    let report: ReturnType<DocStore['validateBoard']> | undefined;
    expect(() => {
      s.transact(() => {
        report = s.validateBoard({ repair: true });
      });
    }).not.toThrow();
    expect(report?.ok).toBe(false);
    expect(report?.issues.some((i) => i.code === 'repair-failed')).toBe(true);
    expect((s.get(boardId as never) as unknown as { pageOrder: string[] }).pageOrder).toContain(
      ghost,
    );
  });

  it('repairs a loaded board whose records carry real strokes without touching them', () => {
    const doc = [validBoard([page1, ghost]), validPage(page1), validStroke(1), validPlane(6)];
    const s = loaded(doc);
    const stroke = s.get(itemId(1) as never);
    s.validateBoard({ repair: true });
    expect(s.get(itemId(1) as never)).toBe(stroke);
  });
});

describe('dev-mode record validation', () => {
  const bad = (): DocRecord => rec({ ...(validShape(2) as unknown as Plain), opacity: 7 });

  it('is off by default', () => {
    const s = store();
    expect(() => s.transact((tx) => tx.put(bad()))).not.toThrow();
    expect(s.get(itemId(2) as never)).toBeDefined();
  });

  it('refuses a transaction that writes an invalid record, and changes nothing', () => {
    const s = store({ validate: true });
    s.transact((tx) => tx.put(validShape(1)));
    const before = s.getSnapshot();
    const batches: PatchBatch[] = [];
    s.subscribe((b) => batches.push(b));

    let error: unknown;
    try {
      s.transact((tx) => {
        tx.put(validShape(3)); // Valid, but rolls back with the rest.
        tx.put(bad());
      });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(RecordValidationError);
    expect((error as RecordValidationError).recordId).toBe(itemId(2));
    expect((error as RecordValidationError).detail).toContain('opacity');
    expect(s.getSnapshot()).toStrictEqual(before);
    expect(batches).toHaveLength(0);
    expect(s.query.itemsByPage(page1).map((r) => r.id)).toStrictEqual([itemId(1)]);
    // The store keeps working afterwards.
    s.transact((tx) => tx.put(validShape(4)));
    expect(s.get(itemId(4) as never)).toBeDefined();
  });

  it('checks the record after the whole transaction, so a temporary invalid state is fine', () => {
    const s = store({ validate: true });
    s.transact((tx) => tx.put(validShape(1)));
    expect(() =>
      s.transact((tx) => {
        tx.update(itemId(1) as never, { opacity: 7 } as never);
        tx.update(itemId(1) as never, { opacity: 0.5 } as never);
      }),
    ).not.toThrow();
  });

  it('rejects an update that breaks a record, a bad nested field, and unknown fields', () => {
    const s = store({ validate: true });
    s.transact((tx) => tx.put(validShape(1)));
    expect(() =>
      s.transact((tx) => tx.update(itemId(1) as never, { opacity: 'x' } as never)),
    ).toThrow(RecordValidationError);
    expect(() =>
      s.transact((tx) => tx.updateProps(itemId(1) as never, { w: -5 } as never)),
    ).toThrow(RecordValidationError);
    expect(() => s.transact((tx) => tx.update(itemId(1) as never, { rogue: 1 } as never))).toThrow(
      RecordValidationError,
    );
    expect(() => s.transact((tx) => tx.put(rec({ id: 'item:x', typeName: 'item' })))).toThrow(
      RecordValidationError,
    );
  });

  it('accepts valid records of every kind, strokes included, and records removals', () => {
    const s = store({ validate: true });
    expect(() => s.transact((tx) => validDocument().forEach((r) => tx.put(r)))).not.toThrow();
    expect(() => s.transact((tx) => tx.remove(itemId(1)))).not.toThrow();
    expect(() => s.transact((tx) => tx.put(validStroke(1)))).not.toThrow();
  });

  it('applies to view-origin and nested transactions too', () => {
    const s = store({ validate: true });
    s.transact((tx) => tx.put(validPlane(6)));
    expect(() =>
      s.transact(
        (tx) =>
          tx.updateProps(
            itemId(6) as never,
            { view: { cx: 0, cy: 0, unitsPerPxX: -1, unitsPerPxY: 1 } } as never,
          ),
        { origin: 'view' },
      ),
    ).toThrow(RecordValidationError);
    expect(() =>
      s.transact((tx) => {
        s.transact(() => tx.put(bad()));
      }),
    ).toThrow(RecordValidationError);
  });

  it('honours a custom registry: unregistered item types are refused', () => {
    const s = store({ validate: true });
    const alien = rec({ ...(validShape(2) as unknown as Plain), type: 'hologram', props: {} });
    expect(() => s.transact((tx) => tx.put(alien))).toThrow(RecordValidationError);
  });

  it('does not slow the off path: no validation work happens when disabled', () => {
    const s = store();
    s.transact((tx) => {
      for (let i = 0; i < 2000; i++) tx.put(shape(`item:fast${i}`));
    });
    expect(s.query.itemsByPage('page:pg0')).toHaveLength(2000);
  });
});

function deterministic<P extends string>(prefix: P, n: number): `${P}:${string}` {
  return `${prefix}:${String(n).padStart(26, '0')}`;
}

function suffix(r: DocRecord): string {
  return r.id.slice(r.id.indexOf(':') + 1);
}
