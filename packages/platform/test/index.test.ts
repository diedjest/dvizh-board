import type { BlobHash, BoardId } from '@dvizh/schema';
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  PLATFORM_ERROR_CODES,
  isPlatformErrorCode,
  type BoardRepository,
  type BoardSession,
  type FileHandleRef,
  type FilePort,
  type NewBoard,
  type OpBatchEnvelope,
  type Platform,
  type PlatformWorker,
  type SettingsPort,
  type ShellPort,
  type WorkerPort,
} from '../src/index';

describe('error codes', () => {
  it('are unique snake_case strings', () => {
    expect(new Set(PLATFORM_ERROR_CODES).size).toBe(PLATFORM_ERROR_CODES.length);
    for (const code of PLATFORM_ERROR_CODES) expect(code).toMatch(/^[a-z]+(_[a-z]+)*$/);
  });

  it('recognises exactly its own codes', () => {
    for (const code of PLATFORM_ERROR_CODES) expect(isPlatformErrorCode(code)).toBe(true);
    for (const other of [
      '',
      'NOT_FOUND',
      'nope',
      'toString',
      '__proto__',
      'constructor',
      5,
      null,
      {},
    ]) {
      expect(isPlatformErrorCode(other)).toBe(false);
    }
  });
});

describe('port interfaces (section 16.1)', () => {
  it('Platform exposes the five ports and info', () => {
    expectTypeOf<Platform['boards']>().toEqualTypeOf<BoardRepository>();
    expectTypeOf<Platform['settings']>().toEqualTypeOf<SettingsPort>();
    expectTypeOf<Platform['files']>().toEqualTypeOf<FilePort>();
    expectTypeOf<Platform['workers']>().toEqualTypeOf<WorkerPort>();
    expectTypeOf<Platform['shell']>().toEqualTypeOf<ShellPort>();
    expectTypeOf<Platform['info']['kind']>().toEqualTypeOf<'desktop' | 'web' | 'tablet'>();
    expectTypeOf<Platform['info']['features']>().toEqualTypeOf<{
      readonly lowLatencyCanvas: boolean;
      readonly predictedEvents: boolean;
    }>();
  });

  it('BoardRepository has the seven section 16.1 methods', () => {
    expectTypeOf<BoardRepository['list']>().returns.resolves.toBeArray();
    expectTypeOf<BoardRepository['create']>().toEqualTypeOf<(init: NewBoard) => Promise<BoardId>>();
    expectTypeOf<BoardRepository['open']>().toEqualTypeOf<(id: BoardId) => Promise<BoardSession>>();
    expectTypeOf<BoardRepository['delete']>().toEqualTypeOf<(id: BoardId) => Promise<void>>();
    expectTypeOf<BoardRepository['duplicate']>().toEqualTypeOf<(id: BoardId) => Promise<BoardId>>();
    expectTypeOf<BoardRepository['importFile']>().toEqualTypeOf<
      (source: FileHandleRef) => Promise<BoardId>
    >();
    expectTypeOf<BoardRepository['exportFile']>().toEqualTypeOf<
      (id: BoardId, target: FileHandleRef) => Promise<void>
    >();
    expectTypeOf<keyof BoardRepository>().toEqualTypeOf<
      'list' | 'create' | 'open' | 'delete' | 'duplicate' | 'importFile' | 'exportFile'
    >();
  });

  it('BoardSession has the section 16.1 methods and moves bytes as Uint8Array', () => {
    expectTypeOf<BoardSession['appendOps']>().toEqualTypeOf<
      (batch: OpBatchEnvelope[]) => Promise<void>
    >();
    expectTypeOf<BoardSession['writeSnapshot']>().toEqualTypeOf<
      (opSeq: number, data: Uint8Array) => Promise<void>
    >();
    expectTypeOf<BoardSession['putBlob']>().toEqualTypeOf<
      (hash: BlobHash, mime: string, data: Uint8Array) => Promise<void>
    >();
    expectTypeOf<BoardSession['getBlob']>().toEqualTypeOf<
      (hash: BlobHash) => Promise<Uint8Array | null>
    >();
    expectTypeOf<BoardSession['setMeta']>().toEqualTypeOf<
      (key: string, value: Uint8Array) => Promise<void>
    >();
    expectTypeOf<BoardSession['unsyncedOps']>().toEqualTypeOf<
      (afterSeq: number, limit: number) => Promise<OpBatchEnvelope[]>
    >();
    expectTypeOf<BoardSession['markSynced']>().toEqualTypeOf<(seqs: number[]) => Promise<void>>();
    expectTypeOf<BoardSession['close']>().toEqualTypeOf<() => Promise<void>>();
    type Loaded = Awaited<ReturnType<BoardSession['loadState']>>;
    expectTypeOf<Loaded['snapshot']>().toEqualTypeOf<Uint8Array | null>();
    expectTypeOf<Loaded['ops']>().toEqualTypeOf<Uint8Array[]>();
  });

  it('FilePort and WorkerPort match section 16.1', () => {
    expectTypeOf<FilePort['read']>().toEqualTypeOf<(h: FileHandleRef) => Promise<Uint8Array>>();
    expectTypeOf<FilePort['write']>().toEqualTypeOf<
      (h: FileHandleRef, data: Uint8Array) => Promise<void>
    >();
    expectTypeOf<WorkerPort['resourceUrl']>().toEqualTypeOf<(path: string) => string>();
    expectTypeOf<WorkerPort['plot']>().toEqualTypeOf<() => PlatformWorker>();
  });

  it('a file handle is only an id and a display name', () => {
    expectTypeOf<keyof FileHandleRef>().toEqualTypeOf<'id' | 'name'>();
  });

  it('BoardId and BlobHash come from @dvizh/schema, not plain strings', () => {
    // @ts-expect-error a plain string is not a board id
    const bad: NewBoard = { id: 'not-an-id', title: 't', schemaVersion: 1 };
    expect(bad.title).toBe('t');
  });
});
