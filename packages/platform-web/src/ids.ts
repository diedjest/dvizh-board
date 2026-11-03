import type { BoardId } from '@dvizh/platform';
import { invalidArgument } from './errors';

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const BOARD_ID_RE = /^board:[0-7][0-9A-HJKMNP-TV-Z]{25}$/;
const BLOB_HASH_RE = /^sha256:[0-9a-f]{64}$/;
const MIME_RE = /^[\x21-\x7e]{1,127}$/;

/** A canonical 26-character ULID: 48 bits of time, 80 random bits. */
export function newUlid(now: number = Date.now()): string {
  let time = Math.max(0, Math.floor(now));
  let head = '';
  for (let i = 0; i < 10; i += 1) {
    head = CROCKFORD.charAt(time % 32) + head;
    time = Math.floor(time / 32);
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let tail = '';
  // 256 is a multiple of 32, so the remainder is uniform.
  for (const byte of bytes) tail += CROCKFORD.charAt(byte % 32);
  return head + tail;
}

export function newBoardId(): BoardId {
  return `board:${newUlid()}`;
}

export function assertBoardId(id: unknown): asserts id is BoardId {
  if (typeof id !== 'string' || !BOARD_ID_RE.test(id)) {
    throw invalidArgument('A board id must look like board:<26-character ULID>.');
  }
}

export function assertBlobHash(hash: unknown): void {
  if (typeof hash !== 'string' || !BLOB_HASH_RE.test(hash)) {
    throw invalidArgument('A blob hash must be sha256: followed by 64 lower-case hex digits.');
  }
}

export function assertMime(mime: unknown): void {
  const ok =
    typeof mime === 'string' &&
    MIME_RE.test(mime) &&
    mime.split('/').length === 2 &&
    !mime.startsWith('/') &&
    !mime.endsWith('/');
  if (!ok) throw invalidArgument('The MIME type is malformed.');
}
