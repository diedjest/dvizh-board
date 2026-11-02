import { describe, expect, it } from 'vitest';
import { PACKAGE_NAME } from '../src/index';

describe('@dvizh/render3d stub', () => {
  it('exposes its package name', () => {
    expect(PACKAGE_NAME).toBe('@dvizh/render3d');
  });
});
