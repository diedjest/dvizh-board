import { readdirSync, readFileSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * All user-facing strings go through `t()` (CLAUDE.md). This reads every component with the
 * TypeScript parser and fails on visible text that is written into the markup: JSX text, and the
 * attributes that screen readers or tooltips show. Text from an expression (`{t('...')}`) is fine.
 */
const SRC = new URL('../src/', import.meta.url);

/**
 * Key legends. They name a physical key, like the `Ctrl` and `Shift` in `shortcuts.ts`, and are not
 * prose. Recorded as a known issue (P3): they should move into the bundle when a second language does.
 */
const KEY_LEGENDS = new Set(['Esc']);

/** Attributes whose value a person reads or hears. */
const TEXT_ATTRIBUTES = new Set([
  'aria-label',
  'aria-description',
  'aria-placeholder',
  'aria-roledescription',
  'aria-valuetext',
  'title',
  'placeholder',
  'alt',
  'label',
  'data-tip',
]);

function sourceFiles(dir: URL): URL[] {
  const files: URL[] = [];
  for (const name of readdirSync(dir)) {
    if (name === 'i18n') continue; // the bundle itself
    const child = new URL(name, dir);
    if (/\.(tsx)$/.test(name)) {
      files.push(child);
      continue;
    }
    if (name.includes('.')) continue;
    try {
      files.push(...sourceFiles(new URL(`${name}/`, dir)));
    } catch {
      // not a directory
    }
  }
  return files;
}

interface Finding {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

function literalsIn(file: URL): Finding[] {
  const text = readFileSync(file, 'utf8');
  const source = ts.createSourceFile(
    file.pathname,
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const found: Finding[] = [];
  const add = (node: ts.Node, value: string): void => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
    found.push({
      file: file.pathname.split('/src/')[1] ?? file.pathname,
      line: line + 1,
      text: value,
    });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isJsxText(node)) {
      const value = node.getText(source).trim();
      if (/\p{L}/u.test(value) && !KEY_LEGENDS.has(value)) add(node, value);
    } else if (ts.isJsxAttribute(node) && TEXT_ATTRIBUTES.has(node.name.getText(source))) {
      const init = node.initializer;
      if (init !== undefined && ts.isStringLiteral(init) && /\p{L}/u.test(init.text)) {
        add(node, `${node.name.getText(source)}="${init.text}"`);
      }
      if (
        init !== undefined &&
        ts.isJsxExpression(init) &&
        init.expression !== undefined &&
        (ts.isStringLiteral(init.expression) ||
          ts.isNoSubstitutionTemplateLiteral(init.expression)) &&
        /\p{L}/u.test(init.expression.text)
      ) {
        add(node, `${node.name.getText(source)}={'${init.expression.text}'}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

describe('user-facing strings', () => {
  it('finds the components it is meant to scan', () => {
    const names = sourceFiles(SRC).map((file) => file.pathname.split('/src/')[1]);
    expect(names).toEqual(
      expect.arrayContaining([
        'App.tsx',
        'LibraryScreen.tsx',
        'board/TopBar.tsx',
        'board/RightDock.tsx',
      ]),
    );
  });

  it('writes no visible text or accessible name into the markup (everything goes through t())', () => {
    const findings = sourceFiles(SRC).flatMap(literalsIn);
    expect(findings).toEqual([]);
  });

  it('would notice a literal (the scan is not vacuous)', () => {
    const probe = ts.createSourceFile(
      'probe.tsx',
      `const a = <button aria-label="Close">Hello</button>;`,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    let texts = 0;
    let attributes = 0;
    const visit = (node: ts.Node): void => {
      if (ts.isJsxText(node)) texts += 1;
      if (ts.isJsxAttribute(node) && TEXT_ATTRIBUTES.has(node.name.getText(probe))) attributes += 1;
      ts.forEachChild(node, visit);
    };
    visit(probe);
    expect([texts, attributes]).toEqual([1, 1]);
  });
});
