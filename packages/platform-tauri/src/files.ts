import type {
  FileHandleRef,
  FilePort,
  PickOptions,
  SettingsPort,
  ShellPort,
} from '@dvizh/platform';
import { optionalBytes } from './binary';
import { invalidResponse, TauriPlatformError } from './errors';
import { COMMANDS, HEADERS, type Ipc } from './ipc';
import { fileHandle } from './validate';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

/**
 * File dialogs run in the native shell, which keeps the chosen path and hands back an opaque
 * handle; this adapter never sees a path (ARCHITECTURE.md sections 16.2 and 20).
 */
export class TauriFilePort implements FilePort {
  readonly #ipc: Ipc;

  constructor(ipc: Ipc) {
    this.#ipc = ipc;
  }

  async pickOpen(opts: PickOptions): Promise<FileHandleRef | null> {
    return this.#pick(COMMANDS.filePickOpen, opts);
  }

  async pickSave(opts: PickOptions): Promise<FileHandleRef | null> {
    return this.#pick(COMMANDS.filePickSave, opts);
  }

  async read(h: FileHandleRef): Promise<Uint8Array> {
    return this.#ipc.bytes(COMMANDS.fileRead, { handle: h.id });
  }

  async write(h: FileHandleRef, data: Uint8Array): Promise<void> {
    await this.#ipc.send(COMMANDS.fileWrite, data, { [HEADERS.handle]: h.id });
  }

  async #pick(
    command: typeof COMMANDS.filePickOpen | typeof COMMANDS.filePickSave,
    opts: PickOptions,
  ): Promise<FileHandleRef | null> {
    const options: Record<string, unknown> = {};
    if (opts.title !== undefined) options['title'] = opts.title;
    if (opts.defaultName !== undefined) options['defaultName'] = opts.defaultName;
    if (opts.filters !== undefined) {
      options['filters'] = opts.filters.map(({ name, extensions }) => ({
        name,
        extensions: [...extensions],
      }));
    }
    const result = await this.#ipc.json(command, { options });
    return result === null ? null : fileHandle(result);
  }
}

/** Preferences are one JSON file; the shell stores its bytes and never parses them. */
export class TauriSettingsPort implements SettingsPort {
  readonly #ipc: Ipc;

  constructor(ipc: Ipc) {
    this.#ipc = ipc;
  }

  async load(): Promise<Readonly<Record<string, unknown>>> {
    const stored = optionalBytes(await this.#ipc.bytes(COMMANDS.settingsRead));
    if (stored === null) return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(decoder.decode(stored));
    } catch {
      throw new TauriPlatformError('corrupt', 'The saved preferences are not valid JSON.');
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new TauriPlatformError('corrupt', 'The saved preferences are not a JSON object.');
    }
    return parsed as Record<string, unknown>;
  }

  async save(settings: Readonly<Record<string, unknown>>): Promise<void> {
    const text = JSON.stringify(settings);
    if (text === undefined) throw invalidResponse('unserialisable preferences');
    await this.#ipc.send(COMMANDS.settingsWrite, encoder.encode(text), {});
  }
}

export class TauriShellPort implements ShellPort {
  readonly #ipc: Ipc;

  constructor(ipc: Ipc) {
    this.#ipc = ipc;
  }

  async setTitle(title: string): Promise<void> {
    await this.#ipc.json(COMMANDS.shellSetTitle, { title });
  }
}
