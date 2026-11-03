/**
 * Narrow validators for the small JSON values the shell returns. Hand-written (this package may
 * not depend on Zod): each one throws `invalid_response` instead of letting a malformed value
 * travel into the app.
 */
import type { BoardId, BoardMeta, BoardSummary, FileHandleRef } from '@dvizh/platform';
import { invalidResponse } from './errors';

/** Mirrors `isId('board', …)` in `@dvizh/schema`: `board:` plus a canonical ULID. */
const BOARD_ID = /^board:[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

export function isBoardId(value: unknown): value is BoardId {
  return typeof value === 'string' && BOARD_ID.test(value);
}

export function record(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw invalidResponse(`${what} that is not an object`);
  }
  return value as Record<string, unknown>;
}

export function str(source: Record<string, unknown>, key: string): string {
  const value = source[key];
  if (typeof value !== 'string') throw invalidResponse(`a non-string \`${key}\``);
  return value;
}

export function int(source: Record<string, unknown>, key: string): number {
  const value = source[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw invalidResponse(`a \`${key}\` that is not a non-negative integer`);
  }
  return value;
}

export function bool(source: Record<string, unknown>, key: string): boolean {
  const value = source[key];
  if (typeof value !== 'boolean') throw invalidResponse(`a non-boolean \`${key}\``);
  return value;
}

export function boardId(value: unknown): BoardId {
  if (!isBoardId(value)) throw invalidResponse('a malformed board id');
  return value;
}

export function sessionId(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw invalidResponse('a malformed session id');
  }
  return value;
}

export function boardSummary(value: unknown): BoardSummary {
  const source = record(value, 'a board summary');
  return {
    id: boardId(source['id']),
    title: str(source, 'title'),
    createdAt: int(source, 'createdAt'),
    updatedAt: int(source, 'updatedAt'),
    schemaVersion: int(source, 'schemaVersion'),
  };
}

export function fileHandle(value: unknown): FileHandleRef {
  const source = record(value, 'a file handle');
  return { id: str(source, 'id'), name: str(source, 'name') };
}

/** The container facts in the `session_load` header, without the byte-valued fields. */
export type LoadMeta = Omit<BoardMeta, 'thumbnail' | 'sessionState'>;

export function loadMeta(value: unknown): LoadMeta {
  const source = record(value, 'board metadata');
  // `null` (no snapshot yet) or a non-negative integer; NaN, fractions and negatives are rejected.
  const snapshotVersion =
    source['snapshotSchemaVersion'] === null ? null : int(source, 'snapshotSchemaVersion');
  return {
    id: boardId(source['id']),
    title: str(source, 'title'),
    createdAt: int(source, 'createdAt'),
    actorId: str(source, 'actorId'),
    schemaVersion: int(source, 'schemaVersion'),
    snapshotOpSeq: int(source, 'snapshotOpSeq'),
    snapshotSchemaVersion: snapshotVersion,
    lastSeq: int(source, 'lastSeq'),
  };
}

export interface LoadHeader {
  readonly meta: LoadMeta;
  readonly hasSnapshot: boolean;
  readonly hasThumbnail: boolean;
  readonly hasSessionState: boolean;
  readonly opCount: number;
}

export function loadHeader(value: unknown): LoadHeader {
  const source = record(value, 'a load header');
  return {
    meta: loadMeta(source['meta']),
    hasSnapshot: bool(source, 'hasSnapshot'),
    hasThumbnail: bool(source, 'hasThumbnail'),
    hasSessionState: bool(source, 'hasSessionState'),
    opCount: int(source, 'opCount'),
  };
}

export interface StoredOpHeader {
  readonly seq: number;
  readonly txId: string;
  readonly actor: string;
  readonly hlc: string;
  readonly ts: number;
}

export function storedOpHeaders(value: unknown): StoredOpHeader[] {
  if (!Array.isArray(value)) throw invalidResponse('an op list that is not an array');
  return value.map((item: unknown) => {
    const source = record(item, 'an op header');
    return {
      seq: int(source, 'seq'),
      txId: str(source, 'txId'),
      actor: str(source, 'actor'),
      hlc: str(source, 'hlc'),
      ts: int(source, 'ts'),
    };
  });
}

export function nativeInfo(value: unknown): { os: string; version: string } {
  const source = record(value, 'app info');
  return { os: str(source, 'os'), version: str(source, 'version') };
}
