import { describe, expect, it } from 'vitest';
import type { RawRecord } from '@dvizh/schema';
import type { Op } from '@dvizh/store';
import { replayRaw } from '../src/persistence/replay';

const hlc = '000000000000001-000000-a';
const rec = (id: string, extra: Record<string, unknown> = {}): RawRecord => ({
  id,
  typeName: 'item',
  ...extra,
});

describe('replayRaw', () => {
  it('applies put, set and remove like the document does', () => {
    const base = [rec('a', { x: 1, props: { p: 1, q: 2 } }), rec('b')];
    const ops: Op[] = [
      { o: 'set', id: 'a', path: 'x', val: 2, hlc },
      { o: 'set', id: 'a', path: 'props.p', val: 9, hlc },
      { o: 'set', id: 'a', path: 'props.q', val: undefined, hlc },
      { o: 'remove', id: 'b', hlc },
      { o: 'put', id: 'c', rec: rec('c', { y: 1 }) as never, hlc },
    ];
    const out = replayRaw(base, [ops]);
    expect(out.find((r) => r.id === 'a')).toEqual(rec('a', { x: 2, props: { p: 9 } }));
    expect(out.find((r) => r.id === 'b')).toBeUndefined();
    expect(out.find((r) => r.id === 'c')).toEqual(rec('c', { y: 1 }));
  });

  it('removes a top-level field set to undefined', () => {
    const out = replayRaw(
      [rec('a', { x: 1 })],
      [[{ o: 'set', id: 'a', path: 'x', val: undefined, hlc }]],
    );
    expect(out[0]).toEqual(rec('a'));
  });

  it('ignores sets on missing records and missing containers', () => {
    const out = replayRaw(
      [rec('a')],
      [
        [
          { o: 'set', id: 'ghost', path: 'x', val: 1, hlc },
          { o: 'set', id: 'a', path: 'props.p', val: 1, hlc },
          { o: 'remove', id: 'ghost', hlc },
        ],
      ],
    );
    expect(out).toEqual([rec('a')]);
  });

  it('does not mutate its input', () => {
    const base = [rec('a', { props: { p: 1 } })];
    const copy = structuredClone(base);
    replayRaw(base, [[{ o: 'set', id: 'a', path: 'props.p', val: 2, hlc }]]);
    expect(base).toEqual(copy);
  });

  it('applies batches in order, so a later put wins over an earlier set', () => {
    const out = replayRaw(
      [rec('a', { x: 1 })],
      [
        [{ o: 'set', id: 'a', path: 'x', val: 5, hlc }],
        [{ o: 'put', id: 'a', rec: rec('a', { x: 7 }) as never, hlc }],
      ],
    );
    expect(out[0]).toEqual(rec('a', { x: 7 }));
  });
});
