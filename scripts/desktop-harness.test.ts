/**
 * Unit tests for the pure parts of the desktop harness: log parsing and the recovery verdict.
 * The launcher itself needs the real app and is exercised by `pnpm desktop:kill-loop`.
 */
import { describe, expect, it } from 'vitest';
import {
  allowedPageCounts,
  judgeRecovery,
  parseFields,
  parseReportLine,
  seededRandom,
} from './desktop-harness.mjs';

describe('parseReportLine', () => {
  it('extracts the report after the [smoke] prefix and strips colour codes', () => {
    const raw = '\u001b[2m[2026-11-03][23:30:00]\u001b[0m[webview][INFO] [smoke] READY id=abc\r';
    expect(parseReportLine(raw)).toBe('READY id=abc');
  });

  it('ignores lines that are not reports', () => {
    expect(parseReportLine('[2026-11-03][INFO] board library at C:/x')).toBeNull();
    expect(parseReportLine('')).toBeNull();
  });
});

describe('parseFields', () => {
  it('splits a tag and key=value pairs', () => {
    expect(parseFields('VERIFY id=x pages=2 n=- t=-')).toEqual({
      tag: 'VERIFY',
      id: 'x',
      pages: '2',
      n: '-',
      t: '-',
    });
  });

  it('keeps a bare tag', () => {
    expect(parseFields('S4-DONE')).toEqual({ tag: 'S4-DONE' });
  });
});

describe('allowedPageCounts', () => {
  it('follows the edit loop: a page is added after every 150th rename', () => {
    expect(allowedPageCounts(1)).toEqual([1, 1]);
    expect(allowedPageCounts(149)).toEqual([1, 1]);
    expect(allowedPageCounts(150)).toEqual([1, 2]);
    expect(allowedPageCounts(151)).toEqual([2, 2]);
    expect(allowedPageCounts(300)).toEqual([2, 3]);
  });
});

describe('judgeRecovery', () => {
  const good = { valid: 'true', readOnly: 'false', issues: '0', pages: '1', n: '40', t: '1000' };

  it('accepts a board that lost less than the budget', () => {
    const verdict = judgeRecovery({ fields: good, exitAt: 1400, budgetMs: 500 });
    expect(verdict).toEqual({ ok: true, problems: [], lostMs: 400, n: 40 });
  });

  it('rejects a loss over the budget', () => {
    const verdict = judgeRecovery({ fields: good, exitAt: 1501, budgetMs: 500 });
    expect(verdict.ok).toBe(false);
    expect(verdict.problems.join()).toContain('501 ms');
  });

  it('rejects a board with no surviving edit', () => {
    const verdict = judgeRecovery({
      fields: { ...good, n: '-', t: '-' },
      exitAt: 1100,
      budgetMs: 500,
    });
    expect(verdict.ok).toBe(false);
    expect(verdict.problems).toContain('no edit survived');
  });

  it('rejects a page count that is not a prefix of the edit sequence', () => {
    const verdict = judgeRecovery({
      fields: { ...good, n: '40', pages: '2' },
      exitAt: 1100,
      budgetMs: 500,
    });
    expect(verdict.ok).toBe(false);
    expect(verdict.problems.join()).toContain('not a prefix');
  });

  it('rejects read-only, invalid, or issue-carrying boards', () => {
    for (const change of [{ valid: 'false' }, { readOnly: 'true' }, { issues: '1' }]) {
      const verdict = judgeRecovery({
        fields: { ...good, ...change },
        exitAt: 1100,
        budgetMs: 500,
      });
      expect(verdict.ok).toBe(false);
    }
  });
});

describe('seededRandom', () => {
  it('repeats from its seed and stays in [0, 1)', () => {
    const a = seededRandom(7);
    const b = seededRandom(7);
    for (let i = 0; i < 100; i += 1) {
      const value = a();
      expect(value).toBe(b());
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });
});
