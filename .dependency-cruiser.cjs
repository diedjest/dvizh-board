'use strict';
/**
 * Boundary enforcement for ARCHITECTURE.md §5.1. Every rule there is encoded below.
 * The package table and the rule 4 restrictions live in `scripts/package-contract.cjs`
 * so that this file, the contract check, and the generators cannot drift apart.
 *
 *   Rule 1  dependencies point only downward     -> layering-<pkg> rules (+ no-circular)
 *   Rule 2  pure packages have no DOM            -> tsconfig (checked by scripts/check-contract.cjs)
 *   Rule 3  @tauri-apps (any subpackage) only in platform-tauri, platform-web, apps -> restricted-imports rules
 *   Rule 4  three/MathJax/Pyodide/react/mathlive  -> restricted-imports rules
 *   Rule 5  one src/index.ts, no deep imports     -> no-deep-imports
 *   Rule 6  ui never writes to DocStore           -> ui may not depend on `store` (layering-ui)
 *   Rule 7  same-layer services do not import     -> layering-<pkg> (the table has no sibling edges)
 */
const { packages, restrictedImports } = require('./scripts/package-contract.cjs');

const sources = '^(packages|apps)/[^/]+/(src|test)/|^e2e/';

const layering = Object.entries(packages).map(([name, { deps }]) => ({
  name: `layering-${name}`,
  comment:
    `§5.1 rule 1/7: @dvizh/${name} may import only ` +
    (deps.length > 0 ? deps.map((d) => `@dvizh/${d}`).join(', ') : 'no other workspace package') +
    '.',
  severity: 'error',
  from: { path: `^packages/${name}/` },
  to: {
    path: '^packages/[^/]+/',
    pathNot: `^packages/(${[name, ...deps].join('|')})/`,
  },
}));

const restricted = restrictedImports.map(({ name, module, allowedFrom, comment }) => ({
  name,
  comment,
  severity: 'error',
  from: { path: sources, pathNot: allowedFrom },
  to: { path: `(^|node_modules/)${module}(/|$)` },
}));

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    ...layering,
    ...restricted,
    {
      name: 'no-deep-imports',
      comment:
        '§5.1 rule 5: each package exports one src/index.ts. Import `@dvizh/<pkg>`, not its internals.',
      severity: 'error',
      from: { path: '^packages/([^/]+)/' },
      to: {
        path: '^packages/[^/]+/',
        pathNot: ['^packages/$1/', '^packages/[^/]+/src/index[.]ts$'],
      },
    },
    {
      name: 'no-deep-imports-from-apps',
      comment: '§5.1 rule 5: apps import packages only through `@dvizh/<pkg>` (src/index.ts).',
      severity: 'error',
      from: { path: '^(apps|e2e)/' },
      to: { path: '^packages/[^/]+/', pathNot: ['^packages/[^/]+/src/index[.]ts$'] },
    },
    {
      name: 'no-deep-imports-within-apps',
      comment: '§5.1 rule 5 for apps: an app must not reach into another app.',
      severity: 'error',
      from: { path: '^apps/([^/]+)/' },
      to: { path: '^apps/', pathNot: '^apps/$1/' },
    },
    {
      name: 'packages-never-import-apps',
      comment: '§4.1: apps are composition roots at the top of the stack.',
      severity: 'error',
      from: { path: '^packages/' },
      to: { path: '^apps/' },
    },
    {
      name: 'no-circular',
      comment: '§5.1 rule 1: dependencies point only downward, so cycles are impossible.',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'not-to-unresolvable',
      comment: 'An import that cannot be resolved is either undeclared or a typo.',
      severity: 'error',
      from: {},
      to: { couldNotResolve: true },
    },
    {
      name: 'no-non-package-json',
      comment:
        'Import only dependencies declared in the importing package.json. ' +
        'Tests may use the root devDependencies (vitest, fast-check).',
      severity: 'error',
      from: { pathNot: '^(packages|apps)/[^/]+/test/|^e2e/' },
      to: { dependencyTypes: ['npm-no-pkg', 'npm-unknown'] },
    },
    {
      name: 'not-to-dev-dep',
      comment:
        'Production source must not import a devDependency (ambient `.d.ts` references such as vite/client are exempt).',
      severity: 'error',
      from: { path: '^(packages|apps)/[^/]+/src/', pathNot: '\\.d\\.ts$' },
      to: { dependencyTypes: ['npm-dev'] },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: true,
    combinedDependencies: false,
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'require', 'node', 'default', 'types'],
      mainFields: ['module', 'main', 'types'],
    },
    reporterOptions: {
      text: { highlightFocused: true },
    },
  },
};
