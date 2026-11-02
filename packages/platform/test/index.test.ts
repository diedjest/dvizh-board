import { describe, expect, it } from 'vitest';
import { PACKAGE_NAME } from '../src/index';

describe('@dvizh/platform stub', () => {
  it('exposes its package name', () => {
    expect(PACKAGE_NAME).toBe('@dvizh/platform');
  });
});
