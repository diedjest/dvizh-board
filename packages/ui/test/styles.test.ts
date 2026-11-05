import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const SRC = new URL('../src/', import.meta.url);
const STYLES = new URL('styles/', SRC);
const files = readdirSync(STYLES).filter((name) => name.endsWith('.css'));
const read = (name: string): string => readFileSync(new URL(name, STYLES), 'utf8');
const entrySheet = readFileSync(new URL('ui.css', SRC), 'utf8');
const strip = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** The declarations of the first rule whose selector list includes `selector`. */
function block(css: string, selector: string): string {
  const at = css.indexOf(selector);
  if (at < 0) throw new Error(`no rule for ${selector}`);
  const open = css.indexOf('{', at);
  return css.slice(open + 1, css.indexOf('}', open));
}

const definitionsIn = (css: string): string[] =>
  [...css.matchAll(/(--dz-[a-z0-9-]+)\s*:/g)].map((m) => m[1]!);

describe('stylesheets', () => {
  it('has the tokens file and the files the entry stylesheet imports', () => {
    const entry = entrySheet;
    const imported = [...entry.matchAll(/@import\s+'\.\/styles\/([^']+)'/g)].map((m) => m[1]!);
    expect(imported).toContain('tokens.css');
    expect([...imported].sort()).toEqual([...files].sort());
    expect(imported[0]).toBe('tokens.css');
  });

  it('keeps color literals in tokens.css only (all colors use tokens)', () => {
    const literal = /#[0-9a-fA-F]{3,8}\b|\b(?:rgb|rgba|hsl|hsla|oklch|oklab|color-mix)\(/;
    const offenders = files
      .filter((name) => name !== 'tokens.css')
      .filter((name) => literal.test(strip(read(name))));
    expect(offenders).toEqual([]);
  });

  it('does not name colors with keywords outside the tokens (other than inherit and transparent)', () => {
    const keywords =
      /(?:color|background|border(?:-[a-z]+)?|outline|fill|stroke)\s*:\s*(?:white|black|red|blue|gray|grey|green)\b/i;
    const offenders = files
      .filter((name) => name !== 'tokens.css')
      .filter((name) => keywords.test(strip(read(name))));
    expect(offenders).toEqual([]);
  });

  it('defines every token it uses', () => {
    const defined = new Set(files.flatMap((name) => definitionsIn(strip(read(name)))));
    const used = new Set(
      files.flatMap((name) =>
        [...strip(read(name)).matchAll(/var\((--dz-[a-z0-9-]+)/g)].map((m) => m[1]!),
      ),
    );
    expect([...used].filter((name) => !defined.has(name))).toEqual([]);
  });

  it('defines exactly the same color names in the light and the dark theme', () => {
    const css = strip(read('tokens.css'));
    const light = definitionsIn(block(css, ":root,\n:root[data-theme='light']")).sort();
    const dark = definitionsIn(block(css, ":root[data-theme='dark']")).sort();
    expect(light.length).toBeGreaterThan(20);
    expect(dark).toEqual(light);
  });

  it('sizes a control 32 px, and 44 px in touch mode, never smaller (ARCHITECTURE.md section 14)', () => {
    const css = strip(read('tokens.css'));
    expect(block(css, ':root {')).toContain('--dz-control: 32px');
    expect(block(css, ":root[data-touch='true']")).toContain('--dz-control: 44px');
  });

  it('removes motion for people who ask for less of it', () => {
    expect(read('base.css')).toContain('prefers-reduced-motion: reduce');
  });
});
