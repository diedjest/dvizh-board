/**
 * Images (ARCHITECTURE.md sections 6.4, 13.1 and 15.1): bytes in the board's blob store keyed by
 * their SHA-256, decoded on demand for drawing.
 *
 * `ImageStore` is the `ImageProvider` the renderer asks for pixels. It hands out one `ImageRef`
 * per blob; the ref has no pixels (`_native`) until the blob has been read and decoded, and then
 * the content layer is repainted. A blob that is missing or cannot be decoded stays a placeholder.
 */
import type { ImageRef } from '@dvizh/draw';
import { blobHashFromHex, type BlobHash } from '@dvizh/schema';
import type { ImageProvider } from '@dvizh/render';

/** What a decoder returns: a native image and its natural size in pixels. */
export interface DecodedImage {
  readonly native: unknown;
  readonly width: number;
  readonly height: number;
}

export type ImageDecoder = (bytes: Uint8Array, mime: string) => Promise<DecodedImage>;

/** Largest image accepted from the clipboard, in bytes. */
export const MAX_IMAGE_BYTES = 50 * 1024 * 1024;

const SIGNATURES: readonly (readonly [mime: string, test: (b: Uint8Array) => boolean])[] = [
  ['image/png', (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47],
  ['image/jpeg', (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['image/gif', (b) => b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38],
  [
    'image/webp',
    (b) =>
      b[0] === 0x52 &&
      b[1] === 0x49 &&
      b[2] === 0x46 &&
      b[3] === 0x46 &&
      b[8] === 0x57 &&
      b[9] === 0x45 &&
      b[10] === 0x42 &&
      b[11] === 0x50,
  ],
  ['image/bmp', (b) => b[0] === 0x42 && b[1] === 0x4d],
];

/** The image type of `bytes` by their first bytes, or null when they are not a supported image. */
export function sniffImageMime(bytes: Uint8Array): string | null {
  for (const [mime, test] of SIGNATURES) if (test(bytes)) return mime;
  return null;
}

/** `sha256:<hex>` of `bytes`. */
export async function sha256Hash(bytes: Uint8Array): Promise<BlobHash> {
  const digest = new Uint8Array(
    await globalThis.crypto.subtle.digest('SHA-256', bytes as BufferSource),
  );
  let hex = '';
  for (const byte of digest) hex += byte.toString(16).padStart(2, '0');
  return blobHashFromHex(hex);
}

/** The browser's decoder: `createImageBitmap` over the bytes. */
export const browserImageDecoder: ImageDecoder = async (bytes, mime) => {
  const bitmap = await globalThis.createImageBitmap(new Blob([bytes as BlobPart], { type: mime }));
  return { native: bitmap, width: bitmap.width, height: bitmap.height };
};

export interface ImageStoreOptions {
  /** Reads a blob from the board; null when it is not there. */
  readonly load: (hash: BlobHash) => Promise<Uint8Array | null>;
  readonly decode: ImageDecoder;
  /** Called when a blob's pixels became available: the content layer repaints. */
  readonly onReady: () => void;
  readonly onError?: (error: unknown) => void;
}

export class ImageStore implements ImageProvider {
  readonly #options: ImageStoreOptions;
  readonly #refs = new Map<string, ImageRef>();
  readonly #loading = new Set<string>();
  #disposed = false;

  constructor(options: ImageStoreOptions) {
    this.#options = options;
  }

  get(blob: string, width: number, height: number): ImageRef {
    let ref = this.#refs.get(blob);
    if (ref === undefined) {
      ref = { key: blob, width, height };
      this.#refs.set(blob, ref);
      void this.#fetch(blob as BlobHash, ref);
    }
    return ref;
  }

  /** Makes a freshly stored blob available at once, without reading it back. */
  prime(hash: BlobHash, decoded: DecodedImage): void {
    const ref = this.#refs.get(hash);
    if (ref !== undefined) {
      ref._native = decoded.native;
      return;
    }
    this.#refs.set(hash, {
      key: hash,
      width: decoded.width,
      height: decoded.height,
      _native: decoded.native,
    });
  }

  dispose(): void {
    this.#disposed = true;
    for (const ref of this.#refs.values()) {
      const native = ref._native as { close?: () => void } | undefined;
      native?.close?.();
      ref._native = undefined;
    }
    this.#refs.clear();
  }

  async #fetch(hash: BlobHash, ref: ImageRef): Promise<void> {
    if (this.#loading.has(hash)) return;
    this.#loading.add(hash);
    try {
      const bytes = await this.#options.load(hash);
      if (bytes === null || this.#disposed) return;
      const mime = sniffImageMime(bytes);
      if (mime === null) return;
      const decoded = await this.#options.decode(bytes, mime);
      if (this.#disposed) return;
      ref._native = decoded.native;
      this.#options.onReady();
    } catch (error) {
      this.#options.onError?.(error);
    } finally {
      this.#loading.delete(hash);
    }
  }
}
