// Crash-recovery loop (ARCHITECTURE.md 1.4: at most 500 ms of work lost on a crash).
//
// Each run starts the real desktop app on a shared throwaway data directory, lets it edit a new
// board for a random while, kills the whole process tree hard (taskkill /F /T), then starts the app
// again to open every board in the library and report what each recovered to. A run passes when
// every board opens cleanly, the board that was being edited holds a prefix of the edit sequence,
// and the work lost is within the budget.
//
//   node scripts/kill-loop.mjs [--runs 20] [--budget-ms 500] [--seed 1] [--interval-ms 10]
//        [--compact-after 150] [--min-ms 1500] [--max-ms 4500] [--keep]
//
// Exit status 0 when every run passes. The script builds the debug binary and starts the dev
// server itself.
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildApp,
  ensureDevServer,
  judgeRecovery,
  killTree,
  launchApp,
  log,
  prepareDataDir,
  seededRandom,
  sleep,
} from './desktop-harness.mjs';

function option(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  if (at < 0) return fallback;
  const value = Number(process.argv[at + 1]);
  if (!Number.isFinite(value)) throw new Error(`--${name} needs a number`);
  return value;
}

const runs = option('runs', 20);
const budgetMs = option('budget-ms', 500);
const seed = option('seed', 1);
const intervalMs = option('interval-ms', 10);
const compactAfterOps = option('compact-after', 150);
const minMs = option('min-ms', 1500);
const maxMs = option('max-ms', 4500);
const keep = process.argv.includes('--keep');
const startTimeout = 90_000;

const random = seededRandom(seed);
const dataDir = mkdtempSync(path.join(os.tmpdir(), 'dvizh-kill-loop-'));
const exe = buildApp();
const stopServer = await ensureDevServer();
log(`kill-loop: ${runs} runs, budget ${budgetMs} ms, seed ${seed}, data dir ${dataDir}`);

async function runOnce(run) {
  // 1. Edit, then kill.
  prepareDataDir(dataDir, { role: 'edit', run, intervalMs, compactAfterOps });
  const editor = launchApp({ exe, dataDir });
  let boardId;
  let runFor;
  let killRequestedAt;
  let exitAt;
  try {
    const ready = await editor.waitFor((f) => f.tag === 'READY', startTimeout);
    boardId = ready.fields.id;
    runFor = Math.round(minMs + random() * (maxMs - minMs));
    await sleep(runFor);
    killRequestedAt = Date.now();
  } finally {
    killTree(editor.child);
    exitAt = await editor.exited;
  }
  const lastEdit = [...editor.reports].reverse().find((r) => r.fields.tag === 'EDIT');
  await sleep(1000); // Let WebView2 helper processes release the profile.

  // 2. Reopen everything.
  prepareDataDir(dataDir, { role: 'verify' });
  const verifier = launchApp({ exe, dataDir });
  let done;
  try {
    done = await verifier.waitFor((f) => f.tag === 'VERIFY-DONE', startTimeout);
  } finally {
    killTree(verifier.child);
    await verifier.exited;
    await sleep(500);
  }
  const verified = verifier.reports.map((r) => r.fields).filter((f) => f.tag === 'VERIFY');
  const failed = verifier.reports.filter((r) => r.fields.tag === 'VERIFY-FAILED');
  const mine = verified.find((f) => f.id === boardId);
  const problems = [];
  if (Number(done.fields.boards) !== run) {
    problems.push(`${done.fields.boards} boards, expected ${run}`);
  }
  if (done.fields.opened !== done.fields.boards) {
    problems.push(`only ${done.fields.opened} of ${done.fields.boards} boards opened`);
  }
  for (const f of failed) problems.push(f.text);
  for (const f of verified) {
    if (f.valid !== 'true' || f.readOnly !== 'false' || f.issues !== '0') {
      problems.push(`board ${f.id} opened with problems: ${JSON.stringify(f)}`);
    }
  }
  let lostMs = null;
  let persistedEdit = null;
  if (mine === undefined) {
    problems.push(`the board ${boardId} is missing`);
  } else {
    const judged = judgeRecovery({ fields: mine, exitAt, budgetMs });
    lostMs = judged.lostMs;
    persistedEdit = judged.n;
    problems.push(...judged.problems);
  }
  return {
    ok: problems.length === 0,
    detail: problems.join('; '),
    ranMs: runFor,
    lastReportedEdit: lastEdit === undefined ? null : Number(lastEdit.fields.n),
    persistedEdit,
    lostMs,
    killLagMs: exitAt - killRequestedAt,
    boards: Number(done.fields.boards),
  };
}

const results = [];
try {
  for (let run = 1; run <= runs; run += 1) {
    let result;
    try {
      result = await runOnce(run);
    } catch (error) {
      result = { ok: false, detail: String(error instanceof Error ? error.message : error) };
    }
    results.push(result);
    log(
      `run ${String(run).padStart(2)}: ${result.ok ? 'PASS' : 'FAIL'}` +
        (result.ranMs === undefined
          ? ''
          : ` ran=${result.ranMs}ms persisted-edit=${result.persistedEdit}` +
            ` (last reported ${result.lastReportedEdit}) lost<=${result.lostMs}ms` +
            ` kill-lag=${result.killLagMs}ms boards=${result.boards}`) +
        (result.detail === '' ? '' : ` :: ${result.detail}`),
    );
  }
} finally {
  stopServer();
  if (!keep) rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
}

const passed = results.filter((r) => r.ok).length;
const losses = results.map((r) => r.lostMs).filter((v) => v !== null && v !== undefined);
log(
  `kill-loop: ${passed}/${runs} passed` +
    (losses.length === 0
      ? ''
      : `; lost work (upper bound) max ${Math.max(...losses)} ms, mean ${Math.round(
          losses.reduce((a, b) => a + b, 0) / losses.length,
        )} ms, min ${Math.min(...losses)} ms`),
);
process.exit(passed === runs ? 0 : 1);
