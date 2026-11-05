/**
 * Unit tests for the pure parts of the Spike S1 script: putting the numbered parts of a report back
 * together (the native log keeps a limited number of characters per line) and the terminal summary.
 */
import { describe, expect, it } from 'vitest';
import { assembleReport, summarizeMode } from './spike-s1.mjs';

function split(value: unknown, size: number): { n: string; i: string; data: string }[] {
  const data = Buffer.from(JSON.stringify(value), 'utf8').toString('base64');
  const n = Math.max(1, Math.ceil(data.length / size));
  return Array.from({ length: n }, (_, i) => ({
    n: String(n),
    i: String(i + 1),
    data: data.slice(i * size, (i + 1) * size),
  }));
}

describe('assembleReport', () => {
  const report = { spike: 'S1', note: 'Привет, мир', numbers: [1, 2.5, -3] };

  it('rebuilds a report from its parts, whatever the order they arrive in', () => {
    const parts = split(report, 7);
    expect(parts.length).toBeGreaterThan(3);
    expect(assembleReport(parts)).toEqual(report);
    expect(assembleReport([...parts].reverse())).toEqual(report);
  });

  it('works for a report that fits one part', () => {
    expect(assembleReport(split({ a: 1 }, 1000))).toEqual({ a: 1 });
  });

  it('waits (null) while a part is missing, and refuses duplicates and bad numbers', () => {
    const parts = split(report, 7);
    expect(assembleReport(parts.slice(1))).toBeNull();
    expect(assembleReport([...parts, parts[0]!])).toBeNull();
    expect(assembleReport([])).toBeNull();
    expect(assembleReport([{ n: 'x', i: '1', data: 'e30=' }])).toBeNull();
    expect(assembleReport([{ n: '1', i: '2', data: 'e30=' }])).toBeNull();
  });

  it('returns null, not an exception, for text that is not JSON', () => {
    expect(
      assembleReport([{ n: '1', i: '1', data: Buffer.from('not json').toString('base64') }]),
    ).toBeNull();
  });
});

describe('summarizeMode', () => {
  it('names the numbers and says "no data" when a mode was not used', () => {
    const empty = {
      strokes: 0,
      desynchronizedGranted: null,
      queueMs: null,
      inputToDrawMs: null,
      handoffs: { ok: 0, split: 0 },
      flickerMarks: [],
    };
    expect(summarizeMode('x', empty)).toContain('no data');
    const used = {
      ...empty,
      strokes: 3,
      desynchronizedGranted: true,
      inputToDrawMs: { p50: 4, p95: 9, max: 12, n: 30 },
      handoffs: { ok: 3, split: 0 },
      flickerMarks: [{}],
    };
    const text = summarizeMode('y', used);
    expect(text).toContain('p50 4 p95 9 max 12 (n 30)');
    expect(text).toContain('handoffs ok/split 3/0');
    expect(text).toContain('flicker marks 1');
  });
});
