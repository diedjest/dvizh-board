import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { isSubsequence, searchPalette, type PaletteEntry } from '../src/palette-search';

const entry = (id: string, label: string, extra: Partial<PaletteEntry> = {}): PaletteEntry => ({
  id,
  label,
  shortcuts: [],
  chord: null,
  enabled: true,
  ...extra,
});

const ENTRIES: readonly PaletteEntry[] = [
  entry('tool.select', 'Select', { shortcuts: ['V'] }),
  entry('view.zoomFit', 'Zoom to fit', { shortcuts: ['Ctrl+0'] }),
  entry('view.zoom100', 'Zoom to 100%', { shortcuts: ['Ctrl+1'] }),
  entry('view.zoomIn', 'Zoom in', { shortcuts: ['Ctrl++'] }),
  entry('edit.undo', 'Undo', { shortcuts: ['Ctrl+Z'] }),
  entry('panel.cas', 'CAS panel', { shortcuts: ['Ctrl+Alt+C'] }),
];

const ids = (query: string, entries = ENTRIES): string[] =>
  searchPalette(entries, query).map((m) => m.entry.id);

describe('searchPalette', () => {
  it('returns every entry in registry order for an empty or blank query', () => {
    expect(ids('')).toEqual(ENTRIES.map((e) => e.id));
    expect(ids('   ')).toEqual(ENTRIES.map((e) => e.id));
  });

  it('finds a command by a prefix of its label, ignoring case', () => {
    expect(ids('und')).toEqual(['edit.undo']);
    expect(ids('UNDO')).toEqual(['edit.undo']);
  });

  it('ranks a label that starts with the query before one that merely contains it', () => {
    const list = [entry('a', 'Unzoom'), entry('b', 'Zoom out')];
    expect(ids('zoom', list)).toEqual(['b', 'a']);
  });

  it('requires every word and accepts them in any order', () => {
    expect(ids('fit zoom')).toEqual(['view.zoomFit']);
    expect(ids('zoom nothing')).toEqual([]);
  });

  it('matches letters in order ("zf" finds Zoom to fit)', () => {
    expect(ids('zf')).toContain('view.zoomFit');
    expect(ids('zf')).not.toContain('edit.undo');
  });

  it('matches by id and by shortcut text', () => {
    expect(ids('view.zoomin')).toEqual(['view.zoomIn']);
    expect(ids('ctrl+z')).toContain('edit.undo');
    expect(ids('alt')).toEqual(['panel.cas']);
  });

  it('ignores accents in the query and the label', () => {
    expect(ids('cafe', [entry('c', 'Café')])).toEqual(['c']);
    expect(ids('café', [entry('c', 'Cafe')])).toEqual(['c']);
  });

  it('puts commands that can run before those that cannot at equal score, keeping order otherwise', () => {
    const list = [
      entry('a', 'Zoom a', { enabled: false }),
      entry('b', 'Zoom b'),
      entry('c', 'Zoom c'),
    ];
    expect(ids('zoom', list)).toEqual(['b', 'c', 'a']);
  });

  it('does not treat query text as a pattern', () => {
    expect(ids('.*')).toEqual([]);
    expect(ids('(')).toEqual([]);
    expect(ids('\\')).toEqual([]);
  });

  it('never throws, and only returns entries it was given, for any query', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary' }), (query) => {
        const found = searchPalette(ENTRIES, query);
        for (const match of found) expect(ENTRIES).toContain(match.entry);
        expect(new Set(found.map((m) => m.entry.id)).size).toBe(found.length);
      }),
    );
  });

  it('finds an entry by its own label', () => {
    fc.assert(
      fc.property(fc.constantFrom(...ENTRIES), (target) => {
        expect(ids(target.label)).toContain(target.id);
      }),
    );
  });
});

describe('isSubsequence', () => {
  it('requires the letters in order', () => {
    expect(isSubsequence('zf', 'zoom to fit')).toBe(true);
    expect(isSubsequence('fz', 'zoom to fit')).toBe(false);
    expect(isSubsequence('', 'abc')).toBe(true);
    expect(isSubsequence('aa', 'a')).toBe(false);
  });
});
