// Spike S4 (ARCHITECTURE.md 23.1): is raw IPC throughput adequate for a 50 MB snapshot?
//
// Runs the `s4` job of `apps/desktop/src/dev-harness.ts` inside the real desktop app: a snapshot of
// random bytes goes in through `writeSnapshot`, comes back through `loadState`, and its SHA-256 is
// compared. Prints one line per round and a summary.
//
//   node scripts/spike-s4.mjs [--size-mb 50] [--repeat 5]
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

function option(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? fallback : Number(process.argv[at + 1]);
}

const sizeMb = option('size-mb', 50);
const repeat = option('repeat', 5);
const dataDir = mkdtempSync(path.join(os.tmpdir(), 'dvizh-s4-'));
const exe = buildApp();
const stopServer = await ensureDevServer();
let code = 1;
try {
  prepareDataDir(dataDir, { role: 's4', sizeMb, repeat });
  const app = launchApp({ exe, dataDir });
  try {
    await app.waitFor((f) => f.tag === 'S4-DONE' || f.tag === 'HARNESS-FAILED', 300_000);
  } finally {
    killTree(app.child);
    await app.exited;
  }
  const rounds = app.reports.map((r) => r.fields).filter((f) => f.tag === 'S4');
  for (const r of rounds) {
    log(
      `S4 round ${r.round}: ${r.sizeMb} MB up ${r.upMs} ms (${r.upMBps} MB/s), ` +
        `down ${r.downMs} ms (${r.downMBps} MB/s), page blocked at most ` +
        `${r.upBlockedMs} ms (up) / ${r.downBlockedMs} ms (down), intact=${r.intact}`,
    );
  }
  const mean = (key) => rounds.reduce((sum, r) => sum + Number(r[key]), 0) / rounds.length;
  if (rounds.length === repeat) {
    const intact = rounds.every((r) => r.intact === 'true');
    log(
      `S4 summary over ${rounds.length} rounds: up mean ${mean('upMs').toFixed(0)} ms ` +
        `(${mean('upMBps').toFixed(1)} MB/s), down mean ${mean('downMs').toFixed(0)} ms ` +
        `(${mean('downMBps').toFixed(1)} MB/s), all intact=${intact}`,
    );
    code = intact ? 0 : 1;
  } else {
    log(`S4 incomplete: ${rounds.length} of ${repeat} rounds reported`);
  }
} finally {
  stopServer();
  rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}
process.exit(code);
