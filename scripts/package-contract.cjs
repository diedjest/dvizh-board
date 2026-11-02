'use strict';
/**
 * ARCHITECTURE.md §5.1 package contract, in machine-readable form.
 *
 * This is the single source of truth for:
 *   - `.dependency-cruiser.cjs`   (layering and import-restriction rules)
 *   - `scripts/check-contract.cjs` (package.json and tsconfig consistency)
 *
 * Environments (the "Browser APIs?" column and rule 2):
 *   - pure:    plain Node, no DOM. tsconfig lib excludes DOM and WebWorker.
 *   - worker:  runs inside Web Workers. tsconfig lib adds WebWorker, not DOM.
 *   - dom-free: not in rule 2's list, but the table says "No" browser APIs
 *               (port interfaces only). Treated like pure for tsconfig.
 *   - browser: may use DOM.
 */

/** @typedef {'pure' | 'worker' | 'dom-free' | 'browser'} Env */

/** @type {Record<string, { env: Env, deps: string[] }>} */
const packages = {
  units: { env: 'pure', deps: [] },
  schema: { env: 'pure', deps: ['units'] },
  expr: { env: 'pure', deps: ['units'] },
  geom2d: { env: 'pure', deps: [] },
  geom3d: { env: 'pure', deps: [] },
  draw: { env: 'pure', deps: ['geom2d'] },
  store: { env: 'pure', deps: ['schema'] },
  plot: { env: 'worker', deps: ['expr'] },
  graph: {
    env: 'pure',
    deps: ['schema', 'store', 'expr', 'geom2d', 'geom3d', 'draw', 'units'],
  },
  cas: { env: 'worker', deps: ['expr', 'platform'] },
  tex: { env: 'worker', deps: ['draw', 'platform'] },
  ink: { env: 'pure', deps: ['geom2d', 'draw'] },
  render: {
    env: 'browser',
    deps: ['schema', 'store', 'graph', 'geom2d', 'geom3d', 'draw', 'ink', 'tex'],
  },
  render3d: { env: 'browser', deps: ['graph', 'geom3d'] },
  snap: { env: 'pure', deps: ['graph', 'geom2d', 'schema', 'store'] },
  // "everything above except io, ui" (and not itself)
  engine: {
    env: 'browser',
    deps: [
      'units',
      'schema',
      'expr',
      'geom2d',
      'geom3d',
      'draw',
      'store',
      'plot',
      'graph',
      'cas',
      'tex',
      'ink',
      'render',
      'render3d',
      'snap',
      'platform',
    ],
  },
  io: { env: 'browser', deps: ['schema', 'store', 'render', 'tex', 'platform'] },
  platform: { env: 'dom-free', deps: ['schema'] },
  'platform-tauri': { env: 'browser', deps: ['platform'] },
  'platform-web': { env: 'browser', deps: ['platform'] },
  ui: { env: 'browser', deps: ['engine', 'io', 'cas', 'schema', 'expr', 'platform'] },
};

/**
 * Rule 4 (and rule 3): third-party modules that only certain packages may import.
 * `allowedFrom` entries are regex fragments matched against the importing file path.
 * `module` is a regex fragment matched against the bare module name.
 */
const restrictedImports = [
  {
    name: 'only-platform-and-apps-import-tauri',
    module: '@tauri-apps/[^/]+',
    allowedFrom: ['^packages/platform-(tauri|web)/', '^apps/'],
    comment: '§5.1 rule 3: only platform-* and apps/* may import @tauri-apps/*.',
  },
  {
    name: 'only-render3d-imports-three',
    module: 'three',
    allowedFrom: ['^packages/render3d/'],
    comment: '§5.1 rule 4: only render3d may import three.',
  },
  {
    name: 'only-tex-imports-mathjax',
    module: '(@mathjax/[^/]+|mathjax|mathjax-full)',
    allowedFrom: ['^packages/tex/'],
    comment: '§5.1 rule 4: only tex may import MathJax.',
  },
  {
    name: 'only-cas-imports-pyodide',
    module: 'pyodide',
    allowedFrom: ['^packages/cas/'],
    comment: '§5.1 rule 4: only cas may import Pyodide.',
  },
  {
    name: 'only-ui-imports-react',
    module: '(react|react-dom)',
    allowedFrom: ['^packages/ui/'],
    comment: '§5.1 rule 4: only ui may import react.',
  },
  {
    name: 'only-ui-imports-mathlive',
    module: 'mathlive',
    allowedFrom: ['^packages/ui/'],
    comment: '§5.1 rule 4: only ui may import mathlive.',
  },
];

const envs = {
  pure: Object.keys(packages).filter((p) => packages[p].env === 'pure'),
};

module.exports = { packages, restrictedImports, envs };
