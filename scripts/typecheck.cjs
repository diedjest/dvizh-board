'use strict';
/**
 * Type-checks the root project, every package, and every app with `tsc --noEmit`.
 * Projects run in parallel; the process exits non-zero if any of them fails.
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const tsc = require.resolve('typescript/bin/tsc', { paths: [root] });

function projects() {
  const found = [root];
  for (const group of ['packages', 'apps']) {
    const dir = path.join(root, group);
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const project = path.join(dir, entry.name);
      if (entry.isDirectory() && fs.existsSync(path.join(project, 'tsconfig.json'))) {
        found.push(project);
      }
    }
  }
  return found;
}

function run(project) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [tsc, '-p', 'tsconfig.json', '--noEmit', '--pretty', 'false'],
      {
        cwd: project,
      },
    );
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    child.on('close', (code) => resolve({ project, code, output }));
  });
}

async function main() {
  const list = projects();
  const results = await Promise.all(list.map(run));
  let failed = 0;
  for (const { project, code, output } of results) {
    const label = path.relative(root, project) || '.';
    if (code !== 0) {
      failed += 1;
      console.error(`typecheck FAILED: ${label}\n${output.trim()}\n`);
    }
  }
  if (failed > 0) {
    console.error(`typecheck: ${failed} of ${list.length} projects failed`);
    process.exit(1);
  }
  console.log(`typecheck: ${list.length} projects OK`);
}

main();
