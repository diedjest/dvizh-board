import { describe, expect, it } from 'vitest';
import { PACKAGE_NAME } from '../src/index';

describe('@dvizh/platform-web stub', () => {
  it('exposes its package name', () => {
    expect(PACKAGE_NAME).toBe('@dvizh/platform-web');
  });
});
