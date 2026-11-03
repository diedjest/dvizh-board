import type { FileHandleRef, FilePort, PickOptions, ShellPort } from '@dvizh/platform';
import { WebPlatformError } from './errors';
import { newUlid } from './ids';

const MAX_HANDLES = 64;
const MAX_FILE_BYTES = 512 * 1024 * 1024;

type Entry =
  { readonly kind: 'open'; readonly file: File } | { readonly kind: 'save'; readonly name: string };

const LAST_CONTROL_CODE = 0x1f;
const RESERVED_CHARACTERS = new Set(['<', '>', ':', '"', '|', '?', '*']);

/** A bare file name with no directory parts and no characters a download would reject. */
function safeName(name: string | undefined, fallback: string): string {
  const base = (name ?? '').split(/[\\/]/).pop() ?? '';
  // Control characters and reserved characters are removed rather than rejected.
  const cleaned = [...base]
    .filter((c) => (c.codePointAt(0) ?? 0) > LAST_CONTROL_CODE && !RESERVED_CHARACTERS.has(c))
    .join('')
    .trim();
  return cleaned.length > 0 && cleaned !== '.' && cleaned !== '..' ? cleaned : fallback;
}

function acceptOf(opts: PickOptions): string {
  const extensions = (opts.filters ?? []).flatMap((filter) => filter.extensions);
  return extensions.map((extension) => `.${extension.replace(/^\./, '')}`).join(',');
}

/**
 * Files in the browser: opening uses a file input, saving downloads. Both hand out opaque
 * handles, so callers never touch a `File` or a path, exactly as on the desktop. Good enough for
 * end-to-end tests; Phase 2 hardens it (ARCHITECTURE.md section 16.3).
 */
export class WebFilePort implements FilePort {
  readonly #entries = new Map<string, Entry>();

  pickOpen(opts: PickOptions): Promise<FileHandleRef | null> {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      const accept = acceptOf(opts);
      if (accept !== '') input.accept = accept;
      input.style.display = 'none';
      const finish = (file: File | null): void => {
        input.remove();
        if (file === null) {
          resolve(null);
          return;
        }
        const id = this.#remember({ kind: 'open', file });
        resolve({ id, name: safeName(file.name, 'board.dvizh') });
      };
      input.addEventListener('change', () => finish(input.files?.item(0) ?? null), { once: true });
      input.addEventListener('cancel', () => finish(null), { once: true });
      document.body.append(input);
      input.click();
    });
  }

  pickSave(opts: PickOptions): Promise<FileHandleRef | null> {
    // The browser decides where a download goes, so there is no dialog to cancel.
    const name = safeName(opts.defaultName, 'board.dvizh');
    return Promise.resolve({ id: this.#remember({ kind: 'save', name }), name });
  }

  async read(h: FileHandleRef): Promise<Uint8Array> {
    const entry = this.#entries.get(h.id);
    if (entry?.kind !== 'open') {
      throw new WebPlatformError('invalid_handle', 'This file handle cannot be read.');
    }
    if (entry.file.size > MAX_FILE_BYTES) {
      throw new WebPlatformError('too_large', 'The file is too large.');
    }
    return new Uint8Array(await entry.file.arrayBuffer());
  }

  write(h: FileHandleRef, data: Uint8Array): Promise<void> {
    const entry = this.#entries.get(h.id);
    if (entry?.kind !== 'save') {
      return Promise.reject(
        new WebPlatformError('invalid_handle', 'This file handle cannot be written.'),
      );
    }
    if (data.length > MAX_FILE_BYTES) {
      return Promise.reject(new WebPlatformError('too_large', 'The file is too large.'));
    }
    const url = URL.createObjectURL(new Blob([data as BlobPart]));
    const link = document.createElement('a');
    link.href = url;
    link.download = entry.name;
    link.style.display = 'none';
    document.body.append(link);
    link.click();
    link.remove();
    // The download has started by the time click() returns; release the object URL afterwards.
    setTimeout(() => URL.revokeObjectURL(url), 0);
    return Promise.resolve();
  }

  #remember(entry: Entry): string {
    const id = `file:${newUlid()}`;
    this.#entries.set(id, entry);
    while (this.#entries.size > MAX_HANDLES) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) break;
      this.#entries.delete(oldest);
    }
    return id;
  }
}

/** The browser tab title stands in for the native window title. */
export class WebShellPort implements ShellPort {
  setTitle(title: string): Promise<void> {
    document.title = title;
    return Promise.resolve();
  }
}
