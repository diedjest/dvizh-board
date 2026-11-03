/**
 * The storage smoke path (development only; see `dev-smoke.ts`).
 *
 * It drives the real `Platform` the way the engine will: create a board, append op batches, close
 * and reopen the session (a "reload"), and read everything back. Every byte must come back
 * identical, which is what "the Rust layer treats document data as opaque" means in practice.
 *
 * The payloads are not MessagePack on purpose: they are arbitrary bytes covering all 256 values,
 * so any accidental text decoding, truncation or reordering anywhere on the path shows up.
 */
import type { BlobHash, BoardId, OpBatchEnvelope, Platform } from '@dvizh/platform';

export interface SmokeCheck {
  readonly name: string;
  readonly ok: boolean;
  readonly detail?: string;
}

export interface SmokeReport {
  /** True only when every check passed and the context is secure. */
  readonly ok: boolean;
  readonly secureContext: boolean;
  readonly origin: string;
  readonly checks: readonly SmokeCheck[];
}

export interface SmokeEnvironment {
  readonly isSecureContext: boolean;
  readonly origin: string;
  /** SHA-256 of `data` as lower-case hex. */
  sha256Hex(data: Uint8Array): Promise<string>;
}

/** Deterministic bytes: the first 256 values in order, then a linear-congruential stream. */
export function sampleBytes(length: number, seed: number): Uint8Array {
  const out = new Uint8Array(length);
  let state = seed >>> 0;
  for (let i = 0; i < length; i += 1) {
    if (i < 256) {
      out[i] = i;
    } else {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      out[i] = state >>> 24;
    }
  }
  return out;
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

function describeError(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const { code, message } = error as { code?: unknown; message?: unknown };
    if (typeof message === 'string')
      return typeof code === 'string' ? `${code}: ${message}` : message;
  }
  return String(error);
}

/** Runs the smoke path. Never throws: a failure becomes a failed check. The board is deleted. */
export async function runSmoke(platform: Platform, env: SmokeEnvironment): Promise<SmokeReport> {
  const checks: SmokeCheck[] = [];
  const check = (name: string, ok: boolean, detail?: string): boolean => {
    checks.push(detail === undefined ? { name, ok } : { name, ok, detail });
    return ok;
  };
  check('secure context (window.isSecureContext)', env.isSecureContext, `origin ${env.origin}`);

  let boardId: BoardId | null = null;
  try {
    const batches: OpBatchEnvelope[] = [
      {
        txId: 'tx:smoke-1',
        actor: 'smoke',
        hlc: '000000000000001-000000-smoke',
        ts: 1,
        data: sampleBytes(1, 1),
      },
      {
        txId: 'tx:smoke-2',
        actor: 'smoke',
        hlc: '000000000000002-000000-smoke',
        ts: 2,
        data: sampleBytes(256, 2),
      },
      {
        txId: 'tx:smoke-3',
        actor: 'smoke',
        hlc: '000000000000003-000000-smoke',
        ts: 3,
        data: sampleBytes(70_000, 3),
      },
    ];
    const snapshot = sampleBytes(4096, 4);
    const blob = sampleBytes(1000, 5);
    const blobHash = `sha256:${await env.sha256Hex(blob)}` as BlobHash;

    boardId = await platform.boards.create({ title: 'Smoke test', schemaVersion: 1 });
    check(
      'board created',
      (await platform.boards.list()).some((row) => row.id === boardId),
    );

    const first = await platform.boards.open(boardId);
    await first.appendOps(batches.slice(0, 2));
    await first.appendOps(batches.slice(2));
    await first.putBlob(blobHash, 'application/octet-stream', blob);
    await first.close();

    // Reload: a fresh session reads only what the file holds.
    const second = await platform.boards.open(boardId);
    const loaded = await second.loadState();
    check('no snapshot before compaction', loaded.snapshot === null);
    check(
      'op count and last seq',
      loaded.ops.length === 3 && loaded.meta.lastSeq === 3,
      `${loaded.ops.length} ops, lastSeq ${loaded.meta.lastSeq}`,
    );
    batches.forEach((batch, index) => {
      const stored = loaded.ops[index];
      check(
        `op ${index + 1} byte-exact (${batch.data.length} bytes)`,
        stored !== undefined && bytesEqual(stored, batch.data),
      );
    });
    const storedBlob = await second.getBlob(blobHash);
    check('blob byte-exact', storedBlob !== null && bytesEqual(storedBlob, blob));
    check(
      'missing blob is null',
      (await second.getBlob(`sha256:${'0'.repeat(64)}` as BlobHash)) === null,
    );

    await second.writeSnapshot(2, snapshot);
    await second.close();

    const third = await platform.boards.open(boardId);
    const compacted = await third.loadState();
    check(
      'snapshot byte-exact',
      compacted.snapshot !== null && bytesEqual(compacted.snapshot, snapshot),
    );
    check(
      'only ops after the snapshot replay',
      compacted.ops.length === 1 &&
        bytesEqual(compacted.ops[0] ?? new Uint8Array(0), batches[2]?.data ?? new Uint8Array(1)),
      `${compacted.ops.length} ops, snapshotOpSeq ${compacted.meta.snapshotOpSeq}`,
    );
    await third.close();
  } catch (error) {
    check('no unexpected error', false, describeError(error));
  } finally {
    if (boardId !== null) {
      try {
        await platform.boards.delete(boardId);
        check('board deleted', !(await platform.boards.list()).some((row) => row.id === boardId));
      } catch (error) {
        check('board deleted', false, describeError(error));
      }
    }
  }
  return {
    ok: checks.every((c) => c.ok),
    secureContext: env.isSecureContext,
    origin: env.origin,
    checks,
  };
}

/** One line per check, ending with the verdict. */
export function formatReport(report: SmokeReport): string {
  const lines = report.checks.map(
    (c) => `${c.ok ? 'PASS' : 'FAIL'} ${c.name}${c.detail === undefined ? '' : ` (${c.detail})`}`,
  );
  lines.push(
    `isSecureContext === ${String(report.secureContext)}`,
    `SMOKE ${report.ok ? 'PASSED' : 'FAILED'}`,
  );
  return lines.join('\n');
}
