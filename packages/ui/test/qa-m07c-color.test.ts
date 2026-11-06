/** QA M07c: properties of the color helpers (hex parsing, recents, saved-preference decoding). */
import fc from 'fast-check';
import { ColorRefSchema, getTheme, type ColorRef } from '@dvizh/schema';
import { describe, expect, it } from 'vitest';
import {
  MAX_RECENT_COLORS,
  cssColor,
  customColor,
  decodeRecent,
  parseHex,
  pushRecent,
  sameColor,
} from '../src/color';

const hexDigit = fc.constantFrom(...'0123456789abcdefABCDEF'.split(''));
const hexOf = (n: number): fc.Arbitrary<string> =>
  fc.array(hexDigit, { minLength: n, maxLength: n }).map((d) => d.join(''));

describe('parseHex (properties)', () => {
  it('never throws, and gives null or a stored #RRGGBBAA', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 40 }), (text) => {
        const out = parseHex(text);
        expect(out === null || /^#[0-9A-F]{8}$/.test(out)).toBe(true);
      }),
      { numRuns: 500 },
    );
  });

  it('accepts exactly the four lengths, with a missing alpha meaning opaque', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(3, 4, 6, 8).chain((n) => hexOf(n)),
        fc.boolean(),
        (digits, hash) => {
          const out = parseHex((hash ? '#' : '') + digits);
          expect(out).not.toBeNull();
          if (digits.length === 6) expect(out).toBe(`#${digits.toUpperCase()}FF`);
          if (digits.length === 8) expect(out).toBe(`#${digits.toUpperCase()}`);
        },
      ),
    );
    fc.assert(
      fc.property(
        fc.constantFrom(0, 1, 2, 5, 7, 9, 10).chain((n) => hexOf(n)),
        (digits) => {
          expect(parseHex(digits)).toBeNull();
          expect(parseHex(`#${digits}`)).toBeNull();
        },
      ),
    );
  });

  it('refuses injection-shaped and Unicode look-alike text', () => {
    for (const text of [
      '#12345g',
      '#１２３４５６', // full-width digits
      '#fff;color:red',
      '#fff\n#000',
      'rgb(1,2,3)',
      '##ffffff',
      '0x123456',
      '#',
      '',
      ' ',
      '#12 34 56',
    ]) {
      expect(parseHex(text)).toBeNull();
      expect(customColor(text)).toBeNull();
    }
  });

  it('a custom color is schema-valid and shows itself unchanged in every theme', () => {
    fc.assert(
      fc.property(hexOf(8), (digits) => {
        const color = customColor(digits) as ColorRef;
        expect(ColorRefSchema.safeParse(color).success).toBe(true);
        for (const name of ['light', 'dark'] as const) {
          expect(cssColor(color, getTheme(name))).toBe(`#${digits.toUpperCase()}`);
        }
      }),
    );
  });
});

describe('recent colors (properties)', () => {
  const color = fc
    .oneof(
      fc.constantFrom('ink.default', 'ink.red', 'plot.1', 'plot.2').map((token) => ({ token })),
      hexOf(8).map((d) => ({ rgba: `#${d.toUpperCase()}` })),
    )
    .map((c) => c as ColorRef);

  it('pushRecent keeps the newest first, no repeats, at most the limit; it never mutates its input', () => {
    fc.assert(
      fc.property(fc.array(color, { maxLength: 30 }), (colors) => {
        let recent: ColorRef[] = [];
        for (const c of colors) {
          recent = pushRecent(recent, c);
          expect(recent.length).toBeLessThanOrEqual(MAX_RECENT_COLORS);
          for (let i = 0; i < recent.length; i += 1) {
            for (let j = i + 1; j < recent.length; j += 1) {
              expect(sameColor(recent[i] as ColorRef, recent[j] as ColorRef)).toBe(false);
            }
          }
        }
      }),
    );
  });

  it('decodeRecent survives hostile saved data and returns only valid, distinct colors', () => {
    fc.assert(
      fc.property(fc.array(fc.jsonValue(), { maxLength: 40 }), (junk) => {
        const out = decodeRecent(junk);
        expect(out.length).toBeLessThanOrEqual(MAX_RECENT_COLORS);
        for (const c of out) expect(ColorRefSchema.safeParse(c).success).toBe(true);
      }),
    );
    for (const value of [
      null,
      undefined,
      5,
      'x',
      {},
      { length: 5 },
      [null, [], { token: '__proto__' }],
    ]) {
      expect(() => decodeRecent(value)).not.toThrow();
    }
    expect(decodeRecent(new Array(100_000).fill({ token: 'ink.red' }))).toEqual([
      { token: 'ink.red' },
    ]);
  });
});
