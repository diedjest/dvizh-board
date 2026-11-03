// Create, edit, close, reopen, rename and delete a board in the real desktop app, on a throwaway
// data directory. Exit status 0 when the app reports `ROUNDTRIP ok=true`.
//
//   node scripts/desktop-roundtrip.mjs
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildApp,
  ensureDevServer,
  killTree,
  launchApp,
  log,
  prepareDataDir,
} from './desktop-harness.mjs';

const dataDir = mkdtempSync(path.join(os.tmpdir(), 'dvizh-roundtrip-'));
const exe = buildApp();
const stopServer = await ensureDevServer();
let code;
try {
  prepareDataDir(dataDir, { role: 'roundtrip' });
  const app = launchApp({ exe, dataDir });
  try {
    const result = await app.waitFor(
      (f) => f.tag === 'ROUNDTRIP' || f.tag === 'HARNESS-FAILED',
      90_000,
    );
    log(`desktop roundtrip: ${result.text}`);
    code = result.fields.ok === 'true' ? 0 : 1;
  } finally {
    killTree(app.child);
    await app.exited;
  }
} finally {
  stopServer();
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
process.exit(code);
