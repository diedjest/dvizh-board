import type { BoardId, BoardSession, OpBatchEnvelope, Platform } from '@dvizh/platform';
import { describe, expect, it } from 'vitest';
import {
  bytesEqual,
  formatReport,
  runSmoke,
  sampleBytes,
  type SmokeEnvironment,
} from '../src/smoke';

/** A tiny in-memory board store with the semantics of the real one; `tamper` corrupts reads. */
function memoryPlatform(options: { tamper?: boolean; failOpen?: boolean } = {}): {
  platform: Platform;
  boards: Map<string, unknown>;
} {
  interface Stored {
    ops: Uint8Array[];
    snapshot: Uint8Array | null;
    snapshotSeq: number;
    blobs: Map<string, Uint8Array>;
  }
  const boards = new Map<string, Stored>();
  let counter = 0;
  const repo = {
    list: async () => [...boards.keys()].map((id) => ({ id })),
    create: async () => {
      counter += 1;
      const id = `board:${counter}`;
      boards.set(id, { ops: [], snapshot: null, snapshotSeq: 0, blobs: new Map() });
      return id;
    },
    delete: async (id: string) => {
      boards.delete(id);
    },
    open: async (id: BoardId): Promise<BoardSession> => {
      if (options.failOpen === true) throw { code: 'not_found', message: 'no such board' };
      const board = boards.get(id);
      if (board === undefined) throw { code: 'not_found', message: 'no such board' };
      const copy = (bytes: Uint8Array): Uint8Array => {
        const out = bytes.slice();
        if (options.tamper === true && out.length > 0)
          out[out.length - 1] = (out[out.length - 1] ?? 0) ^ 1;
        return out;
      };
      return {
        loadState: async () => ({
          snapshot: board.snapshot === null ? null : copy(board.snapshot),
          ops: board.ops.slice(board.snapshotSeq).map(copy),
          meta: { lastSeq: board.ops.length, snapshotOpSeq: board.snapshotSeq },
        }),
        appendOps: async (batch: OpBatchEnvelope[]) => {
          for (const envelope of batch) board.ops.push(envelope.data.slice());
        },
        writeSnapshot: async (opSeq: number, data: Uint8Array) => {
          board.snapshot = data.slice();
          board.snapshotSeq = opSeq;
        },
        putBlob: async (hash: string, _mime: string, data: Uint8Array) => {
          board.blobs.set(hash, data.slice());
        },
        getBlob: async (hash: string) => {
          const blob = board.blobs.get(hash);
          return blob === undefined ? null : copy(blob);
        },
        close: async () => undefined,
      } as unknown as BoardSession;
    },
  };
  return { platform: { boards: repo } as unknown as Platform, boards };
}

const env = (isSecureContext: boolean): SmokeEnvironment => ({
  isSecureContext,
  origin: 'https://tauri.localhost',
  sha256Hex: async (data) => {
    const digest = await crypto.subtle.digest('SHA-256', data as BufferSource);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  },
});

describe('storage smoke path', () => {
  it('passes against a faithful store and deletes its board', async () => {
    const { platform, boards } = memoryPlatform();
    const report = await runSmoke(platform, env(true));
    expect(report.checks.filter((c) => !c.ok)).toEqual([]);
    expect(report.ok).toBe(true);
    expect(boards.size).toBe(0);
    expect(formatReport(report)).toMatch(/isSecureContext === true\nSMOKE PASSED$/);
  });

  it('fails when the store corrupts a single byte', async () => {
    const { platform } = memoryPlatform({ tamper: true });
    const report = await runSmoke(platform, env(true));
    expect(report.ok).toBe(false);
    expect(
      report.checks.filter((c) => !c.ok && c.name.includes('byte-exact')).length,
    ).toBeGreaterThan(0);
    expect(formatReport(report)).toMatch(/SMOKE FAILED$/);
  });

  it('fails when the context is not secure, even if storage works', async () => {
    const { platform } = memoryPlatform();
    const report = await runSmoke(platform, env(false));
    expect(report.ok).toBe(false);
    expect(report.checks.filter((c) => !c.ok).map((c) => c.name)).toEqual([
      'secure context (window.isSecureContext)',
    ]);
  });

  it('reports a storage error as a failed check instead of throwing, and still cleans up', async () => {
    const { platform, boards } = memoryPlatform({ failOpen: true });
    const report = await runSmoke(platform, env(true));
    expect(report.ok).toBe(false);
    expect(report.checks.some((c) => c.name === 'no unexpected error' && !c.ok)).toBe(true);
    expect(report.checks.some((c) => c.name === 'board deleted' && c.ok)).toBe(true);
    expect(boards.size).toBe(0);
  });

  it('uses payloads that cover every byte value and are deterministic', () => {
    const bytes = sampleBytes(70_000, 3);
    expect(new Set(bytes).size).toBe(256);
    expect(bytesEqual(bytes, sampleBytes(70_000, 3))).toBe(true);
    expect(bytesEqual(bytes, sampleBytes(70_000, 4))).toBe(false);
    expect(bytesEqual(sampleBytes(3, 1), sampleBytes(4, 1))).toBe(false);
  });
});
