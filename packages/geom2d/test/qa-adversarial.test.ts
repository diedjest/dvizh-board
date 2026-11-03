/** QA checks for the geom2d data types introduced in M04a. */
import { describe, expect, it } from 'vitest';
import { SNAP_POINT_KINDS, type SnapFeature, type SnapPointKind } from '../src/index';

/** Exhaustive over the union: adding a variant without handling it here fails type checking. */
function describeFeature(f: SnapFeature): string {
  switch (f.t) {
    case 'point':
      return `point:${f.kind}`;
    case 'line':
      return `line:${f.extent}`;
    case 'circle':
      return 'circle';
    case 'arc':
      return 'arc';
    case 'poly':
      return f.closed ? 'polygon' : 'polyline';
  }
}

describe('QA: SnapFeature', () => {
  it('covers the candidate sources of ARCHITECTURE.md section 12.2 and the curve special points', () => {
    const kinds: readonly SnapPointKind[] = SNAP_POINT_KINDS;
    for (const needed of [
      'vertex',
      'midpoint',
      'center',
      'quadrant',
      'root',
      'extremum',
      'inflection',
      'yIntercept',
    ]) {
      expect(kinds).toContain(needed);
    }
    expect(new Set(kinds).size).toBe(kinds.length);
  });

  it('is plain data that survives a JSON round trip', () => {
    const features: SnapFeature[] = [
      { t: 'point', kind: 'vertex', p: { x: 1, y: 2 } },
      { t: 'line', p: { x: 0, y: 0 }, d: { x: 1, y: 0 }, extent: 'segment', len: 4 },
      { t: 'circle', c: { x: 0, y: 0 }, r: 3 },
      { t: 'arc', c: { x: 0, y: 0 }, r: 3, a0: 0, a1: Math.PI },
      {
        t: 'poly',
        pts: [
          { x: 0, y: 0 },
          { x: 1, y: 1 },
        ],
        closed: false,
      },
    ];
    expect(JSON.parse(JSON.stringify(features))).toEqual(features);
    expect(features.map(describeFeature)).toEqual([
      'point:vertex',
      'line:segment',
      'circle',
      'arc',
      'polyline',
    ]);
  });
});
