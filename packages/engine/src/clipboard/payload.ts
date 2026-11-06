/**
 * The internal clipboard format (ARCHITECTURE.md section 13.1): MessagePack, with IDs remapped at
 * paste time (`clone.ts`). A payload holds the copied item records (a group comes with everything
 * inside it), the bytes of every image blob they use (so a paste into another board has the
 * pixels), and where the copy came from.
 *
 * Decoding treats its input as untrusted: it can come from another window or from outside the
 * app. Records are rebuilt by the store's codec and then validated against the schema registry,
 * and a payload that is not one of ours decodes to `null` rather than throwing.
 */
import { isBlobHash, type AnyItem, type BlobHash, type SchemaRegistry } from '@dvizh/schema';
import { decodeRecords, encodeRecords } from '@dvizh/store';
import { Packr } from 'msgpackr';

const MAGIC = 'dvizh-board/clipboard';
const VERSION = 1;

/** An image blob that travels with the items that use it. */
export interface ClipboardBlob {
  readonly hash: BlobHash;
  readonly mime: string;
  readonly data: Uint8Array;
}

export interface ClipboardPayload {
  /** The board and page the items were copied from. */
  readonly boardId: string;
  readonly pageId: string;
  readonly items: readonly AnyItem[];
  readonly blobs: readonly ClipboardBlob[];
}

const packr = new Packr({ useRecords: false, mapsAsObjects: true });

export function encodeClipboard(payload: ClipboardPayload): Uint8Array {
  const packed = packr.pack({
    magic: MAGIC,
    version: VERSION,
    boardId: payload.boardId,
    pageId: payload.pageId,
    items: encodeRecords(payload.items),
    blobs: payload.blobs.map((b) => ({ hash: b.hash, mime: b.mime, data: b.data })),
  });
  return new Uint8Array(packed);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Items that may hold other items. */
const CONTAINERS: ReadonlySet<string> = new Set(['group', 'frame']);

/**
 * Whether the copied items make a sound forest: ids are unique, an item inside another copied item
 * is inside a container, and no chain of parents loops. A payload from outside could be anything,
 * and a loop would put clones on the page that nothing reaches.
 */
function isConsistent(items: readonly AnyItem[]): boolean {
  const byId = new Map<string, AnyItem>();
  for (const item of items) {
    if (byId.has(item.id)) return false;
    byId.set(item.id, item);
  }
  for (const item of items) {
    const parent = byId.get(item.parentId);
    if (parent !== undefined && !CONTAINERS.has(parent.type)) return false;
    let up: AnyItem | undefined = parent;
    for (let depth = 0; up !== undefined; depth += 1) {
      if (up.id === item.id || depth > items.length) return false;
      up = byId.get(up.parentId);
    }
  }
  return true;
}

/** The payload in `bytes`, or `null` when they are not a valid clipboard payload. Never throws. */
export function decodeClipboard(
  bytes: Uint8Array,
  schema: SchemaRegistry,
): ClipboardPayload | null {
  try {
    const raw: unknown = packr.unpack(bytes);
    if (!isObject(raw) || raw['magic'] !== MAGIC || raw['version'] !== VERSION) return null;
    const { boardId, pageId, items, blobs } = raw;
    if (typeof boardId !== 'string' || typeof pageId !== 'string') return null;
    if (!(items instanceof Uint8Array) || !Array.isArray(blobs)) return null;
    const records = decodeRecords(items);
    const valid: AnyItem[] = [];
    for (const record of records) {
      if (record.typeName !== 'item') return null;
      const parsed = schema.items.safeParse(record);
      if (!parsed.success) return null;
      valid.push(record as unknown as AnyItem);
    }
    if (!isConsistent(valid)) return null;
    const out: ClipboardBlob[] = [];
    for (const blob of blobs as unknown[]) {
      if (!isObject(blob)) return null;
      const { hash, mime, data } = blob;
      if (typeof hash !== 'string' || !isBlobHash(hash)) return null;
      if (typeof mime !== 'string' || !/^image\/[a-z0-9.+-]{1,40}$/.test(mime)) return null;
      if (!(data instanceof Uint8Array)) return null;
      out.push({ hash, mime, data: new Uint8Array(data) });
    }
    return { boardId, pageId, items: valid, blobs: out };
  } catch {
    return null;
  }
}

/** The shared in-memory clipboard: the latest copy, for every board open in this window. */
export class InternalClipboard {
  #bytes: Uint8Array | null = null;
  #version = 0;

  /** Bumps on every copy, so repeated pastes of one copy can be told from a new copy. */
  get version(): number {
    return this.#version;
  }

  get bytes(): Uint8Array | null {
    return this.#bytes;
  }

  get isEmpty(): boolean {
    return this.#bytes === null;
  }

  set(bytes: Uint8Array): void {
    this.#bytes = bytes;
    this.#version += 1;
  }

  clear(): void {
    this.#bytes = null;
    this.#version += 1;
  }
}

/** The clipboard every engine uses unless it is given its own. */
export const sharedClipboard = new InternalClipboard();
