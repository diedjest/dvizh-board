/**
 * Self-test for `.dependency-cruiser.cjs`: proves that every ARCHITECTURE.md §5.1 rule fires
 * on a violation and stays quiet on a legal import. It builds synthetic workspace trees in a
 * temp directory and runs the real config against them, so it never touches the real workspace.
 */
import { cruise, type IConfiguration } from 'dependency-cruiser';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const config = require('../.dependency-cruiser.cjs') as IConfiguration;
const { packages, restrictedImports } = require('./package-contract.cjs') as {
  packages: Record<string, { env: string; deps: string[] }>;
  restrictedImports: { name: string; allowedFrom: string[] }[];
};

type Tree = Record<string, string>;

let sandboxRoot = '';
beforeAll(() => {
  sandboxRoot = mkdtempSync(join(tmpdir(), 'dvizh-boundaries-'));
});
afterAll(() => {
  rmSync(sandboxRoot, { recursive: true, force: true });
});

let counter = 0;

/** Writes `tree` into a fresh directory, cruises it with the real config, returns violations. */
async function violationsOf(tree: Tree): Promise<{ rule: string; from: string; to: string }[]> {
  const base = join(sandboxRoot, `case-${counter++}`);
  for (const [file, content] of Object.entries(tree)) {
    const target = join(base, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  const roots = ['packages', 'apps', 'e2e'].filter((dir) => existsSync(join(base, dir)));
  const result = await cruise(roots, {
    ...config.options,
    ruleSet: config,
    validate: true,
    baseDir: base,
  });
  const output = result.output;
  if (typeof output === 'string') throw new Error('expected a cruise result object');
  return output.summary.violations.map((v) => ({
    rule: v.rule.name,
    from: v.from.replaceAll('\\', '/'),
    to: v.to.replaceAll('\\', '/'),
  }));
}

const indexOf = (): string => 'export const x = 1;\n';

describe('rule 1 and 7: layering follows the §5.1 table exactly', () => {
  it('flags every import that the table does not allow and no import that it allows', async () => {
    const names = Object.keys(packages);
    const tree: Tree = {};
    const expected: string[] = [];
    for (const from of names) {
      tree[`packages/${from}/src/index.ts`] = indexOf();
      for (const to of names) {
        if (to === from) continue;
        tree[`packages/${from}/src/to-${to}.ts`] = `import '../../${to}/src/index';\n`;
        if (!packages[from]!.deps.includes(to)) {
          expected.push(
            `layering-${from}: packages/${from}/src/to-${to}.ts -> packages/${to}/src/index.ts`,
          );
        }
      }
    }
    const found = (await violationsOf(tree))
      .filter((v) => v.rule.startsWith('layering-'))
      .map((v) => `${v.rule}: ${v.from} -> ${v.to}`);
    expect(found.sort()).toEqual(expected.sort());
    expect(expected.length).toBeGreaterThan(300);
  });

  it('flags the two examples from the milestone: schema -> render and ui -> store', async () => {
    const found = await violationsOf({
      'packages/schema/src/index.ts': "import '../../render/src/index';\n",
      'packages/render/src/index.ts': indexOf(),
      'packages/ui/src/index.ts': "import '../../store/src/index';\n",
      'packages/store/src/index.ts': indexOf(),
    });
    expect(found.map((v) => v.rule).sort()).toEqual(['layering-schema', 'layering-ui']);
  });

  it('flags a cycle', async () => {
    const found = await violationsOf({
      'packages/units/src/a.ts': "import './b';\nexport const a = 1;\n",
      'packages/units/src/b.ts': "import './a';\nexport const b = 1;\n",
    });
    expect(found.some((v) => v.rule === 'no-circular')).toBe(true);
  });
});

describe('rule 5: one src/index.ts, no deep imports', () => {
  it('flags a package reaching into another package internals, but not its own', async () => {
    const found = await violationsOf({
      'packages/graph/src/index.ts':
        "import './own-internal';\nimport '../../store/src/internal';\n",
      'packages/graph/src/own-internal.ts': indexOf(),
      'packages/store/src/index.ts': indexOf(),
      'packages/store/src/internal.ts': indexOf(),
    });
    expect(found.filter((v) => v.rule === 'no-deep-imports')).toEqual([
      {
        rule: 'no-deep-imports',
        from: 'packages/graph/src/index.ts',
        to: 'packages/store/src/internal.ts',
      },
    ]);
  });

  it('flags an app reaching into a package, and an app reaching into another app', async () => {
    const found = await violationsOf({
      'apps/web/src/main.ts':
        "import '../../../packages/ui/src/mount';\nimport '../../desktop/src/main';\n",
      'apps/desktop/src/main.ts': indexOf(),
      'packages/ui/src/index.ts': indexOf(),
      'packages/ui/src/mount.ts': indexOf(),
    });
    const rules = found.map((v) => v.rule).sort();
    expect(rules).toContain('no-deep-imports-from-apps');
    expect(rules).toContain('no-deep-imports-within-apps');
  });

  it('allows an app to import a package through its index', async () => {
    const found = await violationsOf({
      'apps/web/src/main.ts': "import '../../../packages/ui/src/index';\n",
      'packages/ui/src/index.ts': indexOf(),
    });
    expect(found.filter((v) => v.rule.startsWith('no-deep-imports'))).toEqual([]);
  });

  it('flags a package importing an app', async () => {
    const found = await violationsOf({
      'packages/ui/src/index.ts': "import '../../../apps/web/src/main';\n",
      'apps/web/src/main.ts': indexOf(),
    });
    expect(found.some((v) => v.rule === 'packages-never-import-apps')).toBe(true);
  });
});

describe('rules 3 and 4: restricted third-party imports', () => {
  /** Each restricted module with the bare specifiers that must be covered. */
  const modules: Record<string, { files: Tree; specifiers: string[] }> = {
    'only-platform-and-apps-import-tauri': {
      files: {
        'node_modules/@tauri-apps/api/package.json': '{"name":"@tauri-apps/api","main":"index.js"}',
        'node_modules/@tauri-apps/api/index.js': '',
        'node_modules/@tauri-apps/api/core.js': '',
      },
      specifiers: ['@tauri-apps/api', '@tauri-apps/api/core'],
    },
    'only-render3d-imports-three': {
      files: {
        'node_modules/three/package.json': '{"name":"three","main":"index.js"}',
        'node_modules/three/index.js': '',
      },
      specifiers: ['three'],
    },
    'only-tex-imports-mathjax': {
      files: {
        'node_modules/@mathjax/src/package.json': '{"name":"@mathjax/src","main":"index.js"}',
        'node_modules/@mathjax/src/index.js': '',
        'node_modules/mathjax-full/package.json': '{"name":"mathjax-full","main":"index.js"}',
        'node_modules/mathjax-full/index.js': '',
      },
      specifiers: ['@mathjax/src', 'mathjax-full'],
    },
    'only-cas-imports-pyodide': {
      files: {
        'node_modules/pyodide/package.json': '{"name":"pyodide","main":"index.js"}',
        'node_modules/pyodide/index.js': '',
      },
      specifiers: ['pyodide'],
    },
    'only-ui-imports-react': {
      files: {
        'node_modules/react/package.json': '{"name":"react","main":"index.js"}',
        'node_modules/react/index.js': '',
        'node_modules/react/jsx-runtime.js': '',
        'node_modules/react-dom/package.json': '{"name":"react-dom","main":"index.js"}',
        'node_modules/react-dom/index.js': '',
        'node_modules/react-dom/client.js': '',
      },
      specifiers: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'],
    },
    'only-ui-imports-mathlive': {
      files: {
        'node_modules/mathlive/package.json': '{"name":"mathlive","main":"index.js"}',
        'node_modules/mathlive/index.js': '',
      },
      specifiers: ['mathlive'],
    },
  };

  /** Concrete example files for each `allowedFrom` pattern and some that are never allowed. */
  const allowedExamples: Record<string, string[]> = {
    'only-platform-and-apps-import-tauri': [
      'packages/platform-tauri/src/a.ts',
      'packages/platform-web/src/a.ts',
      'apps/desktop/src/a.ts',
      'apps/web/src/a.ts',
    ],
    'only-render3d-imports-three': ['packages/render3d/src/a.ts'],
    'only-tex-imports-mathjax': ['packages/tex/src/a.ts'],
    'only-cas-imports-pyodide': ['packages/cas/src/a.ts'],
    'only-ui-imports-react': ['packages/ui/src/a.ts'],
    'only-ui-imports-mathlive': ['packages/ui/src/a.ts'],
  };
  const forbiddenExamples = [
    'packages/schema/src/a.ts',
    'packages/render/src/a.ts',
    'packages/engine/src/a.ts',
    'packages/platform/src/a.ts',
    'e2e/a.ts',
  ];

  it('has an example for every rule in the contract', () => {
    expect(Object.keys(modules).sort()).toEqual(restrictedImports.map((r) => r.name).sort());
    expect(Object.keys(allowedExamples).sort()).toEqual(
      restrictedImports.map((r) => r.name).sort(),
    );
  });

  for (const rule of Object.keys(modules)) {
    it(`${rule}: fires outside the allowed packages and only there`, async () => {
      const { files, specifiers } = modules[rule]!;
      const allowed = allowedExamples[rule]!;
      // Rules that allow apps/* also allow every app file; others do not.
      const forbidden = forbiddenExamples.concat(
        rule === 'only-platform-and-apps-import-tauri'
          ? []
          : ['apps/web/src/a.ts', 'apps/desktop/src/a.ts'],
      );
      const tree: Tree = { ...files };
      // Value imports and type-only imports must both be caught (tsPreCompilationDeps).
      const body = specifiers
        .map((s, i) => (i % 2 === 0 ? `import '${s}';\n` : `import type {} from '${s}';\n`))
        .join('');
      for (const file of [...allowed, ...forbidden]) tree[file] = body;

      const found = (await violationsOf(tree)).filter((v) => v.rule === rule);
      const firing = new Set(found.map((v) => v.from));
      for (const file of forbidden)
        expect(firing.has(file), `${rule} should fire in ${file}`).toBe(true);
      for (const file of allowed)
        expect(firing.has(file), `${rule} must not fire in ${file}`).toBe(false);
    });
  }

  it('also catches a restricted module that is imported without being installed', async () => {
    const found = await violationsOf({ 'packages/ui/src/index.ts': "import 'three';\n" });
    expect(found.map((v) => v.rule)).toContain('only-render3d-imports-three');
    expect(found.map((v) => v.rule)).toContain('not-to-unresolvable');
  });
});

describe('hygiene rules', () => {
  it('flags an import that cannot be resolved', async () => {
    const found = await violationsOf({
      'packages/units/src/index.ts': "import 'does-not-exist';\n",
    });
    expect(found.map((v) => v.rule)).toContain('not-to-unresolvable');
  });
});
