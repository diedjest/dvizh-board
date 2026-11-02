import { describe, expect, it } from 'vitest';
import uiPackage from '../package.json';

/**
 * ARCHITECTURE.md section 3 ("Version policy"): pre-1.0 packages, MathLive in particular,
 * MUST be pinned exactly. A range such as `^0.111.4` or `~0.111.4` lets a minor release of a
 * pre-1.0 library change behaviour silently, so every `0.x` dependency of `ui` must be exact.
 */
describe('@dvizh/ui dependency pins', () => {
  const declared: Record<string, string> = {
    ...uiPackage.dependencies,
    ...uiPackage.devDependencies,
  };

  it('pins mathlive to one exact version', () => {
    expect(declared['mathlive']).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('pins every pre-1.0 dependency exactly', () => {
    const unpinned = Object.entries(declared).filter(
      ([, range]) => /^[\^~>=<\s]*0\./.test(range) && !/^\d+\.\d+\.\d+$/.test(range),
    );
    expect(unpinned).toEqual([]);
  });

  it('does not depend on the document store directly (ui calls engine commands only)', () => {
    expect(Object.keys(declared)).not.toContain('@dvizh/store');
  });
});
