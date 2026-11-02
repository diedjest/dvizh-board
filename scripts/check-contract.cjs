'use strict';
/**
 * Verifies that the workspace matches ARCHITECTURE.md §5.1 (see scripts/package-contract.cjs):
 *   - exactly the contracted packages exist under packages/
 *   - each package.json declares only the workspace dependencies the table allows
 *   - each package exports only "." -> ./src/index.ts (no deep imports)
 *   - each tsconfig is strict, has noUncheckedIndexedAccess, and has the right `lib`:
 *     pure and dom-free packages must not include DOM or WebWorker, workers must not include DOM
 */
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const { packages } = require('./package-contract.cjs');

const root = path.resolve(__dirname, '..');
const errors = [];
const fail = (message) => errors.push(message);

const onDisk = fs
  .readdirSync(path.join(root, 'packages'), { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .sort();
const contracted = Object.keys(packages).sort();
for (const name of contracted)
  if (!onDisk.includes(name)) fail(`packages/${name} is in the contract but missing on disk`);
for (const name of onDisk)
  if (!contracted.includes(name)) fail(`packages/${name} exists but is not in the §5.1 contract`);

function libNames(options) {
  return (options.lib ?? []).map((file) => path.basename(file).toLowerCase());
}

for (const [name, { env, deps }] of Object.entries(packages)) {
  const dir = path.join(root, 'packages', name);
  if (!fs.existsSync(dir)) continue;

  const pkgFile = path.join(dir, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
  if (pkg.name !== `@dvizh/${name}`) fail(`${name}: package name is ${pkg.name}`);
  const exportsMap = JSON.stringify(pkg.exports);
  if (exportsMap !== JSON.stringify({ '.': './src/index.ts' }))
    fail(`${name}: exports must be exactly { ".": "./src/index.ts" }`);
  if (!fs.existsSync(path.join(dir, 'src', 'index.ts'))) fail(`${name}: src/index.ts is missing`);

  const declared = Object.keys({
    ...pkg.dependencies,
    ...pkg.devDependencies,
    ...pkg.peerDependencies,
  })
    .filter((d) => d.startsWith('@dvizh/'))
    .map((d) => d.slice('@dvizh/'.length));
  for (const dep of declared) {
    if (!deps.includes(dep)) fail(`${name}: depends on @dvizh/${dep}, which §5.1 does not allow`);
  }

  const configPath = path.join(dir, 'tsconfig.json');
  const read = ts.readConfigFile(configPath, ts.sys.readFile);
  if (read.error) {
    fail(`${name}: cannot read tsconfig.json`);
    continue;
  }
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, dir);
  const options = parsed.options;
  if (options.strict !== true) fail(`${name}: tsconfig must enable strict`);
  if (options.noUncheckedIndexedAccess !== true)
    fail(`${name}: tsconfig must enable noUncheckedIndexedAccess`);
  const libs = libNames(options);
  const has = (needle) => libs.some((l) => l.startsWith(`lib.${needle}`));
  if (env === 'pure' || env === 'dom-free') {
    if (has('dom') || has('webworker'))
      fail(
        `${name}: pure package tsconfig must exclude the DOM and WebWorker libs (found ${libs.join(', ')})`,
      );
  } else if (env === 'worker') {
    if (has('dom'))
      fail(`${name}: worker package tsconfig must exclude the DOM lib (found ${libs.join(', ')})`);
  }
}

if (errors.length > 0) {
  console.error(`check-contract: ${errors.length} problem(s)\n - ${errors.join('\n - ')}`);
  process.exit(1);
}
console.log(`check-contract: ${contracted.length} packages match ARCHITECTURE.md §5.1`);
