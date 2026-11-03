// Drives the real desktop app (debug build) for the S4 spike and the kill-loop.
//
// The app is the debug binary that `cargo build` produces, pointed at the Vite dev server on port
// 1420 (what `pnpm dev:desktop` does, minus the CLI wrapper, so the process can be killed hard).
// A job is passed through the preferences file of a throwaway data directory (`DVIZH_DATA_DIR`):
// `apps/desktop/src/dev-harness.ts` reads `devHarness` from it and reports back through the
// debug-only `dev_report` command, which the shell writes to stdout as `[smoke] <line>`.
//
// This is developer tooling. Its output is diagnostics, not user-facing text.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = path.join(repoRoot, 'apps', 'desktop', 'src-tauri', 'Cargo.toml');
export const devPort = 1420;

// --- Pure helpers (unit tested) ------------------------------------------------------------

const ANSI = new RegExp(String.fromCharCode(27) + '\\[[0-9;]*m', 'g');

/** The text after `[smoke] ` in one line of the app's stdout, or `null` for any other line. */
export function parseReportLine(raw) {
  const line = raw.replace(ANSI, '').trimEnd();
  const at = line.indexOf('[smoke] ');
  return at < 0 ? null : line.slice(at + '[smoke] '.length);
}

/** `"VERIFY id=x n=5"` becomes `{ tag: 'VERIFY', id: 'x', n: '5' }`. */
export function parseFields(text) {
  const [tag = '', ...rest] = text.split(' ');
  const fields = { tag };
  for (const part of rest) {
    const eq = part.indexOf('=');
    if (eq > 0) fields[part.slice(0, eq)] = part.slice(eq + 1);
  }
  return fields;
}

/** The page numbers a recovered board may show for its last persisted edit `n` (see `dev-harness.ts`). */
export function allowedPageCounts(n) {
  // The edit loop renames the page on every tick `n` and adds a page on every 150th tick, after the
  // rename. A persisted prefix that ends at rename `n` holds the adds of ticks below `n`, and maybe
  // the add of tick `n` itself.
  return [1 + Math.floor((n - 1) / 150), 1 + Math.floor(n / 150)];
}

/**
 * Judges one recovered board. `exitAt` is when the killed process was seen to be gone, so
 * `exitAt - t` over-counts the lost work: it is an upper bound.
 */
export function judgeRecovery({ fields, exitAt, budgetMs }) {
  const problems = [];
  if (fields.valid !== 'true') problems.push('the board is not valid');
  if (fields.readOnly !== 'false') problems.push('the board opened read-only');
  if (fields.issues !== '0') problems.push(`load issues: ${fields.issues}`);
  const n = Number(fields.n);
  const t = Number(fields.t);
  let lostMs = null;
  if (!Number.isInteger(n) || !Number.isInteger(t)) {
    problems.push('no edit survived');
  } else {
    lostMs = exitAt - t;
    if (lostMs > budgetMs) problems.push(`lost ${lostMs} ms of work (budget ${budgetMs} ms)`);
    const pages = Number(fields.pages);
    if (!allowedPageCounts(n).includes(pages)) {
      problems.push(`${pages} pages after edit ${n}: not a prefix of the edit sequence`);
    }
  }
  return { ok: problems.length === 0, problems, lostMs, n: Number.isInteger(n) ? n : null };
}

/** A small deterministic generator, so a run can be repeated from its seed. */
export function seededRandom(seed) {
  let state = seed >>> 0 || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

// --- Process plumbing ----------------------------------------------------------------------

export function log(message) {
  process.stdout.write(`${message}\n`);
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function portOpen(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

/** Kills a process and everything it started (WebView2 children included). */
export function killTree(child) {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    child.kill('SIGKILL');
  }
}

/** Builds the debug desktop binary and returns its path. */
export function buildApp() {
  const result = spawnSync(
    'cargo',
    ['build', '--manifest-path', manifest, '--message-format=short'],
    {
      cwd: repoRoot,
      stdio: 'inherit',
    },
  );
  if (result.status !== 0) throw new Error('cargo build failed');
  return path.join(
    repoRoot,
    'target',
    'debug',
    process.platform === 'win32' ? 'dvizh-board.exe' : 'dvizh-board',
  );
}

/** Makes sure the Vite dev server is up. Returns a function that stops it if this call started it. */
export async function ensureDevServer() {
  if (await portOpen(devPort)) return () => undefined;
  const child = spawn('pnpm --filter @dvizh/desktop dev', {
    cwd: repoRoot,
    shell: true,
    stdio: 'ignore',
  });
  for (let waited = 0; waited < 60_000; waited += 250) {
    if (await portOpen(devPort)) return () => killTree(child);
    await sleep(250);
  }
  killTree(child);
  throw new Error(`the dev server did not come up on port ${devPort}`);
}

/** Creates `dir` and writes the preferences file that tells the app which job to run. */
export function prepareDataDir(dir, job) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'settings.bin'), JSON.stringify({ devHarness: job }));
}

/**
 * Starts the app. `waitFor(predicate, timeoutMs)` resolves with the first report whose parsed
 * fields satisfy `predicate`, whether it arrived before or after the call.
 */
export function launchApp({ exe, dataDir }) {
  const child = spawn(exe, [], {
    cwd: repoRoot,
    env: { ...process.env, DVIZH_DATA_DIR: dataDir },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const reports = [];
  const waiters = new Set();
  let exitedAt = null;
  const exited = new Promise((resolve) => {
    child.once('exit', () => {
      exitedAt = Date.now();
      for (const waiter of waiters) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error('the app exited'));
      }
      waiters.clear();
      resolve(exitedAt);
    });
  });
  const take = (chunk) => {
    take.buffer += chunk.toString('utf8');
    const lines = take.buffer.split(/\r?\n/);
    take.buffer = lines.pop() ?? '';
    for (const raw of lines) {
      const text = parseReportLine(raw);
      if (text === null) continue;
      const fields = parseFields(text);
      reports.push({ text, fields });
      for (const waiter of [...waiters]) {
        if (waiter.predicate(fields)) {
          waiters.delete(waiter);
          clearTimeout(waiter.timer);
          waiter.resolve({ text, fields });
        }
      }
    }
  };
  take.buffer = '';
  child.stdout.on('data', take);
  child.stderr.on('data', take);
  const waitFor = (predicate, timeoutMs) => {
    const seen = reports.find((r) => predicate(r.fields));
    if (seen !== undefined) return Promise.resolve(seen);
    if (exitedAt !== null) return Promise.reject(new Error('the app exited'));
    return new Promise((resolve, reject) => {
      const waiter = { predicate, resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        waiters.delete(waiter);
        reject(new Error(`timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      waiters.add(waiter);
    });
  };
  return { child, reports, waitFor, exited, exitTime: () => exitedAt };
}
