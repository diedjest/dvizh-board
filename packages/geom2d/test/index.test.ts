import { describe, expect, it } from 'vitest';
import { SNAP_POINT_KINDS, type Rect, type SnapFeature, type Vec2 } from '../src/index';

/** Exhaustiveness: adding a feature variant must fail this switch at compile time. */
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

describe('@dvizh/geom2d data types', () => {
  it('describes every SnapFeature variant', () => {
    const origin: Vec2 = { x: 0, y: 0 };
    const features: SnapFeature[] = [
      { t: 'point', kind: 'vertex', p: origin },
      { t: 'line', p: origin, d: { x: 1, y: 0 }, extent: 'segment', len: 2 },
      { t: 'circle', c: origin, r: 1 },
      { t: 'arc', c: origin, r: 1, a0: 0, a1: Math.PI },
      { t: 'poly', pts: [origin, { x: 1, y: 1 }], closed: false },
    ];
    expect(features.map(describeFeature)).toEqual([
      'point:vertex',
      'line:segment',
      'circle',
      'arc',
      'polyline',
    ]);
  });

  it('lists the point kinds the snap table of section 12.2 needs from items', () => {
    expect([...SNAP_POINT_KINDS]).toEqual([
      'vertex',
      'midpoint',
      'center',
      'quadrant',
      'root',
      'extremum',
      'inflection',
      'yIntercept',
    ]);
  });

  it('uses plain objects for Rect so records and caches can share them', () => {
    const r: Rect = { x: 1, y: 2, w: 3, h: 4 };
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
  });
});
