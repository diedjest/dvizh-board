import { describe, expect, it } from 'vitest';
import { PACKAGE_NAME } from '../src/index';

describe('@dvizh/geom3d stub', () => {
  it('exposes its package name', () => {
    expect(PACKAGE_NAME).toBe('@dvizh/geom3d');
  });
});
