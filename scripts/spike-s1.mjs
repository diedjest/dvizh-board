// Spike S1 (ARCHITECTURE.md 23.1): does `desynchronized: true` lower pen latency in WebView2 on this
// machine, and can wet ink hand off to L1 without flicker?
//
// Runs the `s1` job of `apps/desktop/src/dev-harness.ts` inside the real desktop app (debug build).
//
//   node scripts/spike-s1.mjs            the owner's run: opens the harness window for a real pen
//   node scripts/spike-s1.mjs --auto     a smoke run: synthetic strokes in both modes, then exit
//
// In the owner's run the window stays open until it is closed. Every time "Copy report" is pressed
// in the page the full report is printed here and saved under `target/spike-s1/`. Instructions:
// docs/spike-s1.md. This is developer tooling; its output is diagnostics, not user-facing text.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  buildApp,
  ensureDevServer,
  killTree,
  launchApp,
  log,
  prepareDataDir,
  repoRoot,
} from './desktop-harness.mjs';

/**
 * Puts the numbered parts of one `S1-REPORT-PART` report back together. Returns the parsed report,
 * or `null` while parts are missing or the text is not valid. Parts may arrive in any order.
 */
export function assembleReport(parts) {
  if (parts.length === 0) return null;
  const n = Number(parts[0].n);
  if (!Number.isInteger(n) || n < 1 || parts.length !== n) return null;
  const ordered = new Array(n);
  for (const part of parts) {
    const i = Number(part.i);
    if (!Number.isInteger(i) || i < 1 || i > n || ordered[i - 1] !== undefined) return null;
    ordered[i - 1] = part.data;
  }
  try {
    return JSON.parse(Buffer.from(ordered.join(''), 'base64').toString('utf8'));
  } catch {
    return null;
  }
}

/** One readable line per mode, for the terminal. */
export function summarizeMode(label, m) {
  const ms = (s) => (s === null ? 'no data' : `p50 ${s.p50} p95 ${s.p95} max ${s.max} (n ${s.n})`);
  return (
    `${label}: strokes ${m.strokes}, granted=${String(m.desynchronizedGranted)}, ` +
    `queue ms ${ms(m.queueMs)}, input->draw ms ${ms(m.inputToDrawMs)}, ` +
    `handoffs ok/split ${m.handoffs.ok}/${m.handoffs.split}, flicker marks ${m.flickerMarks.length}`
  );
}

/** The `S1-REPORT-PART` lines among `reports`, grouped by report id. */
function reportParts(reports) {
  const byId = new Map();
  for (const { fields } of reports) {
    if (fields.tag !== 'S1-REPORT-PART') continue;
    if (!byId.has(fields.id)) byId.set(fields.id, []);
    byId.get(fields.id).push(fields);
  }
  return byId;
}

async function main() {
  const auto = process.argv.includes('--auto');
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'dvizh-s1-'));
  const exe = buildApp();
  const stopServer = await ensureDevServer();
  let code;
  try {
    prepareDataDir(dataDir, { role: 's1', auto });
    const app = launchApp({ exe, dataDir });
    try {
      if (auto) {
        const done = await app.waitFor(
          (f) => f.tag === 'S1-AUTO-DONE' || f.tag === 'HARNESS-FAILED',
          120_000,
        );
        for (const r of app.reports) {
          if (r.fields.tag === 'S1-AUTO' || r.fields.tag === 'S1-AUTO-TOOLS') log(r.text);
        }
        log(`spike S1 auto: ${done.text}`);
        // The full reports travel as numbered parts; they must come back whole and readable.
        const whole = [...reportParts(app.reports)].map(([, parts]) => assembleReport(parts));
        const intact = whole.length >= 2 && whole.every((r) => r !== null && r.spike === 'S1');
        log(
          `spike S1 auto: ${whole.length} full report(s) reassembled from the log, intact=${intact}`,
        );
        code = done.fields.ok === 'true' && intact ? 0 : 1;
      } else {
        await app.waitFor((f) => f.tag === 'S1-READY' || f.tag === 'HARNESS-FAILED', 90_000);
        log(
          'Spike S1 is open in the desktop window. Follow docs/spike-s1.md. Close the window to end.',
        );
        const outDir = path.join(repoRoot, 'target', 'spike-s1');
        mkdirSync(outDir, { recursive: true });
        const seen = new Set();
        let saved = 0;
        const poll = setInterval(() => {
          for (const r of app.reports) {
            const f = r.fields;
            if ((f.tag === 'S1-FLICKER' || f.tag === 'S1-HANDOFF-SPLIT') && !seen.has(r)) {
              seen.add(r);
              log(r.text);
            }
          }
          for (const [id, parts] of reportParts(app.reports)) {
            if (seen.has(`report-${id}`)) continue;
            const report = assembleReport(parts);
            if (report === null) continue;
            seen.add(`report-${id}`);
            saved += 1;
            const file = path.join(
              outDir,
              `report-${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
            );
            writeFileSync(file, JSON.stringify(report, null, 2));
            log(summarizeMode('normal         ', report.synchronized));
            log(summarizeMode('desynchronized ', report.desynchronized));
            log(`report saved to ${file}`);
          }
        }, 500);
        try {
          await app.exited;
        } finally {
          clearInterval(poll);
        }
        log(saved === 0 ? 'No report was copied.' : `${saved} report(s) saved in ${outDir}`);
        code = 0;
      }
    } finally {
      killTree(app.child);
      await app.exited;
    }
  } finally {
    stopServer();
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
  process.exit(code);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
