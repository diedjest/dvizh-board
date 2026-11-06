/**
 * Cut, copy, paste and duplicate (ARCHITECTURE.md section 13.1, "Clipboard").
 *
 * Copy serializes the selected items (a group with everything inside it) and the image blobs they
 * use into the internal clipboard; paste decodes that, remaps every ID and writes the clones in
 * one transaction, which is one undo step. So pasting into another page, or into another board
 * (the clipboard is shared by every board open in the window), keeps the appearance and gives
 * every item a new identity. Duplicate is a copy and a paste of the selection that leaves the
 * clipboard alone. An image from outside the app is stored as a blob and becomes an image item.
 *
 * Math nodes are not handled here: their clipboard behavior (copying dependencies, remapping node
 * references) arrives with the math milestone (M18b).
 */
import type { Vec2 } from '@dvizh/geom2d';
import type { ItemCtx, ItemDefRegistry } from '@dvizh/render';
import {
  newId,
  type AnyItem,
  type BlobHash,
  type ImageItem,
  type ItemId,
  type PageId,
  type SchemaRegistry,
} from '@dvizh/schema';
import type { DocStore } from '@dvizh/store';
import { topIndexes } from '../ink/records';
import type { SessionStore } from '../session/store';
import { deleteItems, existingItems } from '../selection/apply';
import { isFree, subtreeOf } from '../selection/tree';
import type { ToolManager } from '../tools/manager';
import {
  MAX_IMAGE_BYTES,
  sha256Hash,
  sniffImageMime,
  type DecodedImage,
  type ImageDecoder,
  type ImageStore,
} from '../images/images';
import { cloneItems } from './clone';
import {
  decodeClipboard,
  encodeClipboard,
  type ClipboardBlob,
  type InternalClipboard,
} from './payload';

export const EDIT_PASTE_LABEL = 'edit.paste';
export const EDIT_DUPLICATE_LABEL = 'selection.duplicate';
export const EDIT_PASTE_IMAGE_LABEL = 'edit.pasteImage';

/** Each repeated paste or duplicate onto the same spot moves this far (world units). */
export const PASTE_OFFSET = 16;
/** A pasted image fits this fraction of the visible area, and is never enlarged. */
const IMAGE_FIT = 0.6;

/** The board's blob storage as the service needs it. */
export interface BlobStore {
  get(hash: BlobHash): Promise<Uint8Array | null>;
  put(hash: BlobHash, mime: string, data: Uint8Array): Promise<void>;
}

export interface ClipboardServiceOptions {
  readonly store: DocStore;
  readonly session: SessionStore;
  readonly tools: ToolManager;
  readonly schema: SchemaRegistry;
  readonly items: ItemDefRegistry;
  readonly itemCtx: ItemCtx;
  readonly clipboard: InternalClipboard;
  readonly blobs: BlobStore;
  readonly images: ImageStore;
  readonly decode: ImageDecoder;
  /** Identity of the open board, recorded in what is copied. */
  readonly boardId: () => string;
  readonly page: () => PageId | null;
  readonly readOnly: () => boolean;
  /** The visible part of the page, in world units: its centre and size. */
  readonly view: () => { readonly center: Vec2; readonly width: number; readonly height: number };
}

export class ClipboardService {
  readonly #o: ClipboardServiceOptions;
  /** Pastes of the current copy per page, for the offset of the next one. */
  readonly #pastes = new Map<string, number>();
  #pastesVersion = -1;
  /** The copy in progress (blobs are read asynchronously); a paste waits for it. */
  #copying: Promise<unknown> = Promise.resolve();

  constructor(options: ClipboardServiceOptions) {
    this.#o = options;
  }

  /** True when there is something to paste. */
  get canPaste(): boolean {
    return !this.#o.clipboard.isEmpty;
  }

  // --- Copy and cut --------------------------------------------------------------------------

  /**
   * Copies the items of `ids` (all of them, locked or not) to the internal clipboard. Returns the
   * encoded payload, or null when nothing of `ids` exists.
   */
  copy(ids: readonly ItemId[]): Promise<Uint8Array | null> {
    return this.#copyItems(existingItems(this.#o.store, ids));
  }

  /** Copies the unlocked items of `ids` and removes them, in one undo step. */
  async cut(ids: readonly ItemId[]): Promise<Uint8Array | null> {
    if (this.#o.readOnly()) return null;
    const free = existingItems(this.#o.store, ids).filter((item) => isFree(this.#o.store, item));
    const copied = this.#copyItems(free);
    const bytes = await copied;
    if (bytes === null) return null;
    deleteItems(
      this.#o.store,
      free.map((item) => item.id),
    );
    return bytes;
  }

  #copyItems(roots: readonly AnyItem[]): Promise<Uint8Array | null> {
    if (roots.length === 0) return Promise.resolve(null);
    // The items are read now, before anything awaits: a cut removes them right after.
    const items = subtreeOf(this.#o.store, roots);
    const boardId = this.#o.boardId();
    const pageId = this.#o.page() ?? '';
    const work = this.#blobsOf(items).then((blobs) => {
      const bytes = encodeClipboard({ boardId, pageId, items, blobs });
      this.#o.clipboard.set(bytes);
      return bytes;
    });
    this.#copying = work.catch(() => undefined);
    return work;
  }

  async #blobsOf(items: readonly AnyItem[]): Promise<ClipboardBlob[]> {
    const hashes = new Set<BlobHash>();
    for (const item of items) {
      if (item.type === 'image') hashes.add((item as ImageItem).props.blob);
    }
    const out: ClipboardBlob[] = [];
    for (const hash of hashes) {
      const data = await this.#o.blobs.get(hash);
      if (data === null) continue;
      out.push({ hash, mime: sniffImageMime(data) ?? 'image/png', data });
    }
    return out;
  }

  // --- Paste ---------------------------------------------------------------------------------

  /**
   * Pastes the internal clipboard onto the shown page and selects the pasted items. Returns the
   * ids of the pasted top-level items (empty when there was nothing valid to paste).
   */
  async paste(): Promise<ItemId[]> {
    await this.#copying;
    const source = this.#o.clipboard.bytes;
    if (source === null) return [];
    const payload = decodeClipboard(source, this.#o.schema);
    if (payload === null) return [];
    const pageId = this.#o.page();
    if (pageId === null || this.#o.readOnly()) return [];
    await this.#storeBlobs(payload.blobs);
    if (this.#o.page() !== pageId) return [];

    // Offset repeated pastes so copies do not hide each other. The first paste onto another page
    // or board (or after a cut) lands exactly where the originals were.
    const version = this.#o.clipboard.version;
    if (version !== this.#pastesVersion) {
      this.#pastes.clear();
      this.#pastesVersion = version;
    }
    const first = payload.items[0];
    const sameSpot =
      payload.boardId === this.#o.boardId() &&
      payload.pageId === pageId &&
      first !== undefined &&
      this.#o.store.get(first.id) !== undefined;
    const times = (this.#pastes.get(pageId) ?? 0) + (sameSpot ? 1 : 0);
    this.#pastes.set(pageId, (this.#pastes.get(pageId) ?? 0) + 1);
    const offset = times * PASTE_OFFSET;
    return this.#insert(payload.items, pageId, offset, EDIT_PASTE_LABEL);
  }

  /** Copies the selection in place, one offset step away, and selects the copies. */
  duplicate(ids: readonly ItemId[]): ItemId[] {
    const pageId = this.#o.page();
    if (pageId === null || this.#o.readOnly()) return [];
    const roots = existingItems(this.#o.store, ids).filter((item) => item.pageId === pageId);
    if (roots.length === 0) return [];
    return this.#insert(
      subtreeOf(this.#o.store, roots),
      pageId,
      PASTE_OFFSET,
      EDIT_DUPLICATE_LABEL,
    );
  }

  #insert(source: readonly AnyItem[], pageId: PageId, offset: number, label: string): ItemId[] {
    const store = this.#o.store;
    const { items, roots } = cloneItems(source, {
      pageId,
      dx: offset,
      dy: offset,
      topKeys: (count) => topIndexes(store, pageId, count),
    });
    if (items.length === 0) return [];
    store.transact(
      (tx) => {
        for (const item of items) tx.put(item);
      },
      { label },
    );
    this.#select(roots);
    return roots;
  }

  async #storeBlobs(blobs: readonly ClipboardBlob[]): Promise<void> {
    for (const blob of blobs) {
      // The hash names the content: a payload whose bytes do not match is not trusted.
      if ((await sha256Hash(blob.data)) !== blob.hash) continue;
      if ((await this.#o.blobs.get(blob.hash)) === null) {
        await this.#o.blobs.put(blob.hash, blob.mime, blob.data);
      }
    }
  }

  #select(ids: readonly ItemId[]): void {
    // The selection is shown by the selection tools only.
    if (!['select', 'lasso'].includes(this.#o.session.getState().activeTool)) {
      this.#o.tools.activate('select');
    }
    this.#o.session.setSelection(ids);
  }

  // --- Images from outside -------------------------------------------------------------------

  /**
   * Stores `bytes` as a blob and puts an image item at the centre of the view, selected. Returns
   * the item's id, or null when the bytes are not a supported image (PNG, JPEG, GIF, WebP, BMP),
   * are too large, or cannot be decoded.
   */
  async pasteImage(bytes: Uint8Array): Promise<ItemId | null> {
    const pageId = this.#o.page();
    if (pageId === null || this.#o.readOnly()) return null;
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_IMAGE_BYTES) return null;
    const mime = sniffImageMime(bytes);
    if (mime === null) return null;
    let decoded: DecodedImage;
    try {
      decoded = await this.#o.decode(bytes, mime);
    } catch {
      return null;
    }
    const naturalW = Math.round(decoded.width);
    const naturalH = Math.round(decoded.height);
    if (!(naturalW > 0 && naturalH > 0)) return null;
    const hash = await sha256Hash(bytes);
    if ((await this.#o.blobs.get(hash)) === null) await this.#o.blobs.put(hash, mime, bytes);
    if (this.#o.page() !== pageId) return null;
    this.#o.images.prime(hash, decoded);

    const view = this.#o.view();
    const fit = Math.min(
      1,
      (IMAGE_FIT * view.width) / naturalW,
      (IMAGE_FIT * view.height) / naturalH,
    );
    const scale = fit > 0 && Number.isFinite(fit) ? fit : 1;
    const w = naturalW * scale;
    const h = naturalH * scale;
    const [index] = topIndexes(this.#o.store, pageId, 1);
    const item: ImageItem = {
      id: newId('item'),
      typeName: 'item',
      type: 'image',
      pageId,
      parentId: pageId,
      index: index as string,
      x: view.center.x - w / 2,
      y: view.center.y - h / 2,
      rotation: 0,
      opacity: 1,
      locked: false,
      props: { blob: hash, w, h, naturalW, naturalH, crop: null },
    };
    this.#o.store.transact((tx) => tx.put(item), { label: EDIT_PASTE_IMAGE_LABEL });
    this.#select([item.id]);
    return item.id;
  }
}
